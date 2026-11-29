import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createNativeScreenModel, generateNativeProject } from "../src/native-generator.mjs";

test("native generator emits a React Native project with discovered routes and no WebView", async () => {
  const model=createNativeScreenModel({
    config:{appName:"Example",packageId:"mw.example.app",themeColor:"#123456",orientation:"Unspecified",fullscreen:false},
    websiteAnalysis:{title:"Example site",description:"A test",headings:["Products"],links:[{label:"About",url:"https://example.com/about"}],images:["https://example.com/hero.png"]},
    repositoryAnalysis:{framework:"vite",fileCount:4},
    apiAnalysis:{title:"Example API",version:"1",operations:[{summary:"List items",method:"GET",path:"/items"}]}
  });
  const dir=await mkdtemp(path.join(os.tmpdir(),"appx-generator-"));
  try{
    await generateNativeProject(model,dir);
    const app=await readFile(path.join(dir,"App.js"),"utf8");
    const config=JSON.parse(await readFile(path.join(dir,"app.json"),"utf8"));
    assert.match(app,/react-native/);
    assert.match(app,/List items/);
    assert.match(app,/heroImage/);
    assert.doesNotMatch(app,/WebView|react-native-webview/i);
    assert.equal(config.expo.orientation,"default");
    assert.equal(config.expo.android.package,"mw.example.app");
  }finally{await rm(dir,{recursive:true,force:true});}
});
