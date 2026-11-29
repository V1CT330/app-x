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

test("combined pipeline consumes website, GitHub source and API documentation analysis", async () => {
  const dataDir=await mkdtemp(path.join(os.tmpdir(),"appx-combined-"));
  const job={id:"combined-test",mode:"combined",outputFormat:"apk",config:{appName:"Combined",packageId:"mw.combined.app",themeColor:"#123456",orientation:"Portrait",fullscreen:false,website:"https://example.com",repository:"https://github.com/owner/demo",branch:"main",apiDocs:"https://example.com/openapi.json"}};
  let current={...job,status:"queued"};
  try{
    await runConversionPipeline({
      job,dataDir,websiteAnalysis:{title:"Demo",description:"Website",headings:["Home"],links:[],images:[],pageCount:1},
      githubIngest:async()=>({repository:"owner/demo",description:"Repo",branch:"main",commit:"abc",fileCount:2,totalBytes:90,files:[
        {path:"package.json",content:JSON.stringify({name:"demo",dependencies:{expo:"~54.0.0","react-native":"0.81.5"}})},
        {path:"src/App.tsx",content:"<Text>Native screen</Text>"}
      ]}),
      apiAnalyser:async()=>({title:"Demo API",version:"1",operationCount:1,operations:[{summary:"List items",method:"GET",path:"/items",url:"https://api.example.com/items",callable:true,requiresAuth:false}]}),
      updateJob:async(id,patch)=>{current={...current,...patch};return current;},
      builder:async({outputDir})=>{const fs=await import("node:fs/promises");await fs.mkdir(outputDir,{recursive:true});const file=path.join(outputDir,"app.apk");await fs.writeFile(file,Buffer.alloc(12000));return {path:file,sizeBytes:12000,mimeType:"application/vnd.android.package-archive",fileName:"app.apk",buildContainer:"test-builder"};}
    });
    assert.equal(current.status,"ready");
    const analysis=JSON.parse(await readFile(path.join(dataDir,"workspaces","combined-test","analysis.json"),"utf8"));
    assert.equal(analysis.repositoryAnalysis.framework,"expo");
    assert.equal(analysis.repositoryAnalysis.repository,"owner/demo");
    assert.equal(analysis.apiAnalysis.title,"Demo API");
    assert.equal(analysis.model.home.title,"Demo");
  }finally{await rm(dataDir,{recursive:true,force:true});}
});
