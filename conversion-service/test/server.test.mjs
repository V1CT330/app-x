import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { createAppServer } from "../src/server.mjs";

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "appx-test-"));
  const server = createAppServer({ dataDir: dir, apiToken: "test-secret" });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + server.address().port;
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true, force: true }); });
  return { dir, url };
}
const config = { mode:"website_url", website:"https://example.com", appName:"Example App", packageId:"mw.example.app", themeColor:"#9B8CFF", orientation:"Portrait", fullscreen:false, outputFormat:"apk", branch:"main" };

test("health endpoint is public and identifies native engine", async t => {
  const {url}=await fixture(t);
  const r=await fetch(url+"/health");
  assert.equal(r.status,200);
  assert.equal((await r.json()).engine,"react-native-native");
});
test("conversion intake requires bearer authentication", async t => {
  const {url}=await fixture(t);
  const r=await fetch(url+"/v1/conversions",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(config)});
  assert.equal(r.status,401);
});
test("valid native request is durably accepted and can be retrieved", async t => {
  const {url,dir}=await fixture(t);
  const r=await fetch(url+"/v1/conversions",{method:"POST",headers:{authorization:"Bearer test-secret","content-type":"application/json"},body:JSON.stringify(config)});
  assert.equal(r.status,202);
  const body=await r.json();
  assert.equal(body.accepted,true);
  assert.equal(body.engine,"react-native-native");
  const detail=await fetch(url+"/v1/conversions/"+body.buildId,{headers:{authorization:"Bearer test-secret"}});
  assert.equal(detail.status,200);
  assert.equal((await detail.json()).status,"received");
  const saved=JSON.parse(await readFile(path.join(dir,"jobs.json"),"utf8"));
  assert.ok(saved[body.buildId]);
});
test("private and non-HTTPS website URLs are rejected", async t => {
  const {url}=await fixture(t);
  for (const website of ["http://example.com","https://127.0.0.1","https://localhost"]) {
    const r=await fetch(url+"/v1/conversions",{method:"POST",headers:{authorization:"Bearer test-secret","content-type":"application/json"},body:JSON.stringify({...config,website})});
    assert.equal(r.status,400);
  }
});
test("invalid Android package IDs are rejected", async t => {
  const {url}=await fixture(t);
  const r=await fetch(url+"/v1/conversions",{method:"POST",headers:{authorization:"Bearer test-secret","content-type":"application/json"},body:JSON.stringify({...config,packageId:"invalid"})});
  assert.equal(r.status,400);
});
test("source upload mode requires an archive", async t => {
  const {url}=await fixture(t);
  const r=await fetch(url+"/v1/conversions",{method:"POST",headers:{authorization:"Bearer test-secret","content-type":"application/json"},body:JSON.stringify({...config,mode:"source_upload"})});
  assert.equal(r.status,400);
});

test("multipart source ZIP is stored and accepted for native intake", async t => {
  const {url,dir}=await fixture(t);
  const form=new FormData();
  form.append("config",JSON.stringify({...config,mode:"source_upload"}));
  form.append("source",new Blob([new Uint8Array([0x50,0x4b,0x03,0x04])],{type:"application/zip"}),"source.zip");
  const r=await fetch(url+"/v1/conversions",{method:"POST",headers:{authorization:"Bearer test-secret"},body:form});
  assert.equal(r.status,202);
  const body=await r.json();
  const job=JSON.parse(await readFile(path.join(dir,"jobs.json"),"utf8"))[body.buildId];
  assert.equal(job.sourceArchive,"stored");
  assert.equal(job.sourceBytes,4);
  const archive=await readFile(path.join(dir,"sources",body.buildId,"source.zip"));
  assert.deepEqual([...archive],[0x50,0x4b,0x03,0x04]);
});
