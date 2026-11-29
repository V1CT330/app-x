import path from "node:path";
import { fetchPublicText } from "./safe-fetch.mjs";

const MAX_FILES=40, MAX_FILE_BYTES=512*1024, MAX_TOTAL_BYTES=8*1024*1024;
const ALLOWED=/\.(tsx?|jsx?|json|css|scss|md|html|ya?ml|svg)$/i;
const SKIP=/(^|\/)(node_modules|\.git|dist|build|android|ios|\.expo|\.next|coverage|vendor)(\/|$)/i;
function safeRepoUrl(value){
  const u=new URL(value);
  if(u.protocol!=="https:"||u.hostname!=="github.com"||u.username||u.password||u.search||u.hash)throw new Error("Only public github.com repository URLs are supported.");
  const parts=u.pathname.split("/").filter(Boolean);
  if(parts.length!==2)throw new Error("GitHub URL must identify one repository.");
  return {owner:parts[0],repo:parts[1].replace(/\.git$/,"")};
}
export async function ingestPublicGithubRepository(repository,branch="main"){
  if(typeof branch!=="string"||!branch.trim()||branch.length>200)throw new Error("Invalid Git branch.");
  const {owner,repo}=safeRepoUrl(repository);
  const api="https://api.github.com/repos/"+encodeURIComponent(owner)+"/"+encodeURIComponent(repo);
  const meta=await fetchPublicText(api,{maxBytes:256*1024});
  const info=JSON.parse(meta.body);
  if(info.private||info.disabled)throw new Error("Repository must be public and enabled.");
  const branchPath=encodeURIComponent(branch);
  const branchResult=await fetchPublicText(api+"/branches/"+branchPath,{maxBytes:256*1024});
  const branchInfo=JSON.parse(branchResult.body);
  const treeSha=branchInfo.commit?.commit?.tree?.sha;
  if(!treeSha)throw new Error("GitHub did not return a branch tree.");
  const treeResult=await fetchPublicText(api+"/git/trees/"+encodeURIComponent(treeSha)+"?recursive=1",{maxBytes:4*1024*1024});
  const tree=JSON.parse(treeResult.body);
  if(tree.truncated)throw new Error("Repository is too large for safe source analysis; reduce it or upload a focused ZIP.");
  const candidates=(tree.tree||[]).filter(item=>item.type==="blob"&&["100644","100755"].includes(item.mode)&&ALLOWED.test(item.path)&&!SKIP.test(item.path)&&item.size<=MAX_FILE_BYTES)
    .sort((a,b)=>priority(a.path)-priority(b.path)||a.path.localeCompare(b.path)).slice(0,MAX_FILES);
  let total=0;const files=[];
  for(const item of candidates){
    if(total+item.size>MAX_TOTAL_BYTES)continue;
    const blob=await fetchPublicText(api+"/git/blobs/"+encodeURIComponent(item.sha),{maxBytes:Math.min(MAX_FILE_BYTES*2,1024*1024)});
    const parsed=JSON.parse(blob.body);
    if(parsed.encoding!=="base64"||typeof parsed.content!=="string")continue;
    const content=Buffer.from(parsed.content.replace(/\s/g,""),"base64");
    if(content.length!==item.size||content.length>MAX_FILE_BYTES)continue;
    total+=content.length;
    files.push({path:item.path,content:content.toString("utf8")});
  }
  if(!files.length)throw new Error("No supported source files were found in this repository.");
  return {repository:info.full_name,description:info.description||"",defaultBranch:info.default_branch,branch,commit:branchInfo.commit.sha,fileCount:files.length,totalBytes:total,files};
}
function priority(file){
  const p=file.toLowerCase();
  if(/package\.json$/.test(p))return 0;if(/app\.json$|app\.config\./.test(p))return 1;
  if(/(^|\/)(app|index)\.(tsx?|jsx?)$/.test(p))return 2;if(/readme\.md$/.test(p))return 3;
  if(/openapi|swagger/.test(p))return 4;return 10;
}
export function summarizeSourceFiles(files){
  const manifest=files.find(x=>path.posix.basename(x.path)==="package.json");
  let pkg=null;try{pkg=manifest?JSON.parse(manifest.content):null;}catch{}
  const deps={...(pkg?.dependencies||{}),...(pkg?.devDependencies||{})};
  let framework="unknown";
  if(deps.expo)framework="expo";else if(deps["react-native"])framework="react-native";
  else if(deps.next)framework="next";else if(deps.vite)framework="vite";
  const routeCandidates=files.filter(x=>/pages\/|app\/|routes\//i.test(x.path)&&/\.(tsx?|jsx?)$/i.test(x.path)).map(x=>x.path).slice(0,80);
  return {framework,packageName:pkg?.name||null,entrypoint:pkg?.main||null,dependencies:Object.keys(deps).filter(x=>/react|expo|navigation|router|vite|next|capacitor/i.test(x)).slice(0,80),routeCandidates};
}
