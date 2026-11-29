import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import https from "node:https";

const blocked = new BlockList();
const globalV6 = new BlockList();
const blockedV4 = [
  ["0.0.0.0",8],["10.0.0.0",8],["100.64.0.0",10],["127.0.0.0",8],["169.254.0.0",16],
  ["172.16.0.0",12],["192.0.0.0",24],["192.0.2.0",24],["192.88.99.0",24],["192.168.0.0",16],
  ["198.18.0.0",15],["198.51.100.0",24],["203.0.113.0",24],["224.0.0.0",4],["240.0.0.0",4]
].map(([base,prefix]) => {
  const value = base.split(".").reduce((n,part) => n * 256 + Number(part),0) >>> 0;
  const mask = (0xffffffff << (32-prefix)) >>> 0;
  return {value,mask};
});
globalV6.addSubnet("2000::",3,"ipv6");
for (const [subnet, prefix, type] of [
  ["0.0.0.0",8,"ipv4"],["10.0.0.0",8,"ipv4"],["100.64.0.0",10,"ipv4"],["127.0.0.0",8,"ipv4"],
  ["169.254.0.0",16,"ipv4"],["172.16.0.0",12,"ipv4"],["192.0.0.0",24,"ipv4"],["192.0.2.0",24,"ipv4"],
  ["192.88.99.0",24,"ipv4"],["192.168.0.0",16,"ipv4"],["198.18.0.0",15,"ipv4"],["198.51.100.0",24,"ipv4"],
  ["203.0.113.0",24,"ipv4"],["224.0.0.0",4,"ipv4"],["240.0.0.0",4,"ipv4"],
  ["::",128,"ipv6"],["::1",128,"ipv6"],["::ffff:0:0",96,"ipv6"],["64:ff9b::",96,"ipv6"],
  ["100::",64,"ipv6"],["2001:db8::",32,"ipv6"],["fc00::",7,"ipv6"],["fe80::",10,"ipv6"],["ff00::",8,"ipv6"]
]) blocked.addSubnet(subnet,prefix,type);

export function isPublicAddress(address) {
  const family = isIP(address);
  if (!family) return false;
  if (family === 4) {
    const value = address.split(".").reduce((n,part) => n * 256 + Number(part),0) >>> 0;
    return !blockedV4.some(range => (value & range.mask) >>> 0 === (range.value & range.mask) >>> 0);
  }
  // Only globally routable IPv6 unicast is accepted.
  return globalV6.check(address,"ipv6") && !blocked.check(address,"ipv6");
}

export async function resolvePublicHost(hostname, resolver = lookup) {
  const host = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1,-1) : hostname;
  const literalFamily = isIP(host);
  const records = literalFamily ? [{address:host,family:literalFamily}] : await resolver(host,{all:true,verbatim:true});
  if (!records.length || records.some(record => !isPublicAddress(record.address))) {
    throw new Error("Website host resolves to a non-public or unsupported IP address.");
  }
  return records[0];
}

