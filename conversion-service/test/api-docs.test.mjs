import test from "node:test";
import assert from "node:assert/strict";
import { analyseApiDocumentation } from "../src/api-docs.mjs";

test("OpenAPI analysis extracts server, auth schemes and bounded operations", async () => {
  const spec={openapi:"3.1.0",info:{title:"Example API",version:"1.0",description:"Demo"},servers:[{url:"https://api.example.com"}],components:{securitySchemes:{bearerAuth:{type:"http",scheme:"bearer"}}},paths:{"/items":{get:{summary:"List items",operationId:"listItems",parameters:[{name:"limit",in:"query",required:false,schema:{type:"integer"}}],responses:{"200":{description:"OK"}}},post:{summary:"Create item",requestBody:{content:{"application/json":{schema:{type:"object"}}}},responses:{"201":{description:"Created"}}}}}};
  const result=await analyseApiDocumentation("https://docs.example.com/openapi.json",{fetcher:async url=>({url,body:JSON.stringify(spec),contentType:"application/json"})});
  assert.equal(result.title,"Example API");
  assert.equal(result.operationCount,2);
  assert.equal(result.operations[0].method,"GET");\n  assert.equal(result.operations[0].callable,true);\n  assert.equal(result.operations[0].url,"https://api.example.com/items");
  assert.equal(result.operations[1].requestBody,true);\n  assert.equal(result.operations[1].callable,false);
  assert.deepEqual(result.securitySchemes,["bearerAuth"]);
});

test("non-OpenAPI JSON is rejected", async () => {
  await assert.rejects(analyseApiDocumentation("https://docs.example.com/data.json",{fetcher:async url=>({url,body:"{}",contentType:"application/json"})}),/OpenAPI/i);
});
