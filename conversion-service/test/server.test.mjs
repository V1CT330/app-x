import test from "node:test";
import http from "node:http";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { createAppServer } from "../src/server.mjs";
import { extractInspectedZip } from "../src/archive-inspector.mjs";



function testCrc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const [name, value] of entries) {
    const filename = Buffer.from(name, "utf8");
    const data = Buffer.from(value);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(testCrc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(filename.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, filename, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(testCrc32(data), 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(filename.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, filename);
    offset += local.length + filename.length + data.length;
  }
  const centralBuffer = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, centralBuffer, end]);
}

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "appx-test-"));
  const server = createAppServer({
    dataDir: dir, apiToken: "test-secret",
    websiteFetcher: async url => ({url,contentType:"text/html",html:"<title>Example</title><h1>Welcome</h1><a href='/about'>About</a>"}),
    robotsFetcher: async url => ({url,body:"User-agent: *"})
  });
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
  const savedJob = await detail.json();
  assert.equal(savedJob.status,"received");
  assert.equal(savedJob.websiteAnalysis.title,"Example");
  assert.deepEqual(savedJob.websiteAnalysis.headings,["Welcome"]);
  assert.equal(savedJob.websiteAnalysis.links[0].label,"About");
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
  const zip = makeZip([
    ["package.json", JSON.stringify({name:"sample",main:"index.js",dependencies:{expo:"~54.0.0","react-native":"0.81.5"}})],
    ["app.json", JSON.stringify({expo:{name:"Sample App",slug:"sample-app"}})],
    ["src/App.tsx", "export default function App() {}"]
  ]);
  form.append("source",new Blob([zip],{type:"application/zip"}),"source.zip");
  const r=await fetch(url+"/v1/conversions",{method:"POST",headers:{authorization:"Bearer test-secret"},body:form});
  assert.equal(r.status,202);
  const body=await r.json();
  const job=JSON.parse(await readFile(path.join(dir,"jobs.json"),"utf8"))[body.buildId];
  assert.equal(job.sourceArchive,"stored");
  assert.equal(job.sourceBytes,zip.length);
  assert.equal(job.archiveAnalysis.valid,true);
  assert.deepEqual(job.archiveAnalysis.candidateProjectFiles,["package.json","app.json","src/App.tsx"]);
  assert.equal(job.archiveAnalysis.projectProfile.framework,"Expo / React Native");
  assert.equal(job.archiveAnalysis.projectProfile.packageName,"sample");
  assert.equal(job.archiveAnalysis.projectProfile.appName,"Sample App");
  const archive=await readFile(path.join(dir,"sources",body.buildId,"source.zip"));
  assert.deepEqual(archive,zip);
});

test("ZIP path traversal is rejected before a job is accepted", async t => {
  const {url}=await fixture(t);
  const form=new FormData();
  form.append("config",JSON.stringify({...config,mode:"source_upload"}));
  form.append("source",new Blob([makeZip([["../escape.txt","bad"]])],{type:"application/zip"}),"source.zip");
  const r=await fetch(url+"/v1/conversions",{method:"POST",headers:{authorization:"Bearer test-secret"},body:form});
  assert.equal(r.status,400);
  assert.match((await r.json()).error,/path traversal/i);
});

test("ZIP compression bombs are rejected from central-directory metadata", async t => {
  const {url}=await fixture(t);
  const zip=makeZip([["large.txt","x"]]);
  // Raise the declared uncompressed size while leaving the compressed payload tiny.
  const central=zip.indexOf(Buffer.from([0x50,0x4b,0x01,0x02]));
  zip.writeUInt32LE(1000,central+24);
  const form=new FormData();
  form.append("config",JSON.stringify({...config,mode:"source_upload"}));
  form.append("source",new Blob([zip],{type:"application/zip"}),"source.zip");
  const r=await fetch(url+"/v1/conversions",{method:"POST",headers:{authorization:"Bearer test-secret"},body:form});
  assert.equal(r.status,400);
  assert.match((await r.json()).error,/compression ratio/i);
});

test("inspected ZIP extraction writes only bounded validated files", async t => {
  const dir=await mkdtemp(path.join(os.tmpdir(),"appx-extract-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const zip=makeZip([["project/package.json","{\"name\":\"safe\"}"],["project/src/App.tsx","export default function App() {}"]]);
  const result=await extractInspectedZip(zip,dir);
  assert.equal(result.files.length,2);
  assert.equal(await readFile(path.join(dir,"project/package.json"),"utf8"),"{\"name\":\"safe\"}");
  assert.equal(await readFile(path.join(dir,"project/src/App.tsx"),"utf8"),"export default function App() {}");
});

