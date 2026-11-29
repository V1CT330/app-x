import https from "node:https";
import { resolvePublicHost } from "./safe-website.mjs";

function oneRequest(url,address,maxBytes,timeoutMs) {
  return new Promise((resolve,reject) => {
    const req=https.request({
      protocol:"https:",hostname:url.hostname,port:443,path:url.pathname+url.search,method:"GET",
      servername:url.hostname.replace(/^\[|\]$/g,""),
      headers:{"accept":"application/json,text/plain,application/yaml,application/vnd.github+json","accept-encoding":"identity","user-agent":"AppXNativeConverter/1.0"},
      lookup:(_host,opts,cb)=>opts?.all?cb(null,[address]):cb(null,address.address,address.family)
    },res=>{
      if([301,302,303,307,308].includes(res.statusCode||0)){const location=res.headers.location;res.resume();resolve({redirect:location||null});return;}
      if(res.statusCode!==200){res.resume();reject(new Error("Source returned HTTP "+res.statusCode+"."));return;}
      const chunks=[];let size=0;
      res.on("data",chunk=>{size+=chunk.length;if(size>maxBytes)req.destroy(new Error("Source exceeds configured size limit."));else chunks.push(chunk);});
      res.on("end",()=>resolve({body:Buffer.concat(chunks).toString("utf8"),contentType:String(res.headers["content-type"]||"")}));
      res.on("error",reject);
    });
    req.setTimeout(timeoutMs,()=>req.destroy(new Error("Source request timed out.")));
    req.on("error",reject);req.end();
  });
}
export async function fetchPublicText(input,{maxBytes=2*1024*1024,timeoutMs=12000,maxRedirects=4,resolver}={}) {
  let url=new URL(input);
  for(let i=0;i<=maxRedirects;i++){
    if(url.protocol!=="https:"||url.username||url.password||(url.port&&url.port!=="443"))throw new Error("Only public HTTPS sources on port 443 are supported.");
    const address=await resolvePublicHost(url.hostname,resolver);
    const result=await oneRequest(url,address,maxBytes,timeoutMs);
    if(!("redirect" in result))return {url:url.toString(),body:result.body,contentType:result.contentType};
    if(!result.redirect||i===maxRedirects)throw new Error("Source redirect limit exceeded.");
    url=new URL(result.redirect,url);
  }
  throw new Error("Source redirect limit exceeded.");
}
