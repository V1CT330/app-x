import test from "node:test";
import assert from "node:assert/strict";
import { planNativeScreens } from "../src/ai-screen-planner.mjs";

test("AI screen planner accepts only structured native component data and preserves page IDs", async () => {
  const oldUrl=process.env.APPX_AI_API_URL,oldKey=process.env.APPX_AI_API_KEY,oldModel=process.env.APPX_AI_MODEL;
  process.env.APPX_AI_API_URL="https://ai.example.test/v1";
  process.env.APPX_AI_API_KEY="test-provider-key";
  process.env.APPX_AI_MODEL="test-model";
  const fallback={app:{name:"Demo"},home:{title:"Original",description:"Original description",sections:[]},pages:[{id:"home"}],navigation:[{id:"page-1",title:"About",url:"https://example.com/about"}],api:{operations:[]},source:{}};
  try{
    const result=await planNativeScreens(fallback,{fetchImpl:async(url,options)=>{
      assert.equal(url,"https://ai.example.test/v1/chat/completions");
      assert.equal(options.headers.authorization,"Bearer test-provider-key");
      return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({
        title:"Refined home",description:"Structured summary",
        sections:[{type:"card",title:"Services",text:"What is offered",items:["One","Two"]},{type:"danger",title:"Unknown"}],
        navigation:[{title:"Company profile"}]
      })}}]}),{status:200,headers:{"content-type":"application/json"}});
    }});
    assert.equal(result.aiUsed,true);
    assert.equal(result.model.home.title,"Refined home");
    assert.equal(result.model.home.sections[0].type,"card");
    assert.equal(result.model.home.sections[1].type,"heading");
    assert.equal(result.model.navigation[0].id,"page-1");
    assert.equal(result.model.navigation[0].url,"https://example.com/about");
  }finally{
    if(oldUrl===undefined)delete process.env.APPX_AI_API_URL;else process.env.APPX_AI_API_URL=oldUrl;
    if(oldKey===undefined)delete process.env.APPX_AI_API_KEY;else process.env.APPX_AI_API_KEY=oldKey;
    if(oldModel===undefined)delete process.env.APPX_AI_MODEL;else process.env.APPX_AI_MODEL=oldModel;
  }
});

test("AI screen planner falls back when provider credentials are missing", async () => {
  const oldUrl=process.env.APPX_AI_API_URL,oldKey=process.env.APPX_AI_API_KEY,oldModel=process.env.APPX_AI_MODEL;
  delete process.env.APPX_AI_API_URL;delete process.env.APPX_AI_API_KEY;delete process.env.APPX_AI_MODEL;
  const fallback={app:{},home:{title:"Local"},pages:[],navigation:[],api:{},source:{}};
  try{
    const result=await planNativeScreens(fallback);
    assert.equal(result.aiUsed,false);
    assert.equal(result.model,fallback);
  }finally{
    if(oldUrl!==undefined)process.env.APPX_AI_API_URL=oldUrl;
    if(oldKey!==undefined)process.env.APPX_AI_API_KEY=oldKey;
    if(oldModel!==undefined)process.env.APPX_AI_MODEL=oldModel;
  }
});
