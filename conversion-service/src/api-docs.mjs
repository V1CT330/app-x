import { fetchPublicText } from "./safe-fetch.mjs";

const METHODS=new Set(["get","post","put","patch","delete","options","head"]);
export async function analyseApiDocumentation(url,{fetcher=fetchPublicText}={}){
  const result=await fetcher(url,{maxBytes:4*1024*1024});
  let spec;
  try{spec=JSON.parse(result.body);}catch{
    const match=result.body.match(/<pre[^>]*>([\s\S]*?)<\/pre>/i);
    if(match){const text=match[1].replace(/&quot;/g,'"').replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>');try{spec=JSON.parse(text);}catch{}}
  }
  if(!spec||typeof spec!=="object")throw new Error("API docs must expose a JSON OpenAPI document; HTML-only or YAML documents need a JSON export.");
  if(!spec.openapi&&!spec.swagger)throw new Error("The API document is not a supported OpenAPI/Swagger specification.");
  const servers=(spec.servers||[]).map(x=>x.url).filter(x=>typeof x==="string"&&/^https:\/\//i.test(x)&&!/[{}]/.test(x)).slice(0,10);
  const publicServer=servers.find(value=>{try{const u=new URL(value);return u.protocol==="https:"&&!u.username&&!u.password&&!["localhost","127.0.0.1"].includes(u.hostname);}catch{return false;}})||null;
  const operations=[];
  for(const [route,item] of Object.entries(spec.paths||{})){
    if(!item||typeof item!=="object")continue;
    for(const [method,op] of Object.entries(item)){
      if(!METHODS.has(method.toLowerCase())||!op||typeof op!=="object")continue;
      operations.push({path:route,method:method.toUpperCase(),operationId:op.operationId||null,summary:String(op.summary||op.description||"").slice(0,300),tags:Array.isArray(op.tags)?op.tags.slice(0,10):[],parameters:(op.parameters||[]).slice(0,20).map(p=>({name:p.name,in:p.in,required:Boolean(p.required),type:p.schema?.type||"unknown"})),requestBody:Boolean(op.requestBody),responses:Object.keys(op.responses||{}).slice(0,12),
        requiresAuth:Boolean((op.security||spec.security||[]).length),
        callable:method.toLowerCase()==="get"&&!String(route).includes("{")&&!(op.parameters||[]).some(parameter=>parameter.required)&&!Boolean((op.security||spec.security||[]).length)&&Boolean(publicServer),
        url:publicServer?publicServer.replace(/\/$/,"")+route:null});
      if(operations.length>=300)break;
    }
    if(operations.length>=300)break;
  }
  return {url:result.url,title:spec.info?.title||"API",version:spec.info?.version||null,description:String(spec.info?.description||"").slice(0,2000),openapi:spec.openapi||spec.swagger,servers,serverUrl:publicServer,securitySchemes:Object.keys(spec.components?.securitySchemes||spec.securityDefinitions||{}).slice(0,30),operationCount:operations.length,operations};
}
