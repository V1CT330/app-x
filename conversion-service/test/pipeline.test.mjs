import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, stat, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runConversionPipeline } from "../src/pipeline.mjs";

test("pipeline analyses inputs, generates native source and records a completed artifact", async () => {
  const dataDir=await mkdtemp(path.join(os.tmpdir(),"appx-pipeline-"));
  const states=[];
  const job={id:"job-test",mode:"website_url",outputFormat:"apk",config:{appName:"Example",packageId:"mw.example.app",themeColor:"#123456",orientation:"Portrait",fullscreen:false,website:"https://example.com",apiDocs:""}};
  let current={...job,status:"queued"};
  try{
    await runConversionPipeline({
      job,dataDir,websiteAnalysis:{title:"Example",description:"Demo",headings:["Welcome"],links:[],images:[],pageCount:1},
      updateJob:async(id,patch)=>{current={...current,...patch};states.push(current.status);return current;},
      builder:async({outputDir})=>{const {mkdir,writeFile}=await import("node:fs/promises");await mkdir(outputDir,{recursive:true});const file=path.join(outputDir,"app.apk");await writeFile(file,Buffer.alloc(12000));return {path:file,sizeBytes:12000,mimeType:"application/vnd.android.package-archive",fileName:"app.apk",buildContainer:"test-builder"};}
    });
    assert.equal(current.status,"ready");
    assert.deepEqual(states,["analysing","generating","building","ready"]);
    assert.equal(current.artifact.sizeBytes,12000);
    assert.equal((await stat(current.artifactPath)).size,12000);
    const generated=await readFile(path.join(dataDir,"workspaces","job-test","native-project","App.js"),"utf8");
    assert.match(generated,/react-native/);
    assert.doesNotMatch(generated,/WebView/i);
  }finally{await rm(dataDir,{recursive:true,force:true});}
});
