import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";

const origin = process.env.LIVSKOLL_ORIGIN || "https://chivo-livskoll.good-sugar-0932.chatgpt.site";
const secret = process.env.LIVSKOLL_TOKEN || "";
const key = createHash("sha256").update(secret).digest();
let serial = Promise.resolve();
function exclusive(fn) {
  const next = serial.catch(()=>{}).then(fn);
  serial = next;
  return next;
}
function authorized(req) {
  const a=Buffer.from(req.headers.authorization||""), b=Buffer.from("Bearer "+secret);
  return secret.length>=43 && a.length===b.length && timingSafeEqual(a,b);
}
function reply(res,status,data,cors=false) {
  res.writeHead(status,{"content-type":"application/json","cache-control":"no-store",
    ...(cors?{"access-control-allow-origin":origin,"vary":"Origin"}:{})});
  res.end(JSON.stringify(data));
}
async function read(dir,name) {
  const b=await readFile(join(dir,name));
  const d=createDecipheriv("aes-256-gcm",key,b.subarray(0,12));
  d.setAuthTag(b.subarray(12,28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)),d.final()]).toString("utf8"));
}
async function write(dir,name,value) {
  const iv=randomBytes(12), c=createCipheriv("aes-256-gcm",key,iv);
  const body=Buffer.concat([c.update(JSON.stringify(value),"utf8"),c.final()]);
  const file=join(dir,name), tmp=file+"."+randomBytes(8).toString("hex");
  await writeFile(tmp,Buffer.concat([iv,c.getAuthTag(),body]),{mode:0o600,flag:"wx"});
  await rename(tmp,file);
}
async function queue(dir) { try{return await read(dir,"livskoll.actions")}catch(e){if(e.code==="ENOENT")return [];throw e} }
async function body(req) {
  let raw="";
  for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>12000000)throw Error("Too large")}
  return JSON.parse(raw);
}
function clean(i) {
  if(!i||!["task","event","subscription","note"].includes(i.kind)||typeof i.title!=="string"||i.title.length>1024)throw Error("Invalid item");
  const out={kind:i.kind,title:i.title,done:i.done===true};
  for(const f of ["date","time","endDate","endTime","deadline"]){
    const v=i[f]||"";
    if(typeof v!=="string"||(v&&!(f.toLowerCase().includes("time")?/^([01]\d|2[0-3]):[0-5]\d$/:/^\d{4}-\d{2}-\d{2}$/).test(v)))throw Error("Invalid date");
    out[f]=v;
  }
  out.amount=typeof i.amount==="number"&&Number.isFinite(i.amount)&&i.amount>=0?i.amount:null;
  out.extra=typeof i.extra==="number"&&Number.isFinite(i.extra)&&i.extra>=0?i.extra:0;
  out.period=["month","year","quarter","week"].includes(i.period)?i.period:"month";
  out.status=["active","paused","cancelled"].includes(i.status)?i.status:"active";
  if(typeof i.id==="string"&&i.id.length<=600&&["local","google"].includes(i.source)){
    out.id=i.id;out.source=i.source;out.version=typeof i.version==="string"?i.version.slice(0,100):"";
  }
  if(i.kind==="note"&&typeof i.body==="string")out.body=i.body.slice(0,6000);
  return out;
}
export async function receiveLivskoll(req,res,dir) {
  if(req.headers.origin!==origin)return reply(res,403,{error:"Origin rejected"});
  if(req.method==="OPTIONS"){res.writeHead(204,{"access-control-allow-origin":origin,"access-control-allow-methods":"POST, OPTIONS",
    "access-control-allow-headers":"authorization, content-type","access-control-allow-private-network":"true","vary":"Origin"});return res.end()}
  if(req.method!=="POST"||!authorized(req))return reply(res,403,{error:"Forbidden"},true);
  try{
    const input=await body(req);
    if(![1,2].includes(input.version)||!Array.isArray(input.items)||input.items.length>3000)throw Error("Invalid snapshot");
    const security=input.security&&Number.isSafeInteger(input.security.alerts)&&input.security.alerts>=0&&Number.isFinite(input.security.checkedAt)
      ?{alerts:input.security.alerts,checkedAt:input.security.checkedAt,events:Array.isArray(input.security.events)?input.security.events.slice(0,100)
        .filter(e=>["access_denied","origin_rejected","invalid_write","plaintext_rejected","unlock_failed","unlock_alarm","test"].includes(e.kind)&&Number.isFinite(e.lastAt)&&Number.isSafeInteger(e.count)&&e.count>0)
        .map(e=>({kind:e.kind,lastAt:e.lastAt,count:e.count,alert:e.alert===true})):[]}:null;
    return await exclusive(async()=>{
      const actions=await queue(dir);
      const acks=Array.isArray(input.acks)?input.acks.slice(0,500):[];
      const remaining=actions.filter(a=>!acks.some(x=>x.id===a.id&&["applied","conflict"].includes(x.result)));
      const results=acks.filter(x=>actions.some(a=>a.id===x.id)&&["applied","conflict"].includes(x.result)).map(x=>({id:x.id,result:x.result,at:Date.now()}));
      const snapshot={updatedAt:new Date().toISOString(),items:input.items.map(clean),security,
        results:results.slice(-100),editing:input.version===2&&input.editing===true};
      await write(dir,"livskoll.snapshot",snapshot);
      await write(dir,"livskoll.actions",remaining);
      return reply(res,200,{ok:true,actions:remaining.slice(0,100),protocol:2},true);
    });
  }catch{return reply(res,400,{error:"Invalid snapshot or storage unavailable"},true)}
}
export async function readLivskoll(res,dir) {
  if(secret.length<43)return reply(res,503,{error:"Livskoll is not configured"});
  try{
    const snapshot=await read(dir,"livskoll.snapshot"), actions=await queue(dir);
    return reply(res,200,{...snapshot,pending:actions.map(a=>({target:a.target,source:a.source,kind:a.kind}))});
  }catch{return reply(res,404,{error:"No readable Livskoll overview"})}
}
export async function enqueueLivskoll(req,res,dir) {
  if(req.method!=="POST"||secret.length<43)return reply(res,403,{error:"Forbidden"});
  try{
    const a=await body(req);
    return await exclusive(async()=>{
      const s=await read(dir,"livskoll.snapshot");
      const item=s.items.find(i=>i.id===a.target&&i.source===a.source);
      if(!s.editing||!item||!["local","google"].includes(item.source))return reply(res,400,{error:"Item unavailable"});
      if(a.kind==="done"&&item.kind==="task"&&typeof a.done==="boolean"){}
      else if(a.kind==="edit"&&item.source==="local"&&typeof a.title==="string"&&a.title.trim().length>0&&a.title.length<=160&&
        (a.body===undefined||(item.kind==="note"&&typeof a.body==="string"&&a.body.length<=6000))){}
      else return reply(res,400,{error:"Invalid action"});
      const actions=await queue(dir);
      if(actions.length>=500||actions.some(x=>x.target===item.id&&x.source===item.source))return reply(res,409,{error:"Action already pending"});
      actions.push({id:randomUUID(),target:item.id,source:item.source,version:item.version,kind:a.kind,
        ...(a.kind==="done"?{done:a.done}:{title:a.title.trim(),...(a.body!==undefined?{body:a.body}:{})})});
      await write(dir,"livskoll.actions",actions);
      return reply(res,200,{ok:true});
    });
  }catch{return reply(res,400,{error:"Unable to queue action"})}
}
