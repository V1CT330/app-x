import { mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractInspectedZip } from "./archive-inspector.mjs";
import { ingestPublicGithubRepository, summarizeSourceFiles } from "./github-ingest.mjs";
import { analyseApiDocumentation } from "./api-docs.mjs";
import { createNativeScreenModel, generateNativeProject } from "./native-generator.mjs";
import { buildNativeArtifact } from "./android-builder.mjs";\nimport { planNativeScreens } from "./ai-screen-planner.mjs";

const serviceDir=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
function safeRelative(value){
 const p=path.posix.normalize(value.replace(/\\/g,"/"));
 if(!p||p==="."||p.startsWith("/")||p===".."||p.startsWith("../")||p.split("/").includes(".."))throw new Error("Unsafe source path.");
 return p;
}
async function writeRepositoryFiles(files,destination){
 for(const file of files){
  const relative=safeRelative(file.path);const target=path.join(destination,...relative.split("/"));
  await mkdir(path.dirname(target),{recursive:true});await writeFile(target,file.content,{flag:"wx",mode:0o600});
 }
}
async function readSourceFiles(root,manifest){
 const output=[];
 for(const entry of manifest.files){
  if(!/\.(tsx?|jsx?|json|md|html|ya?ml|css)$/i.test(entry.path)||entry.sizeBytes>512*1024)continue;
  try{output.push({path:entry.path,content:await readFile(path.join(root,...entry.path.split("/")),"utf8")});}catch{}
 }
 return output;
}
export async function runConversionPipeline({job,dataDir,updateJob,websiteAnalysis,websiteFetcher,apiAnalyser=analyseApiDocumentation,githubIngest=ingestPublicGithubRepository,builder=buildNativeArtifact}){
 const id=job.id,work=path.join(dataDir,"workspaces",id),source=path.join(work,"source"),project=path.join(work,"native-project"),artifactDir=path.join(dataDir,"artifacts",id);
 const stage=async(status,progress,message,extra={})=>updateJob(id,{status,progress,message,updatedAt:new Date().toISOString(),...extra});
 try{
  await mkdir(work,{recursive:true});
  await stage("analysing",10,"Inspecting source inputs.");
  let repositoryAnalysis=null,sourceFiles=[];
  if(job.sourceArchive){
   const zip=await readFile(path.join(dataDir,"sources",id,"source.zip"));
   const extracted=await extractInspectedZip(zip,source);
   sourceFiles=await readSourceFiles(source,extracted);
   repositoryAnalysis={...summarizeSourceFiles(sourceFiles),fileCount:extracted.files.length,totalBytes:extracted.totalBytes,sourceType:"zip"};
  }else if(["github","combined"].includes(job.mode)){
   const repo=await githubIngest(job.config.repository,job.config.branch);
   await writeRepositoryFiles(repo.files,source);
   sourceFiles=repo.files;
   repositoryAnalysis={...summarizeSourceFiles(sourceFiles),repository:repo.repository,description:repo.description,branch:repo.branch,commit:repo.commit,fileCount:repo.fileCount,totalBytes:repo.totalBytes,sourceType:"github"};
  }
  let apiAnalysis=null;
  if(job.config.apiDocs)apiAnalysis=await apiAnalyser(job.config.apiDocs);
  const model=createNativeScreenModel({config:job.config,websiteAnalysis,repositoryAnalysis,apiAnalysis});
  model.source.uiLabels=sourceFiles.flatMap(file=>{
   const matches=[...file.content.matchAll(/<(?:Text|Button|Pressable)[^>]*>\s*([^<{\n][^<\n]{1,100})<\//g)];
   return matches.map(match=>String(match[1]).replace(/\s+/g," ").trim()).filter(Boolean);
  }).slice(0,40);
  await stage("generating",35,"Generating a native React Native project.",{analysis:{website:Boolean(websiteAnalysis),repository:repositoryAnalysis?{framework:repositoryAnalysis.framework,files:repositoryAnalysis.fileCount}:null,api:apiAnalysis?{title:apiAnalysis.title,operations:apiAnalysis.operationCount}:null}});
  await generateNativeProject(model,project);
  await writeFile(path.join(work,"analysis.json"),JSON.stringify({model,repositoryAnalysis,apiAnalysis},null,2));
  await stage("building",50,"Preparing isolated Android build.");
  const built=await builder({projectDir:project,outputDir:artifactDir,outputFormat:job.outputFormat,jobId:id});
  await stage("ready",100,"Native Android artifact compiled successfully.",{
   artifact:{fileName:built.fileName,sizeBytes:built.sizeBytes,mimeType:built.mimeType},
   artifactPath:built.path,completedAt:new Date().toISOString(),buildContainer:built.buildContainer,
   modelSummary:{screenCount:1+model.navigation.length,apiOperations:model.api.operations.length,sourceFramework:model.source.framework}
  });
 }catch(error){
  await stage("failed",100,error.message||"Conversion failed.",{failureCode:error.code||"CONVERSION_FAILED",failedAt:new Date().toISOString()});
 }
}