function requestOnce(url, address, maxBytes, timeoutMs) {
  return new Promise((resolve,reject) => {
    const options = {
      protocol:"https:", hostname:url.hostname, port:443, method:"GET",
      path:url.pathname + url.search, servername:url.hostname.replace(/^\[|\]$/g,""),
      headers:{"accept":"text/html,application/xhtml+xml","accept-encoding":"identity","user-agent":"AppXNativeConverter/1.0"},
      lookup:(_hostname,lookupOptions,callback) => {
        const record = {address:address.address,family:address.family};
        if (lookupOptions?.all) callback(null,[record]);
        else callback(null,record.address,record.family);
      }
    };
    const req = https.request(options,res => {
      const status = res.statusCode || 0;
      if ([301,302,303,307,308].includes(status)) {
        const location = res.headers.location;
        res.resume();
        resolve({redirect:location || null});
        return;
      }
      if (status !== 200) {
        res.resume();
        reject(new Error("Website returned HTTP " + status + "."));
        return;
      }
      const type = String(res.headers["content-type"] || "").toLowerCase();
      if (!type.includes("text/html") && !type.includes("application/xhtml+xml")) {
        res.resume();
        reject(new Error("Website did not return HTML."));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on("data",chunk => {
        size += chunk.length;
        if (size > maxBytes) req.destroy(new Error("Website HTML exceeds the 2 MB analysis limit."));
        else chunks.push(chunk);
      });
      res.on("end",() => resolve({html:Buffer.concat(chunks).toString("utf8"),contentType:type}));
      res.on("error",reject);
    });
    req.setTimeout(timeoutMs,() => req.destroy(new Error("Website request timed out.")));
    req.on("error",reject);
    req.end();
  });
}

export async function fetchPublicHtml(input, {resolver=lookup,maxBytes=2*1024*1024,timeoutMs=10000,maxRedirects=5}={}) {
  let current = new URL(input);
  for (let redirects=0; redirects<=maxRedirects; redirects++) {
    if (current.protocol !== "https:" || current.username || current.password || (current.port && current.port !== "443")) {
      throw new Error("Only public HTTPS websites on port 443 are supported.");
    }
    const address = await resolvePublicHost(current.hostname,resolver);
    const result = await requestOnce(current,address,maxBytes,timeoutMs);
    if (!("redirect" in result)) return {url:current.toString(),html:result.html,contentType:result.contentType};
    if (!result.redirect) throw new Error("Website redirect did not include a destination.");
    if (redirects === maxRedirects) throw new Error("Website exceeded the redirect limit.");
    current = new URL(result.redirect,current);
  }
  throw new Error("Website redirect limit exceeded.");
}

function cleanText(value) {
  return value.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi," ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi," ")
    .replace(/<[^>]*>/g," ").replace(/&nbsp;/gi," ").replace(/&amp;/gi,"&")
    .replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'")
    .replace(/\s+/g," ").trim();
}
export function extractWebsiteSignals(html, pageUrl) {
  const base = new URL(pageUrl);
  const title = cleanText((html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i) || [,""])[1]).slice(0,200);
  const descriptionTag = html.match(/<meta\b[^>]*name=["']description["'][^>]*content=["']([^"']*)["'][^>]*>/i);
  const description = cleanText(descriptionTag?.[1] || "").slice(0,500);
  const headings = [...html.matchAll(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/gi)]
    .map(match=>cleanText(match[1])).filter(Boolean).slice(0,30);
  const links = [];
  for (const match of html.matchAll(/<a\b[^>]*href=["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    try {
      const url = new URL(match[1],base);
      if (url.origin === base.origin && ["https:","http:"].includes(url.protocol) && links.length < 100) {
        links.push({url:url.toString(),label:cleanText(match[2]).slice(0,120)});
      }
    } catch {}
  }
  const images = [];
  for (const match of html.matchAll(/<img\b[^>]*src=["']([^"']+)["'][^>]*>/gi)) {
    try {
      const url = new URL(match[1],base);
      if (url.origin === base.origin && images.length < 50) images.push(url.toString());
    } catch {}
  }
  const forms = [...html.matchAll(/<form\b[^>]*>/gi)].slice(0,20).map(match => {
    const action = (match[0].match(/action=["']([^"']*)["']/i) || [,""])[1];
    const method = (match[0].match(/method=["']([^"']*)["']/i) || [,"get"])[1].toLowerCase();
    let target = base.toString();
    try { target = new URL(action || base.toString(),base).toString(); } catch {}
    return {action:target,method:method === "post" ? "post" : "get"};
  });
  return {title,description,headings,links,images,forms};
}

function robotsRules(content) {
 const groups=[];let agents=[];let rules=[];
 const flush=()=>{if(agents.length)groups.push({agents:agents.map(x=>x.toLowerCase()),rules});agents=[];rules=[];};
 for(const raw of String(content||"").split(/\r?\n/)){
  const line=raw.split("#")[0].trim();if(!line)continue;
  const split=line.indexOf(":");if(split<0)continue;
  const key=line.slice(0,split).trim().toLowerCase();const value=line.slice(split+1).trim();
  if(key==="user-agent"){if(rules.length)flush();agents.push(value);}
  else if((key==="allow"||key==="disallow")&&agents.length&&value)rules.push({allow:key==="allow",path:value});
 }
 flush();
 const matching=groups.filter(group=>group.agents.includes("*")||group.agents.includes("appxnativeconverter"));
 return matching.flatMap(group=>group.rules);
}
function robotsAllows(url,rules) {
 const target=url.pathname+url.search;
 const matches=rules.filter(rule=>target.startsWith(rule.path)).sort((a,b)=>b.path.length-a.path.length);
 return !matches.length||matches[0].allow;
}
export async function crawlPublicWebsite(startUrl,{fetcher=fetchPublicHtml,maxPages=8,robotsContent=""}={}){
 const start=new URL(startUrl);const rules=robotsRules(robotsContent);const queue=robotsAllows(start,rules)?[start.toString()]:[];const seen=new Set();const pages=[];
 while(queue.length&&pages.length<Math.min(Math.max(maxPages,1),12)){
  const next=queue.shift();if(seen.has(next))continue;seen.add(next);
  try{
   const page=await fetcher(next);const signals=extractWebsiteSignals(page.html,page.url);
   pages.push({url:page.url,title:signals.title,description:signals.description,headings:signals.headings,links:signals.links,images:signals.images,forms:signals.forms});
   for(const link of signals.links){if(queue.length+pages.length>=maxPages)break;const u=new URL(link.url);if(u.origin===start.origin&&!seen.has(u.toString())&&robotsAllows(u,rules))queue.push(u.toString());}
  }catch(error){pages.push({url:next,error:String(error.message||"Page unavailable").slice(0,160)});}
 }
 const first=pages.find(p=>!p.error);
 if(!first)throw new Error("No accessible page was returned by the website.");
 const headings=[...new Set(pages.flatMap(p=>p.headings||[]))].slice(0,60);
 const links=[...new Map(pages.flatMap(p=>p.links||[]).map(link=>[link.url,link])).values()].slice(0,100);
 const images=[...new Set(pages.flatMap(p=>p.images||[]))].slice(0,50);
 return {...first,headings,links,images,pages,pageCount:pages.length};
}
