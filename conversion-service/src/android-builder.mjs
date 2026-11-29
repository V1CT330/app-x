import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

function run(command,args,options={}){
 return new Promise((resolve,reject)=>{
  const child=spawn(command,args,{stdio:["ignore","pipe","pipe"],...options});
  let output="";let error="";
  child.stdout.on("data",chunk=>{output+=chunk.toString();if(output.length>20000)output=output.slice(-20000);});
  child.stderr.on("data",chunk=>{error+=chunk.toString();if(error.length>20000)error=error.slice(-20000);});
  child.on("error",reject);child.on("close",code=>code===0?resolve({output,error}):reject(new Error((error||output||"Build command failed").slice(-5000))));
 });
}
export async function buildNativeArtifact({projectDir,outputDir,outputFormat="apk",jobId}){
 const serviceDir=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
 const image=process.env.APPX_ANDROID_BUILDER_IMAGE||"appx-android-builder:latest";
 await mkdir(outputDir,{recursive:true});
 if(outputFormat==="aab"&&(!process.env.APPX_ANDROID_KEYSTORE_BASE64||!process.env.APPX_ANDROID_KEY_ALIAS||!process.env.APPX_ANDROID_KEY_PASSWORD||!process.env.APPX_ANDROID_STORE_PASSWORD))throw new Error("AAB delivery requires server-side Android release-signing credentials; no signing secrets are configured.");
 const temp=path.join(path.dirname(path.dirname(outputDir)),"signing-temp",randomUUID());
 let secretArgs=[];
 try{
  if(outputFormat==="aab"){
   await mkdir(temp,{recursive:true,mode:0o700});
   const key=Buffer.from(process.env.APPX_ANDROID_KEYSTORE_BASE64,"base64");
   if(!key.length)throw new Error("Android signing keystore is invalid.");
   const keyPath=path.join(temp,"release.keystore");await writeFile(keyPath,key,{mode:0o600});
   secretArgs=["-v",keyPath+":/run/secrets/release.keystore:ro"];
  }
  const script=outputFormat==="apk"
   ? "npm install --ignore-scripts --no-audit --no-fund && npx expo prebuild --platform android --no-install --non-interactive && cd android && /opt/gradle/bin/gradle --no-daemon --stacktrace assembleDebug && cp app/build/outputs/apk/debug/app-debug.apk /artifacts/app.apk"
   : `npm install --ignore-scripts --no-audit --no-fund && npx expo prebuild --platform android --no-install --non-interactive && echo 'apply from: rootProject.file("../release-signing.gradle")' >> android/app/build.gradle && cd android && APPX_KEYSTORE=/run/secrets/release.keystore /opt/gradle/bin/gradle --no-daemon bundleRelease && cp app/build/outputs/bundle/release/app-release.aab /artifacts/app.aab`;
  try { await run("docker",["image","inspect",image]); }
  catch { await run("docker",["build","--pull","-t",image,"-f","builder/Dockerfile","."],{cwd:serviceDir}); }
  const args=["run","--rm","--read-only","--cap-drop=ALL","--security-opt=no-new-privileges","--memory=5g","--cpus=3","--pids-limit=384","--network=bridge","--tmpfs","/tmp:rw,noexec,nosuid,size=1g","--tmpfs","/home/node:rw,nosuid,size=2g,uid=1000,gid=1000","-v",projectDir+":/workspace:rw","-v",outputDir+":/artifacts:rw",...secretArgs,"-e","APPX_KEY_ALIAS","-e","APPX_KEY_PASSWORD","-e","APPX_STORE_PASSWORD",image,script];
  await run("docker",args,{timeout:25*60*1000,env:process.env});
  const artifact=path.join(outputDir,outputFormat==="apk"?"app.apk":"app.aab");
  const info=await stat(artifact);
  if(!info.isFile()||info.size<10000)throw new Error("Android build produced an invalid or empty artifact.");
  return {path:artifact,sizeBytes:info.size,mimeType:outputFormat==="apk"?"application/vnd.android.package-archive":"application/octet-stream",fileName:outputFormat==="apk"?"app.apk":"app.aab",buildContainer:image};
 }finally{if(temp)await rm(temp,{recursive:true,force:true});}
}
