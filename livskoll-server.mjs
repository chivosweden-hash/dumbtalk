import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";

const origin = process.env.LIVSKOLL_ORIGIN || "https://chivo-livskoll.good-sugar-0932.chatgpt.site";
const secret = process.env.LIVSKOLL_TOKEN || "";
function key() { return createHash("sha256").update(secret).digest(); }
function authorized(req) {
  const supplied = Buffer.from(req.headers.authorization || "");
  const expected = Buffer.from("Bearer " + secret);
  return secret.length >= 43 && supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
function reply(res, status, value, cors = false) {
  res.writeHead(status, {
    "content-type": "application/json", "cache-control": "no-store",
    ...(cors ? { "access-control-allow-origin": origin, "vary": "Origin" } : {})
  });
  res.end(JSON.stringify(value));
}
function clean(item) {
  if (!item || !["task","event","subscription"].includes(item.kind) ||
      typeof item.title !== "string" || item.title.length > 160) throw Error("Invalid item");
  const out = {kind:item.kind,title:item.title,done:item.done === true};
  for (const field of ["date","time","endDate","endTime","deadline"]) {
    const value = item[field] || "";
    if (typeof value !== "string" || (value && !(field.toLowerCase().includes("time") ? /^([01]\d|2[0-3]):[0-5]\d$/ : /^\d{4}-\d{2}-\d{2}$/).test(value))) throw Error("Invalid date");
    out[field] = value;
  }
  out.amount = typeof item.amount === "number" && Number.isFinite(item.amount) && item.amount >= 0 ? item.amount : null;
  out.extra = typeof item.extra === "number" && Number.isFinite(item.extra) && item.extra >= 0 ? item.extra : 0;
  out.period = ["month","year","quarter","week"].includes(item.period) ? item.period : "month";
  out.status = ["active","paused","cancelled"].includes(item.status) ? item.status : "active";
  return out;
}
export async function receiveLivskoll(req, res, dataDir) {
  if (req.headers.origin !== origin) return reply(res,403,{error:"Origin rejected"});
  if (req.method === "OPTIONS") {
    res.writeHead(204, {"access-control-allow-origin":origin,"access-control-allow-methods":"POST, OPTIONS",
      "access-control-allow-headers":"authorization, content-type","vary":"Origin",
      "access-control-allow-private-network":"true"});
    return res.end();
  }
  if (req.method !== "POST" || !authorized(req)) return reply(res,403,{error:"Forbidden"},true);
  try {
    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 2000000) throw Error("Too large");
    }
    const input = JSON.parse(raw);
    if (input.version !== 1 || !Array.isArray(input.items) || input.items.length > 3000) throw Error("Invalid snapshot");
    const security = input.security && Number.isSafeInteger(input.security.alerts) && input.security.alerts >= 0 &&
      Number.isFinite(input.security.checkedAt) ? {alerts:input.security.alerts,checkedAt:input.security.checkedAt} : null;
    const snapshot = {updatedAt:new Date().toISOString(),items:input.items.map(clean),security};
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm",key(),iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(snapshot),"utf8"),cipher.final()]);
    const file = join(dataDir,"livskoll.snapshot");
    const temp = file + "." + randomBytes(8).toString("hex");
    await writeFile(temp,Buffer.concat([iv,cipher.getAuthTag(),ciphertext]),{mode:0o600,flag:"wx"});
    await rename(temp,file);
    return reply(res,200,{ok:true},true);
  } catch { return reply(res,400,{error:"Invalid snapshot or storage unavailable"},true); }
}
export async function readLivskoll(res, dataDir) {
  if (secret.length < 43) return reply(res,503,{error:"Livskoll is not configured"});
  try {
    const data = await readFile(join(dataDir,"livskoll.snapshot"));
    const decipher = createDecipheriv("aes-256-gcm",key(),data.subarray(0,12));
    decipher.setAuthTag(data.subarray(12,28));
    const plain = Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]);
    return reply(res,200,JSON.parse(plain.toString("utf8")));
  } catch { return reply(res,404,{error:"No readable Livskoll overview"}); }
}
