import test from "node:test";
import assert from "node:assert/strict";
import { ingestPublicGithubRepository, summarizeSourceFiles } from "../src/github-ingest.mjs";

test("GitHub ingestion reads a bounded public repository tree and source blobs", async () => {
  const files={
    "blob-package":JSON.stringify({name:"sample",dependencies:{expo:"~54.0.0","react-native":"0.81.5"}}),
    "blob-app":"<Text>Welcome</Text>"
  };
  const calls=[];
  const fetcher=async url=>{
    calls.push(url);
    if(url.endsWith("/repos/owner/sample"))return {body:JSON.stringify({full_name:"owner/sample",description:"Demo",default_branch:"main"})};
    if(url.includes("/branches/main"))return {body:JSON.stringify({commit:{sha:"commit123",commit:{tree:{sha:"tree123"}}}})};
    if(url.includes("/git/trees/tree123"))return {body:JSON.stringify({tree:[
      {type:"blob",mode:"100644",path:"package.json",size:files["blob-package"].length,sha:"blob-package"},
      {type:"blob",mode:"100644",path:"src/App.tsx",size:files["blob-app"].length,sha:"blob-app"},
      {type:"blob",mode:"120000",path:"src/unsafe.tsx",size:2,sha:"symlink"}
    ]})};
    const sha=url.split("/").pop();
    return {body:JSON.stringify({encoding:"base64",content:Buffer.from(files[sha]).toString("base64")})};
  };
  const result=await ingestPublicGithubRepository("https://github.com/owner/sample","main",{fetcher});
  assert.equal(result.repository,"owner/sample");
  assert.equal(result.files.length,2);
  assert.equal(result.commit,"commit123");
  assert.equal(calls.length,5);
  assert.equal(summarizeSourceFiles(result.files).framework,"expo");
});

test("GitHub ingestion rejects non-GitHub repository URLs", async () => {
  await assert.rejects(ingestPublicGithubRepository("https://evil.example/owner/repo","main"),/github.com/i);
});