test("ready artifacts are delivered through expiring owner-bound download links", async t => {
  const {url,dir}=await fixture(t);
  const oldSecret=process.env.APPX_DOWNLOAD_SECRET,oldBase=process.env.APPX_PUBLIC_BASE_URL;
  process.env.APPX_DOWNLOAD_SECRET="test-download-secret";
  process.env.APPX_PUBLIC_BASE_URL="https://downloads.example.test";
  t.after(()=>{if(oldSecret===undefined)delete process.env.APPX_DOWNLOAD_SECRET;else process.env.APPX_DOWNLOAD_SECRET=oldSecret;if(oldBase===undefined)delete process.env.APPX_PUBLIC_BASE_URL;else process.env.APPX_PUBLIC_BASE_URL=oldBase;});
  const create=await fetch(url+"/v1/conversions",{method:"POST",headers:{authorization:"Bearer test-secret","content-type":"application/json"},body:JSON.stringify(config)});
  const created=await create.json();
  const artifactDir=path.join(dir,"artifacts",created.buildId);
  await import("node:fs/promises").then(fs=>fs.mkdir(artifactDir,{recursive:true}));
  const bytes=Buffer.from("APK test bytes");
  await import("node:fs/promises").then(fs=>fs.writeFile(path.join(artifactDir,"app.apk"),bytes));
  const jobsPath=path.join(dir,"jobs.json");
  const jobs=JSON.parse(await readFile(jobsPath,"utf8"));
  jobs[created.buildId]={...jobs[created.buildId],status:"ready",artifactPath:path.join(artifactDir,"app.apk"),artifact:{fileName:"app.apk",mimeType:"application/vnd.android.package-archive"}};
  await import("node:fs/promises").then(fs=>fs.writeFile(jobsPath,JSON.stringify(jobs)));
  const linkResponse=await fetch(url+"/v1/conversions/"+created.buildId+"/download-link",{headers:{authorization:"Bearer test-secret"}});
  assert.equal(linkResponse.status,200);
  const link=await linkResponse.json();
  assert.equal(link.expiresInSeconds,600);
  const signedUrl=new URL(link.url);
  const download=await fetch(url+"/v1/conversions/"+created.buildId+"/artifact?"+signedUrl.searchParams.toString());
  assert.equal(download.status,200);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()),bytes);
  const invalid=await fetch(url+"/v1/conversions/"+created.buildId+"/artifact?token=invalid");
  assert.equal(invalid.status,401);
});

test("Supabase access tokens are verified and jobs are owner-scoped", async t => {
  const dir=await mkdtemp(path.join(os.tmpdir(),"appx-supabase-test-"));
  const oldUrl=process.env.SUPABASE_URL,oldAnon=process.env.SUPABASE_ANON_KEY;
  const authServer=http.createServer((req,res)=>{
    if(req.url!=="/auth/v1/user"||req.headers.apikey!=="public-anon"){res.writeHead(401);res.end("{}");return;}
    const token=req.headers.authorization;
    const id=token==="Bearer user-one-token"?"user-one":token==="Bearer user-two-token"?"user-two":null;
    res.writeHead(id?200:401,{"content-type":"application/json"});
    res.end(JSON.stringify(id?{id,email:id+"@example.test"}:{}));
  });
  await new Promise(resolve=>authServer.listen(0,"127.0.0.1",resolve));
  process.env.SUPABASE_URL="http://127.0.0.1:"+authServer.address().port;
  process.env.SUPABASE_ANON_KEY="public-anon";
  const app=createAppServer({dataDir:dir,apiToken:null,websiteFetcher:async url=>({url,contentType:"text/html",html:"<title>Demo</title>"}),robotsFetcher:async url=>({url,body:""})});
  await new Promise(resolve=>app.listen(0,"127.0.0.1",resolve));
  const url="http://127.0.0.1:"+app.address().port;
  t.after(async()=>{
    await new Promise(resolve=>app.close(resolve));await new Promise(resolve=>authServer.close(resolve));
    await rm(dir,{recursive:true,force:true});
    if(oldUrl===undefined)delete process.env.SUPABASE_URL;else process.env.SUPABASE_URL=oldUrl;
    if(oldAnon===undefined)delete process.env.SUPABASE_ANON_KEY;else process.env.SUPABASE_ANON_KEY=oldAnon;
  });
  const created=await fetch(url+"/v1/conversions",{method:"POST",headers:{authorization:"Bearer user-one-token","content-type":"application/json"},body:JSON.stringify(config)});
  assert.equal(created.status,202);
  const job=await created.json();
  const owner=await fetch(url+"/v1/conversions/"+job.buildId,{headers:{authorization:"Bearer user-one-token"}});
  assert.equal(owner.status,200);
  const other=await fetch(url+"/v1/conversions/"+job.buildId,{headers:{authorization:"Bearer user-two-token"}});
  assert.equal(other.status,404);
});

test("per-user queue quota rejects a fourth active conversion", async t => {
  const {url}=await fixture(t);
  for(let i=0;i<3;i++){
    const response=await fetch(url+"/v1/conversions",{method:"POST",headers:{authorization:"Bearer test-secret","content-type":"application/json"},body:JSON.stringify({...config,appName:"App "+i})});
    assert.equal(response.status,202);
  }
  const rejected=await fetch(url+"/v1/conversions",{method:"POST",headers:{authorization:"Bearer test-secret","content-type":"application/json"},body:JSON.stringify(config)});
  assert.equal(rejected.status,429);
});

test("simultaneous submissions cannot exceed the per-user active-job quota", async t => {
  const {url}=await fixture(t);
  const responses=await Promise.all(Array.from({length:5},(_,index)=>fetch(url+"/v1/conversions",{
    method:"POST",headers:{authorization:"Bearer test-secret","content-type":"application/json"},
    body:JSON.stringify({...config,appName:"Concurrent "+index})
  })));
  assert.equal(responses.filter(response=>response.status===202).length,3);
  assert.equal(responses.filter(response=>response.status===429).length,2);
});
