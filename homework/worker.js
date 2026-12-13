export class GroupDO {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async teamAction(p) {
    const kv=this.env.GROUP_KV, cfg=await getConfig(this.env);
    const user=String(p.uid||""), identity=await kv.get("identity:uid:"+user).then(v=>v?JSON.parse(v):null).catch(()=>null);
    if(p.action!=="clear" && !identity) return Response.json({ok:false,reason:"身份未绑定"},{status:403});
    if(p.action!=="clear" && !(cfg.classes||[]).includes(identity.class))return Response.json({ok:false,reason:"当前班级已停用"},{status:403});
    const teamKey=id=>"team:"+id, memberKey=(cls,sid)=>teamSidKey(cls,sid), inviteKey=(uid,id)=>"team-invite:"+uid+":"+id;
    if(p.action==="create") {
      const occupied=await kv.get(memberKey(identity.class,identity.sid)); if(occupied)return Response.json({ok:false,reason:"你已经加入一个组"},{status:409});
      if(await wasSubmittedInClass(this.env,identity.class,identity.sid))return Response.json({ok:false,reason:"你已经提交过作业，不能再创建组"},{status:409});
      const name=String(p.name||"").trim().slice(0,50); if(!name)return Response.json({ok:false,reason:"请填写组名"},{status:400});
      const id=crypto.randomUUID(); const team={id,name,class:identity.class,ownerUid:user,members:[identity.sid],created:Date.now()};
      await kv.put(teamKey(id),JSON.stringify(team)); await kv.put(memberKey(identity.class,identity.sid),id);
      return Response.json({ok:true,team});
    }
    if(p.action==="invite") {
      const id=String(p.teamId||""), team=await kv.get(teamKey(id)).then(v=>v?JSON.parse(v):null).catch(()=>null);
      if(!team||team.class!==identity.class||!team.members.includes(identity.sid))return Response.json({ok:false,reason:"你不属于这个组"},{status:403});
      if(await kv.get("grp:"+identity.class+"::team:"+id))return Response.json({ok:false,reason:"小组已提交，不能再调整成员"},{status:409});
      const targets=[...new Set((Array.isArray(p.sids)?p.sids:[]).map(String))];
      if(!targets.length)return Response.json({ok:false,reason:"请选择要邀请的同学"},{status:400});
      const inviteTargets=[];for(const sid of targets){const raw=await kv.get(identitySidKey(identity.class,sid));let target;try{target=raw?JSON.parse(raw):null}catch(_){}
        if(!target||target.class!==identity.class||sid===identity.sid||await kv.get(memberKey(identity.class,sid))||await wasSubmittedInClass(this.env,identity.class,sid))return Response.json({ok:false,reason:"被邀请人未绑定本班身份、已加入组或已提交"},{status:409});inviteTargets.push(target);}
      let pending=0,inviteCursor=null;for(;;){const opt={prefix:"team-invite:"};if(inviteCursor)opt.cursor=inviteCursor;const pg=await kv.list(opt);for(const k of pg.keys)if(k.name.endsWith(":"+id))pending++;if(pg.list_complete||!pg.cursor)break;inviteCursor=pg.cursor;}
      let fresh=0;for(const target of inviteTargets)if(!await kv.get(inviteKey(target.uid,id)))fresh++;
      if(team.members.length+pending+fresh>cfg.groupMax)return Response.json({ok:false,reason:"邀请人数超过组人数上限（含待处理邀请）"},{status:400});
      for(const target of inviteTargets)await kv.put(inviteKey(target.uid,id),JSON.stringify({teamId:id,teamName:team.name,class:team.class,inviter:identity.name,created:Date.now()}));
      return Response.json({ok:true});
    }
    if(p.action==="accept") {
      const id=String(p.teamId||""), key=inviteKey(user,id), inv=await kv.get(key); if(!inv)return Response.json({ok:false,reason:"邀请已失效"},{status:404});
      const team=await kv.get(teamKey(id)).then(v=>v?JSON.parse(v):null).catch(()=>null); if(!team||team.class!==identity.class)return Response.json({ok:false,reason:"组不存在或班级不匹配"},{status:404});
      if(await kv.get("grp:"+identity.class+"::team:"+id))return Response.json({ok:false,reason:"小组已提交，不能再加入成员"},{status:409});
      if(await kv.get(memberKey(identity.class,identity.sid)))return Response.json({ok:false,reason:"你已经加入一个组"},{status:409});
      if(await wasSubmittedInClass(this.env,identity.class,identity.sid))return Response.json({ok:false,reason:"你已经提交过作业，不能再加入组"},{status:409});
      if(team.members.length>=cfg.groupMax)return Response.json({ok:false,reason:"组人数已达上限"},{status:409});
      team.members.push(identity.sid); await kv.put(teamKey(id),JSON.stringify(team)); await kv.put(memberKey(identity.class,identity.sid),id); await kv.delete(key);
      let inviteCursor=null;for(;;){const opt={prefix:"team-invite:"+user+":"};if(inviteCursor)opt.cursor=inviteCursor;const pg=await kv.list(opt);for(const k of pg.keys)await kv.delete(k.name);if(pg.list_complete||!pg.cursor)break;inviteCursor=pg.cursor;}
      return Response.json({ok:true,team});
    }
    if(p.action==="decline") { await kv.delete(inviteKey(user,String(p.teamId||""))); return Response.json({ok:true}); }
    if(p.action==="leave") {
      const id=await kv.get(memberKey(identity.class,identity.sid)); if(!id)return Response.json({ok:false,reason:"你尚未加入组"},{status:404});
      const team=await kv.get(teamKey(id)).then(v=>v?JSON.parse(v):null).catch(()=>null); if(!team)return Response.json({ok:false,reason:"组不存在"},{status:404});
      if(await kv.get("grp:"+team.class+"::team:"+id))return Response.json({ok:false,reason:"小组已提交，不能再退出成员"},{status:409});
      team.members=team.members.filter(s=>s!==identity.sid); await kv.delete(memberKey(identity.class,identity.sid));
      if(!team.members.length){await kv.delete(teamKey(id));let cur=null;for(;;){const opt={prefix:"team-invite:"};if(cur)opt.cursor=cur;const pg=await kv.list(opt);for(const k of pg.keys)if(k.name.endsWith(":"+id))await kv.delete(k.name);if(pg.list_complete||!pg.cursor)break;cur=pg.cursor;}}else{if(team.ownerUid===user){let ownerRaw=await kv.get(identitySidKey(team.class,team.members[0]));try{team.ownerUid=ownerRaw?JSON.parse(ownerRaw).uid:""}catch(_){team.ownerUid=""}}await kv.put(teamKey(id),JSON.stringify(team));}
      return Response.json({ok:true});
    }
    if(p.action==="clear") {
      for(const prefix of ["team:","team-sid:","team-invite:"]){let cursor=null;for(;;){const q={prefix};if(cursor)q.cursor=cursor;const page=await kv.list(q);for(const k of page.keys)await kv.delete(k.name);if(page.list_complete||!page.cursor)break;cursor=page.cursor;}}
      return Response.json({ok:true});
    }
    return Response.json({ok:false,reason:"未知操作"},{status:400});
  }

  async fetch(req) {
    const { action, group, payload } = await req.json();
    if (action === "team") return this.state.blockConcurrencyWhile(() => this.teamAction(payload || {}));
    if (action !== "commit") return new Response("Unknown DO action", { status: 400 });

    return this.state.blockConcurrencyWhile(async () => {
      // 一次性临时凭证：和提交记录放在同一个串行区内核销，保证只能用一次
      const grant = payload.grant ? String(payload.grant).trim() : "";
      let grantRecord = null;
      if (grant) {
        const raw = await this.env.GROUP_KV.get("grant:" + grant);
        try { grantRecord = raw ? JSON.parse(raw) : null; } catch (_) {}
        if (!grantRecord || grantRecord.used) {
          return Response.json({ ok: false, reason: "临时凭证无效或已被使用" });
        }
      }

      const nonce = payload.claims && payload.claims.nonce;
      if (nonce) {
        if (await this.state.storage.get("nonce:" + nonce)) {
          return Response.json({ ok: false, reason: "该上传凭证已被使用" });
        }
        const cutoff = Date.now() - 24 * 3600 * 1000;
        const old = await this.state.storage.list({ prefix: "nonce:" });
        for (const [k, v] of old) if (v < cutoff) await this.state.storage.delete(k);
      }

      const raw = await this.env.GROUP_KV.get(`grp:${group}`);
      const g = raw ? JSON.parse(raw) : { members: [], files: [] };
      if(payload.claims && payload.claims.mode==="team"){
        const teamRaw=await this.env.GROUP_KV.get("team:"+payload.claims.teamId);let teamNow=null;try{teamNow=teamRaw?JSON.parse(teamRaw):null}catch(_){}
        if(!teamNow||teamNow.class!==payload.claims.class||payload.sids.length!==teamNow.members.length||payload.sids.some(s=>!teamNow.members.includes(s)))return Response.json({ok:false,reason:"组员名单在上传期间发生变化，请刷新后重试"});
      }

      for (const sid of payload.sids) {
        if (g.members.includes(sid) || await wasSubmittedInClass(this.env,payload.file.class,sid)) return Response.json({ ok: false, reason: `该身份已经提交过` });
      }

      g.class = payload.file.class;
      g.teamId = payload.file.teamId || null;
      g.teamName = payload.file.teamName || "个人提交";
      g.members = [...new Set([...g.members, ...payload.sids])];
      g.files.push(payload.file);

      await this.env.GROUP_KV.put(`grp:${group}`, JSON.stringify(g));
      for(const sid of payload.sids)await this.env.GROUP_KV.put(submittedSidKey(payload.file.class,sid),group);
      if (nonce) await this.state.storage.put("nonce:" + nonce, Date.now());
      if (grant) {
        await this.env.GROUP_KV.put("grant:" + grant, JSON.stringify({
          created: grantRecord.created || Date.now(),
          note: grantRecord.note || "",
          used: true,
          usedAt: Date.now(),
          usedBy: group
        }));
      }
      return Response.json({ ok: true });
    });
  }
}

function b64urlEncode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s) {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - b64.length % 4) % 4));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function toHex(buffer) {
  return [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, "0")).join("");
}

async function hmacHex(env, message) {
  const secret = env.UPLOAD_SECRET || env.ADMIN_PASS || "";
  if (!secret) throw new Error("缺少 UPLOAD_SECRET 或 ADMIN_PASS 配置");
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
                                            { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  return toHex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}

function timingSafeEqual(a, b) {
  const x = String(a), y = String(b);
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  return diff === 0;
}

async function signPayload(env, payload) {
  const encoded = b64urlEncode(JSON.stringify(payload));
  return encoded + "." + (await hmacHex(env, encoded));
}

async function readPayload(env, token) {
  if (typeof token !== "string" || !token) return null;
  const dot = token.lastIndexOf(".");
  if (dot < 1) return null;
  const encoded = token.slice(0, dot);
  const expected = await hmacHex(env, encoded);
  if (!timingSafeEqual(token.slice(dot + 1), expected)) return null;
  try {
    const payload = JSON.parse(b64urlDecode(encoded));
    if (!payload || typeof payload !== "object") return null;
    if (typeof payload.exp !== "number" || Date.now() > payload.exp) return null;
    return payload;
  } catch { return null; }
}

async function makeAdminToken(env) {
  return signPayload(env, { scope: "admin", exp: Date.now() + 2 * 3600 * 1000 });
}

async function adminOk(req, env, token) {
  if (await authOk(req, env)) return true;
  const payload = await readPayload(env, token);
  return !!(payload && payload.scope === "admin");
}

function escapeHtml(s) {
  return String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const ALLOWED_EXT = new Set([
  "mp4", "mov", "mkv", "avi", "webm", "m4v", "mp3", "wav", "m4a", "aac", "flac", "ogg",
  "png", "jpg", "jpeg", "gif", "webp", "ppt", "pptx", "pdf", "doc", "docx", "zip", "rar", "7z", "txt", "bin"
]);

function safeExt(filename) {
  const m = String(filename || "").match(/\.([A-Za-z0-9]{1,8})$/);
  const raw = m ? m[1] : "bin";
  return ALLOWED_EXT.has(raw.toLowerCase()) ? raw : "bin";
}

function buildObjectKey(group, sids, filename, names) {
  const clean = s => String(s).trim().replaceAll("/", "_").replaceAll("\\", "_").replaceAll(":", "_").replaceAll("*", "_").replaceAll("?", "_").replaceAll("\"", "_").replaceAll("<", "_").replaceAll(">", "_").replaceAll("|", "_").replace(/\s/g, "_").slice(0, 50);
  const cls = clean(group);
  const label = [cls, ...(names || sids).map(clean)].join("_");
  return cls + "/" + crypto.randomUUID() + "/" + label + "." + safeExt(filename);
}

function encodeStorageKey(key) {
  return String(key).split("/").map(encodeURIComponent).join("/");
}

async function listGroupKeys(env) {
  const out = [];
  let cursor = null;
  for (;;) {
    const opts = { prefix: "grp:" };
    if (cursor) opts.cursor = cursor;
    const page = await env.GROUP_KV.list(opts);
    for (const k of page.keys) out.push(k.name);
    if (page.list_complete || !page.cursor) break;
    cursor = page.cursor;
  }
  return out;
}

function storageClient(store) {
  if (store.backend === "b2") {
    return new S3Client({
      endpoint: store.b2.s3Endpoint || `https://s3.${store.b2.region}.backblazeb2.com`,
      bucket: store.b2.bucketName,
      region: store.b2.region,
      accessKeyId: store.b2.applicationKeyId,
      secretAccessKey: store.b2.applicationKey
    });
  }
  if (store.backend === "s3") return new S3Client(store.s3);
  return null;
}

async function deleteStorageObject(store, key) {
  if (store.backend === "webdav") {
    const dav = store.webdav;
    const base = String(dav.baseUrl || "").replace(/\/+$/, "");
    if (!base) return;
    try {
      await fetch(base + "/" + encodeStorageKey(key), {
        method: "DELETE",
        headers: { Authorization: "Basic " + btoa(dav.username + ":" + dav.password) }
      });
    } catch (_) {}
    return;
  }
  const client = storageClient(store);
  if (client) await client.deleteObject(key).catch(() => {});
}

function normalizeGrant(s) {
  return String(s == null ? "" : s).trim().toLowerCase();
}

async function getGrant(env, id) {
  if (!id) return null;
  const raw = await env.GROUP_KV.get("grant:" + id);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (_) { return null; }
}

async function listGrants(env) {
  const out = [];
  let cursor = null;
  for (;;) {
    const opts = { prefix: "grant:" };
    if (cursor) opts.cursor = cursor;
    const page = await env.GROUP_KV.list(opts);
    for (const k of page.keys) {
      let meta = {};
      try { meta = JSON.parse(await env.GROUP_KV.get(k.name) || "{}"); } catch (_) {}
      out.push({ id: k.name.slice("grant:".length), ...meta });
    }
    if (page.list_complete || !page.cursor) break;
    cursor = page.cursor;
  }
  return out.sort((a, b) => (b.created || 0) - (a.created || 0));
}

// 临时凭证只绕过「截止时间」；管理员手动关闭提交仍一律拒绝
async function assertSubmissionOpen(env, hasGrant) {
  const cfg = await getConfig(env);
  if (!cfg.submissionOpen) return "当前已关闭提交";
  const deadline = await getDeadline(env);
  if (hasGrant !== true && deadline !== null && Date.now() >= deadline) return "提交已截止";
  return null;
}

function byteStream(bytes) {
  return new ReadableStream({
    start(c) { c.enqueue(bytes); c.close(); }
  });
}

function isValidStudentId(sid) {
  if (typeof sid !== "string") return false;
  sid = sid.trim();
  if (!/^\d{1,10}$/.test(sid)) return false;
  const n = Number(sid);
  return n >= 1 && n <= 9999999999;
}

function sidScope(cls,sid){return encodeURIComponent(String(cls))+":"+String(sid);}
function identitySidKey(cls,sid){return "identity:sid:"+sidScope(cls,sid);}
function teamSidKey(cls,sid){return "team-sid:"+sidScope(cls,sid);}
function submittedSidKey(cls,sid){return "submitted:"+sidScope(cls,sid);}
async function wasSubmittedInClass(env,cls,sid){
  if(await env.GROUP_KV.get(submittedSidKey(cls,sid)))return true;
  const oldGroup=await env.GROUP_KV.get("sid:"+sid);if(!oldGroup)return false;
  if(oldGroup===cls){await env.GROUP_KV.put(submittedSidKey(cls,sid),oldGroup);return true;}
  try{const old=JSON.parse(await env.GROUP_KV.get("grp:"+oldGroup)||"null");if(old&&old.class===cls){await env.GROUP_KV.put(submittedSidKey(cls,sid),oldGroup);return true;}}catch(_){}
  return false;
}
function isValidGroupName(name) {
  if (typeof name !== "string") return false;
  name = name.trim();
  if (!name || name.length > 50) return false;
  return /^[\u4e00-\u9fa5a-zA-Z0-9 _\-]+$/.test(name);
}

async function getConfig(env) {
  const raw = await env.GROUP_KV.get("config");
  const def = {
    groupMin: 2, groupMax: 4, submissionMode: "both", submitTypes: ["video"], submissionOpen: true,
    classes: [], oauthIssuer: "", oauthClientId: ""
  };
  if (!raw) return def;
  try { const cfg=JSON.parse(raw); delete cfg.expectedSids; const out={...def,...cfg}; if(!["personal","team","both"].includes(out.submissionMode))out.submissionMode="both"; return out; } catch { return def; }
}

function randomB64url(bytes) { let bin=""; for(const b of bytes)bin+=String.fromCharCode(b); return btoa(bin).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,""); }

async function oauthUser(req, env) {
  const m = /(?:^|;\s*)hw_session=([^;]+)/.exec(req.headers.get("Cookie") || "");
  if (!m) return null;
  const p = await readPayload(env, m[1]);
  return p && p.scope === "homework-user" && p.uid ? p : null;
}

function oauthErrorPage(title, msg, status = 400) {
  const titleKey = title, msgKey = msg;
  const html = `<!DOCTYPE html><html><head>${uiHead(titleKey)}</head><body class="app front"><main class="shell"><header class="hero"><div class="brand"><span class="dot"></span> <span data-i18n="作业提交系统">作业提交系统</span></div><h1>${escapeHtml(titleKey)}</h1></header><section class="glass card"><p class="msg err" style="margin-top:0">${escapeHtml(msgKey)}</p><p class="lede">请返回首页重新发起授权登录。</p><a class="btn btn-primary btn-block" href="/">返回首页</a></section><footer class="foot">该系统全量开源：<a href="https://github.com/WhisperSea-LS/lsocean-web" target="_blank" rel="noopener noreferrer">github.com/WhisperSea-LS/lsocean-web</a></footer></main></body></html>`;
  return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

async function oauthStart(req, env) {
  const cfg = await getConfig(env), origin = new URL(req.url).origin;
  if (!cfg.oauthIssuer || !cfg.oauthClientId) return oauthErrorPage("OAuth 未配置", "管理员尚未配置 OAuth 通行证", 503);
  const state = randomB64url(crypto.getRandomValues(new Uint8Array(32)));
  const verifier = randomB64url(crypto.getRandomValues(new Uint8Array(48)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");
  await env.GROUP_KV.put("oauth-state:" + state, JSON.stringify({ verifier, exp: Date.now() + 600000 }), { expirationTtl: 600 });
  const u = new URL("/oauth/authorize", cfg.oauthIssuer);
  u.search = new URLSearchParams({ response_type:"code", client_id:cfg.oauthClientId, redirect_uri:origin+"/oauth/callback", scope:"profile", state, code_challenge:challenge, code_challenge_method:"S256" });
  return Response.redirect(u.toString(), 302);
}

async function oauthCallback(req, env) {
  const url = new URL(req.url), state = url.searchParams.get("state") || "", code = url.searchParams.get("code") || "";
  const raw = await env.GROUP_KV.get("oauth-state:" + state); await env.GROUP_KV.delete("oauth-state:" + state);
  let tx; try { tx = raw ? JSON.parse(raw) : null; } catch (_) {}
  if (!tx || tx.exp < Date.now() || !code) return oauthErrorPage("授权已失效", "OAuth 授权已失效，请重新登录", 400);
  const cfg = await getConfig(env), origin = url.origin, redirectUri = origin + "/oauth/callback";
  try {
    const tokenRes = await fetch(new URL("/oauth/token", cfg.oauthIssuer), { method:"POST", headers:{"Content-Type":"application/x-www-form-urlencoded"}, body:new URLSearchParams({grant_type:"authorization_code",client_id:cfg.oauthClientId,redirect_uri:redirectUri,code,code_verifier:tx.verifier}) });
    const token = await tokenRes.json(); if (!tokenRes.ok || !token.access_token) throw new Error("授权码兑换失败");
    const profileRes = await fetch(new URL("/oauth/userinfo", cfg.oauthIssuer), { headers:{Authorization:"Bearer " + token.access_token} });
    const profile = await profileRes.json(); if (!profileRes.ok || !profile.sub) throw new Error("无法读取账号资料");
    const session = await signPayload(env, { scope:"homework-user", uid:String(profile.sub), exp:Date.now()+7*24*3600*1000 });
    return new Response(null, { status:302, headers:{Location:"/", "Set-Cookie":"hw_session="+session+"; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=604800", "Cache-Control":"no-store"} });
  } catch (e) { return oauthErrorPage("登录失败", "OAuth 登录失败：" + e.message, 502); }
}

async function handleIdentity(req, env) {
  const user = await oauthUser(req, env); if (!user) return Response.json({ ok:false }, { status:401 });
  if (req.method === "GET") {
    const raw = await env.GROUP_KV.get("identity:uid:" + user.uid); let identity=null;
    try { identity = raw ? JSON.parse(raw) : null; } catch (_) {}
    if(identity){const key=identitySidKey(identity.class,identity.sid);if(!await env.GROUP_KV.get(key)){const legacy=await env.GROUP_KV.get("identity:sid:"+identity.sid);let oldRec;try{oldRec=legacy?JSON.parse(legacy):null}catch(_){}if(oldRec&&oldRec.uid===user.uid){await env.GROUP_KV.put(key,JSON.stringify(identity));await env.GROUP_KV.delete("identity:sid:"+identity.sid);}}}
    return Response.json({ ok:true, identity, classes:(await getConfig(env)).classes || [] }, {headers:{"Cache-Control":"no-store"}});
  }
  if (req.method !== "POST") return new Response("Method Not Allowed", {status:405});
  let body; try { body=await req.json(); } catch (_) { return new Response("请求格式错误",{status:400}); }
  const cls=String(body.class||"").trim(), name=String(body.name||"").trim(), sidRaw=String(body.sid||"").trim(), cfg=await getConfig(env); const sid=String(Number(sidRaw));
  if (!(cfg.classes||[]).includes(cls) || !name || name.length>50 || !isValidStudentId(sid)) return new Response("班级、姓名或学号无效",{status:400});
  const existingRaw=await env.GROUP_KV.get("identity:uid:"+user.uid); let existing=null; try{existing=existingRaw?JSON.parse(existingRaw):null}catch(_){}
  if(existing && (existing.sid!==sid || existing.class!==cls || existing.name!==name)) return new Response("该账号已绑定身份；如需修改，请联系管理员",{status:409});
  const identity={uid:user.uid,class:cls,name,sid};
  const old=await env.GROUP_KV.get(identitySidKey(cls,sid));
  if (old) { let rec; try{rec=JSON.parse(old)}catch(_){} if (!rec || rec.uid!==user.uid) return new Response("该班级学号已绑定其他账号",{status:409}); }
  await env.GROUP_KV.put(identitySidKey(cls,sid),JSON.stringify(identity));
  await env.GROUP_KV.put("identity:uid:"+user.uid,JSON.stringify(identity));
  return Response.json({ok:true,identity});
}

async function handleTeams(req, env) {
  const user=await oauthUser(req,env); if(!user)return Response.json({ok:false},{status:401});
  const uid=user.uid, kv=env.GROUP_KV;
  if(req.method==="GET"){
    await normalizeIdentityKeys(env);
    const raw=await kv.get("identity:uid:"+uid);let identity=null;try{identity=raw?JSON.parse(raw):null}catch(_){}
    if(!identity)return Response.json({ok:false,reason:"请先绑定身份"},{status:403});
    const teamId=await kv.get(teamSidKey(identity.class,identity.sid));let team=null;
    if(teamId){try{team=JSON.parse(await kv.get("team:"+teamId)||"null")}catch(_) {}}
    const teamMembers=[]; if(team)for(const sid of team.members){try{const m=JSON.parse(await kv.get(identitySidKey(identity.class,sid))||"null");if(m)teamMembers.push({sid:m.sid,name:m.name,submitted:await wasSubmittedInClass(env,identity.class,m.sid)});}catch(_){}}
    const invites=[];let cur=null;for(;;){const opt={prefix:"team-invite:"+uid+":"};if(cur)opt.cursor=cur;const pg=await kv.list(opt);for(const k of pg.keys){try{invites.push({teamId:k.name.slice(("team-invite:"+uid+":").length),...(JSON.parse(await kv.get(k.name)||"{}"))})}catch(_){} }if(pg.list_complete||!pg.cursor)break;cur=pg.cursor;}
    const candidates=[];let cursor=null;for(;;){const opt={prefix:"identity:sid:"};if(cursor)opt.cursor=cursor;const pg=await kv.list(opt);for(const k of pg.keys){try{const x=JSON.parse(await kv.get(k.name)||"null");if(x&&x.class===identity.class&&x.uid!==uid&&!await kv.get(teamSidKey(identity.class,x.sid))&&!await wasSubmittedInClass(env,identity.class,x.sid))candidates.push({sid:x.sid,name:x.name});}catch(_){} }if(pg.list_complete||!pg.cursor)break;cursor=pg.cursor;}
    const cfg=await getConfig(env),mySubmitted=await wasSubmittedInClass(env,identity.class,identity.sid),teamSubmitted=!!(team&&await kv.get("grp:"+identity.class+"::team:"+team.id));return Response.json({ok:true,identity,team,teamMembers,invites,candidates,mySubmitted,teamSubmitted,groupMin:cfg.groupMin,groupMax:cfg.groupMax},{headers:{"Cache-Control":"no-store"}});
  }
  if(req.method!=="POST")return new Response("Method Not Allowed",{status:405});
  let body;try{body=await req.json()}catch(_){return new Response("请求格式错误",{status:400})}
  const id=env.GROUP_DO.idFromName("submissions"),stub=env.GROUP_DO.get(id);
  return stub.fetch("https://do/team",{method:"POST",body:JSON.stringify({action:"team",payload:{...body,uid}})});
}

async function handleClearTeams(req,env){
  if(req.method!=="POST")return new Response("Method Not Allowed",{status:405});
  const fd=await req.formData();if(!await adminOk(req,env,fd.get("token")))return basicChallenge();
  const id=env.GROUP_DO.idFromName("submissions"),stub=env.GROUP_DO.get(id);
  await stub.fetch("https://do/team-clear",{method:"POST",body:JSON.stringify({action:"team",payload:{action:"clear"}})});
  return Response.redirect(new URL(req.url).origin+"/admin",302);
}

async function getStorageConfig(env) {
  const raw = await env.GROUP_KV.get("storage");
  const def = {
    backend: "s3",
    s3: { endpoint: "", bucket: "", region: "", accessKeyId: "", secretAccessKey: "" },
    webdav: { baseUrl: "", username: "", password: "" },
    b2: { applicationKeyId: "", applicationKey: "", bucketName: "", region: "us-west-004", s3Endpoint: "" }
  };
  if (!raw) return def;
  try {
    const parsed = JSON.parse(raw);
    return {
      backend: ["s3", "webdav", "b2"].includes(parsed.backend) ? parsed.backend : "s3",
      s3: { ...def.s3, ...(parsed.s3 || {}) },
      webdav: { ...def.webdav, ...(parsed.webdav || {}) },
      b2: { ...def.b2, ...(parsed.b2 || {}) }
    };
  } catch { return def; }
}

async function getNameMap(env, className) {
  const out={}; let cursor=null;
  for (;;) {
    const opts={prefix:"identity:sid:"}; if(cursor)opts.cursor=cursor;
    const page=await env.GROUP_KV.list(opts);
    for(const k of page.keys){try{const v=JSON.parse(await env.GROUP_KV.get(k.name)||"null");if(v&&(!className||v.class===className))out[v.sid]=v.class+"_"+v.name;}catch(_){}}
    if(page.list_complete||!page.cursor)break; cursor=page.cursor;
  }
  return out;
}

function labelOf(map, sid) { return map[String(sid)] || String(sid); }

function buildDownloadName(nmap, key, originalName) {
  const base = String(key || "").split("/").pop() || "";
  return base || null;
}

async function getDeadline(env) {
  const v = await env.GROUP_KV.get("deadline");
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

class S3Client {
  constructor(cfg) {
    this.endpoint = (cfg.endpoint || "").replace(/\/+$/, "");
    this.bucket = cfg.bucket;
    this.accessKey = (cfg.accessKeyId || "").trim();
    this.secretKey = (cfg.secretAccessKey || "").trim();
    this.region = (cfg.region || "us-west-004").trim();
  }

  encodeKey(key) {
    return encodeURIComponent(key).replace(/%2F/g, "/");
  }

  strictEncode(str) {
    return encodeURIComponent(str).replace(/[!'()*]/g,
                                           c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  }

  async sha256(message) {
    const msgBuffer = typeof message === "string"
    ? new TextEncoder().encode(message) : message;
    const hashBuffer = await crypto.subtle.digest("SHA-256", msgBuffer);
    return [...new Uint8Array(hashBuffer)]
    .map(b => b.toString(16).padStart(2, "0")).join("");
  }

  async hmac(key, message) {
    const cryptoKey = await crypto.subtle.importKey(
      "raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
    );
    return crypto.subtle.sign("HMAC", cryptoKey, message);
  }

  bytesToHex(bytes) {
    return [...new Uint8Array(bytes)]
    .map(b => b.toString(16).padStart(2, "0")).join("");
  }

  async getSignatureKey(dateStamp) {
    const kDate = await this.hmac(
      new TextEncoder().encode("AWS4" + this.secretKey),
                                  new TextEncoder().encode(dateStamp)
    );
    const kRegion = await this.hmac(kDate, new TextEncoder().encode(this.region));
    const kService = await this.hmac(kRegion, new TextEncoder().encode("s3"));
    const kSigning = await this.hmac(kService, new TextEncoder().encode("aws4_request"));
    return kSigning;
  }

  async testConnection() {
    try {
      const now = new Date();
      const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
      const dateStamp = amzDate.slice(0, 8);
      const baseUrl = this.endpoint.replace(/\/+$/, "");
      const url = new URL(`${baseUrl}/${this.bucket}/`);
      const host = url.host;
      const canonicalUri = url.pathname;

      const actualQuery = "list-type=2&max-keys=1";
      const queryParams = { "list-type": "2", "max-keys": "1" };
      const canonicalQueryString = Object.keys(queryParams).sort()
      .map(k => `${this.strictEncode(k)}=${this.strictEncode(queryParams[k])}`)
      .join("&");

      const canonicalHeaders = `host:${host}\nx-amz-content-sha256:UNSIGNED-PAYLOAD\nx-amz-date:${amzDate}\n`;
      const signedHeaders = "host;x-amz-content-sha256;x-amz-date";

      const canonicalRequest = [
        "GET", canonicalUri, canonicalQueryString,
        canonicalHeaders, signedHeaders, "UNSIGNED-PAYLOAD"
      ].join("\n");

      const hashedCr = await this.sha256(canonicalRequest);
      const scope = `${dateStamp}/${this.region}/s3/aws4_request`;
      const stringToSign = [
        "AWS4-HMAC-SHA256", amzDate, scope, hashedCr
      ].join("\n");

      const signingKey = await this.getSignatureKey(dateStamp);
      const sigBuf = await this.hmac(signingKey, new TextEncoder().encode(stringToSign));
      const signature = this.bytesToHex(sigBuf);

      const authHeader =
      `AWS4-HMAC-SHA256 ` +
      `Credential=${this.accessKey}/${scope}, ` +
      `SignedHeaders=${signedHeaders}, ` +
      `Signature=${signature}`;

      const res = await fetch(`${baseUrl}${canonicalUri}?${actualQuery}`, {
        method: "GET",
        headers: {
          "Authorization": authHeader,
          "x-amz-date": amzDate,
          "x-amz-content-sha256": "UNSIGNED-PAYLOAD",
        }
      });

      const body = await res.text();
      if (res.status === 200) return { ok: true, msg: "✅ B2 (S3兼容) 连接成功" };
      return { ok: false, msg: `❌ B2 返回 ${res.status}:\n${body.slice(0, 800)}` };
    } catch (e) {
      return { ok: false, msg: `❌ B2 连接异常: ${e.message || "未知错误"}` };
    }
  }

  async putObject(key, body, contentType) {
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const encodedKey = this.encodeKey(key);
    const canonicalUri = `/${this.bucket}/${encodedKey}`;
    const host = new URL(this.endpoint).host;
    const credential = `${this.accessKey}/${dateStamp}/${this.region}/s3/aws4_request`;

    const canonicalHeaders = `host:${host}\nx-amz-content-sha256:UNSIGNED-PAYLOAD\nx-amz-date:${amzDate}\n`;
    const signedHeaders = "host;x-amz-content-sha256;x-amz-date";

    const canonicalRequest = [
      "PUT", canonicalUri, "",
      canonicalHeaders, signedHeaders, "UNSIGNED-PAYLOAD"
    ].join("\n");

    const hashedCr = await this.sha256(canonicalRequest);
    const scope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256", amzDate, scope, hashedCr
    ].join("\n");

    const signingKey = await this.getSignatureKey(dateStamp);
    const sigBuf = await this.hmac(signingKey, new TextEncoder().encode(stringToSign));
    const signature = this.bytesToHex(sigBuf);

    const authHeader =
    `AWS4-HMAC-SHA256 ` +
    `Credential=${credential}, ` +
    `SignedHeaders=${signedHeaders}, ` +
    `Signature=${signature}`;

    const url = `${this.endpoint}${canonicalUri}`;

    return fetch(url, {
      method: "PUT",
      headers: {
        "Authorization": authHeader,
        "x-amz-date": amzDate,
        "x-amz-content-sha256": "UNSIGNED-PAYLOAD",
        "Content-Type": contentType || "application/octet-stream",
      },
      body: body,
      duplex: "half",
    });
  }

  async deleteObject(key) {
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const encodedKey = this.encodeKey(key);
    const canonicalUri = `/${this.bucket}/${encodedKey}`;
    const host = new URL(this.endpoint).host;
    const credential = `${this.accessKey}/${dateStamp}/${this.region}/s3/aws4_request`;

    const rawParams = {
      "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
      "X-Amz-Credential": credential,
      "X-Amz-Date": amzDate,
      "X-Amz-SignedHeaders": "host",
    };
    const canonicalQueryString = Object.keys(rawParams).sort()
    .map(k => `${this.strictEncode(k)}=${this.strictEncode(rawParams[k])}`)
    .join("&");

    const canonicalRequest = [
      "DELETE", canonicalUri, canonicalQueryString,
      `host:${host}`, "", "host", "UNSIGNED-PAYLOAD"
    ].join("\n");

    const stringToSign = [
      "AWS4-HMAC-SHA256", amzDate,
      `${dateStamp}/${this.region}/s3/aws4_request`,
      await this.sha256(canonicalRequest),
    ].join("\n");

    const signingKey = await this.getSignatureKey(dateStamp);
    const sigBuf = await this.hmac(signingKey, new TextEncoder().encode(stringToSign));
    const signature = this.bytesToHex(sigBuf);

    const wireQuery = Object.keys(rawParams).sort()
    .map(k => `${this.strictEncode(k)}=${this.strictEncode(rawParams[k])}`)
    .join("&");

    const finalUrl = `${this.endpoint}${canonicalUri}?${wireQuery}&X-Amz-Signature=${signature}`;
    return fetch(finalUrl, { method: "DELETE" });
  }

  async getSignedDownloadUrl(key, expiresIn = 3600, filename) {
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const encodedKey = this.encodeKey(key);
    const canonicalUri = `/${this.bucket}/${encodedKey}`;
    const host = new URL(this.endpoint).host;
    const credential = `${this.accessKey}/${dateStamp}/${this.region}/s3/aws4_request`;

    const rawParams = {
      "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
      "X-Amz-Credential": credential,
      "X-Amz-Date": amzDate,
      "X-Amz-Expires": expiresIn.toString(),
      "X-Amz-SignedHeaders": "host",
    };
    if (filename) {
      rawParams["response-content-disposition"] =
      `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`;
    }

    const canonicalQueryString = Object.keys(rawParams).sort()
    .map(k => `${this.strictEncode(k)}=${this.strictEncode(rawParams[k])}`)
    .join("&");

    const canonicalRequest = [
      "GET", canonicalUri, canonicalQueryString,
      `host:${host}`, "", "host", "UNSIGNED-PAYLOAD"
    ].join("\n");

    const stringToSign = [
      "AWS4-HMAC-SHA256", amzDate,
      `${dateStamp}/${this.region}/s3/aws4_request`,
      await this.sha256(canonicalRequest),
    ].join("\n");

    const signingKey = await this.getSignatureKey(dateStamp);
    const sigBuf = await this.hmac(signingKey, new TextEncoder().encode(stringToSign));
    const signature = this.bytesToHex(sigBuf);

    const wireQuery = Object.keys(rawParams).sort()
    .map(k => `${this.strictEncode(k)}=${this.strictEncode(rawParams[k])}`)
    .join("&");

    return `${this.endpoint}${canonicalUri}?${wireQuery}&X-Amz-Signature=${signature}`;
  }
}

function basicChallenge() {
  return new Response("Unauthorized", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="admin"' },
  });
}

async function authOk(req, env) {
  const auth = req.headers.get("Authorization") || "";
  const [scheme, b64] = auth.split(" ");
  if (scheme !== "Basic" || !b64) return false;
  let decoded;
  try { decoded = atob(b64); } catch { return false; }
  const i = decoded.indexOf(":");
  if (i < 0) return false;
  return timingSafeEqual(decoded.slice(0, i), env.ADMIN_USER || "") &&
  timingSafeEqual(decoded.slice(i + 1), env.ADMIN_PASS || "");
}

const uiCss = `:root{
  color-scheme:light;
  --bg:#f4faf9;
  --ink:#161d1e;
  --muted:#445355;
  --line:#c4d2d1;
  --glass:#ecf3f2;
  --glass-2:#dfe8e7;
  --accent:#006a61;
  --accent-soft:#cde8e4;
  --on-accent:#ffffff;
  --on-soft:#00201d;
  --teal:#006a61;
  --teal-soft:#9cf2e6;
  --danger:#ba1a1a;
  --danger-soft:#ffdad6;
  --warn:#7c5800;
  --ok:#006a61;
  --radius:28px;
  --spring:cubic-bezier(.2,.9,.25,1);
  --std:cubic-bezier(.2,0,0,1);
  --input-bg:#ffffff;
  --input-border:#708082;
  --input-focus-bg:#ffffff;
  --btn-bg:#dfe8e7;
  --btn-border:transparent;
  --btn-hover:#cde8e4;
  --chip-bg:#cde8e4;
  --chip-border:transparent;
  --warn-bg:#ffdea6;
  --warn-border:transparent;
  --warn-ink:#271900;
  --danger-border:transparent;
  --pre-bg:#e6eeed;
  --dash-border:#c4d2d1;
  --code-bg:#cde8e4;
  --code-ink:#00201d;
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;background:var(--bg)}
body{
  margin:0;
  position:relative;
  min-height:100vh;
  font-family:"HarmonyOS Sans SC","PingFang SC","Noto Sans SC",system-ui,-apple-system,sans-serif;
  color:var(--ink);
  background:var(--bg);
  -webkit-font-smoothing:antialiased;
  line-height:1.65;
}
.aurora{display:none}
.egg .aurora{display:block;position:absolute;inset:0;min-height:100vh;overflow:hidden;pointer-events:none;z-index:0}
.egg .aurora span{position:absolute;display:block;border-radius:50%;filter:blur(90px);opacity:.5}
.egg .aurora span:first-child{width:520px;height:520px;top:-160px;left:-120px}
.egg .aurora span:last-child{width:480px;height:480px;bottom:-180px;right:-120px}
.shell{position:relative;z-index:1;max-width:600px;margin:0 auto;padding:48px 20px 44px}
.shell-wide{max-width:960px}
.hero{margin:0 0 26px}
.brand{display:inline-flex;align-items:center;gap:10px;padding:6px 14px 6px 10px;border-radius:9999px;background:var(--glass);font-size:12px;letter-spacing:.1em;text-transform:uppercase;color:var(--muted);font-weight:700;margin-bottom:16px}
.brand .dot{width:8px;height:8px;border-radius:50%;background:var(--accent)}
h1,h2,h3{margin:0;font-weight:800;letter-spacing:-.02em;line-height:1.25}
h1{font-size:32px}
h2{font-size:19px;font-weight:750}
h3{font-size:16px;font-weight:700}
.lede{margin:8px 0 0;color:var(--muted);font-size:14.5px}
.section-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:14px}
.pill{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:650;padding:4px 12px;border-radius:9999px;background:var(--teal-soft);color:var(--on-soft)}
.glass{
  background:var(--glass);
  border:0;
  border-radius:var(--radius);
}
.card{padding:26px;margin:0 0 18px}
.notice{padding:16px 20px;margin:0 0 18px;font-size:14.5px;border-radius:20px}
.notice-warn{background:var(--warn-bg);color:var(--warn-ink)}
.foot{text-align:center;color:var(--muted);font-size:12.5px;margin-top:20px}
a{color:var(--accent);text-decoration:none;font-weight:600}
a:hover{text-decoration:underline;text-underline-offset:3px}
p{margin:10px 0}
label{cursor:pointer}
input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]),select,textarea{
  font-family:inherit;font-size:14px;color:var(--ink);
  background:var(--input-bg);
  border:1px solid var(--input-border);
  border-radius:14px;
  padding:10px 14px;
  outline:none;
  transition:border-color .16s var(--std),box-shadow .16s var(--std);
}
input:not([type="hidden"]):focus,select:focus,textarea:focus{
  border-color:var(--accent);
  box-shadow:0 0 0 3px var(--accent-soft);
  background:var(--input-focus-bg);
}
input[type="checkbox"],input[type="radio"]{accent-color:var(--accent);width:17px;height:17px;vertical-align:-3px}
input[type="file"]{padding:8px}
input[type="file"]::file-selector-button{font-family:inherit;font-size:12.5px;font-weight:650;padding:7px 14px;margin-right:10px;border-radius:9999px;border:0;background:var(--accent-soft);color:var(--on-soft);cursor:pointer}
textarea{width:100%;resize:vertical;line-height:1.6}
:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.btn{
  display:inline-flex;align-items:center;justify-content:center;gap:6px;
  font-family:inherit;font-size:13.5px;font-weight:650;line-height:1.4;
  padding:10px 18px;border-radius:9999px;
  border:0;
  background:var(--btn-bg);
  color:var(--ink);
  cursor:pointer;
  transition:transform .18s var(--spring),border-radius .18s var(--spring),filter .16s var(--std),background .16s var(--std);
  -webkit-appearance:none;appearance:none;
}
.btn:hover{transform:translateY(-1px);filter:brightness(1.04);text-decoration:none}
.btn:active{transform:translateY(0);border-radius:16px}
.btn-primary{background:var(--accent);color:var(--on-accent)}
.btn-ok{background:var(--ok);color:var(--on-accent)}
.btn-danger{background:var(--danger);color:#fff}
.btn-ghost{background:var(--btn-bg);color:var(--ink)}
.btn-ghost:hover{background:var(--btn-hover);color:var(--on-soft);filter:none}
.btn-danger-ghost{background:var(--danger-soft);color:var(--danger)}
.btn-block{display:flex;width:100%;margin-top:8px;padding:13px 20px;font-size:15px}
.btn-xs{padding:6px 13px;font-size:12px}
.btn-icon{padding:3px 9px;font-size:12px}
.sid-input{display:block;width:100%;margin:0 0 10px}
#box form p{margin:0 0 14px}
#box input:not([type="hidden"]),#box select{width:100%}
#box select{appearance:none;background-image:linear-gradient(45deg,transparent 50%,var(--muted) 50%),linear-gradient(135deg,var(--muted) 50%,transparent 50%);background-position:calc(100% - 18px) 52%,calc(100% - 13px) 52%;background-size:5px 5px,5px 5px;background-repeat:no-repeat;padding-right:34px}
.progress{margin-top:14px;font-size:13px;color:var(--accent);min-height:20px;font-weight:650}
.msg{font-weight:650;min-height:22px;margin-top:10px}
.msg.err{color:var(--danger)}
#status details{border-top:1px solid var(--dash-border);padding:12px 0}
#status details:first-child{border-top:0}
#status summary{cursor:pointer;font-weight:650;font-size:14px;color:var(--ink);list-style:none}
#status summary::-webkit-details-marker{display:none}
#status summary::before{content:"›";display:inline-block;margin-right:8px;color:var(--accent);transition:transform .18s var(--spring)}
#status details[open] summary::before{transform:rotate(90deg)}
#status ul{margin:8px 0 0;padding-left:18px;color:var(--muted);font-size:13px}
#status p{color:var(--muted);font-size:14px;margin:6px 0}
.admin h1{font-size:28px;margin-bottom:6px}
.admin h2{font-size:22px;margin-bottom:10px}
.admin h3{font-size:16px;margin:0 0 12px;display:flex;align-items:center;flex-wrap:wrap;gap:6px}
.admin p{line-height:1.75}
.admin a{text-decoration:none}
.admin a:hover{text-decoration:underline;text-underline-offset:3px}
.admin .toplink{display:inline-flex;align-items:center;padding:7px 14px;margin:0 6px 6px 0;border-radius:9999px;background:var(--glass-2);font-size:13px;font-weight:650;color:var(--ink)}
.admin .toplink:hover{background:var(--btn-hover);color:var(--on-soft);text-decoration:none}
.admin .meta{color:var(--muted);font-size:13px}
.admin .stat{display:flex;flex-wrap:wrap;gap:12px;margin:16px 0}
.admin .stat > p{margin:0;padding:14px 18px;flex:1 1 200px;background:var(--glass);border-radius:20px;font-size:14px;font-weight:650}
.admin b[style*="color:#c00"]{color:var(--danger) !important}
.admin p[style*="color:#c00"]{color:var(--danger) !important;font-size:12.5px;background:var(--danger-soft);padding:11px 14px;border-radius:16px;line-height:1.8}
.admin span[style*="color:#888"]{color:var(--muted) !important}
.admin span[style*="color:green"]{color:var(--ok) !important;font-size:12px !important;font-weight:700}
.admin span[style*="color:#999"]{color:var(--muted) !important}
.admin a[style*="margin-right"]{margin-right:0 !important}
.admin input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]),.admin select,.admin textarea{
  background:var(--input-bg) !important;
  border:1px solid var(--input-border) !important;
  border-radius:14px !important;
  padding:10px 14px !important;
  color:var(--ink) !important;
  box-shadow:none !important;
  font-family:inherit !important;
  font-size:14px !important;
}
.admin textarea{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace !important;line-height:1.6 !important}
.admin fieldset{
  background:var(--glass) !important;
  border:0 !important;
  border-radius:var(--radius) !important;
  padding:22px !important;
  margin:16px 0 !important;
}
.admin legend{padding:4px 12px;border-radius:9999px;background:var(--glass-2);font-weight:700;font-size:13.5px}
.admin fieldset p{margin:10px 0}
.admin fieldset label{margin-right:14px !important}
.admin #zbar{
  background:var(--glass) !important;
  border:0 !important;
  border-radius:var(--radius) !important;
  padding:22px !important;
  margin:16px 0 !important;
}
.admin #zbar > b{display:block;margin-bottom:12px;font-size:15px}
.admin #zcnt{margin-left:10px;color:var(--muted);font-size:13px;font-weight:600}
.admin #zmsg{margin-top:10px;color:var(--danger);font-size:13px;min-height:18px}
.admin div[style*="border:1px solid #ddd"]{
  background:var(--glass) !important;
  border:0 !important;
  border-radius:var(--radius) !important;
  padding:22px !important;
  margin:16px 0 !important;
}
.admin div[style*="border:1px solid #ff9900"]{
  background:var(--warn-bg) !important;
  border:0 !important;
  border-radius:var(--radius) !important;
  padding:22px !important;
  margin:16px 0 !important;
  color:var(--warn-ink) !important;
}
.admin div[style*="border:1px dashed #ccc"]{
  background:var(--glass) !important;
  border:1px dashed var(--dash-border) !important;
  border-radius:var(--radius) !important;
  padding:22px !important;
  margin:16px 0 !important;
  color:var(--muted) !important;
}
.admin div[style*="background:#f5f5f5"]{
  background:var(--accent-soft) !important;
  color:var(--on-soft) !important;
  border-radius:16px !important;
  padding:12px 16px !important;
  margin-bottom:12px !important;
  font-size:13px;
}
.admin span[style*="background:#e0e8ff"]{
  display:inline-flex;align-items:center;gap:4px;
  background:var(--chip-bg) !important;
  color:var(--on-soft) !important;
  border:0;
  border-radius:9999px !important;
  padding:4px 12px !important;
  margin:2px 4px !important;
  font-size:12px;font-weight:650;
}
.admin ul{list-style:none;margin:6px 0 0 !important;padding-left:0 !important}
.admin li{padding:10px 2px;border-bottom:1px solid var(--dash-border);font-size:13.5px;display:flex;align-items:center;flex-wrap:wrap;gap:6px}
.admin li:last-child{border-bottom:0}
.admin li a{font-weight:650}
.admin pre#out{
  margin-top:14px !important;padding:16px !important;
  background:var(--pre-bg) !important;
  border:0;border-radius:16px;
  font-size:13px;white-space:pre-wrap;word-break:break-word;
}
.admin hr{border:0;border-top:1px solid var(--dash-border);margin:22px 0}
.egg{
  --ink:#f1f5ff;--muted:#a9b9dc;
  --glass:rgba(255,255,255,.08);--glass-2:rgba(255,255,255,.14);
  --line:rgba(255,255,255,.18);
  --accent:#9db2ff;--accent-soft:rgba(157,178,255,.20);
  --teal:#63e0c8;--teal-soft:rgba(99,224,200,.18);
  background:linear-gradient(135deg,#151b38 0%,#2b2354 46%,#0c4b58 100%);
  color:var(--ink);
}
.egg .aurora span:first-child{background:radial-gradient(circle,#6b62d6,#3b3d86 60%,transparent 72%)}
.egg .aurora span:last-child{background:radial-gradient(circle,#2f9c9a,#1c5e70 60%,transparent 72%)}
.egg .brand{background:var(--glass);color:var(--muted)}
.egg .lede,.egg .note{color:var(--muted)}
.egg .card{background:var(--glass)}
.egg .card h2{font-size:16px;margin:0 0 14px}
.egg .opts{display:flex;flex-wrap:wrap;gap:8px}
.egg .btn.opt{background:rgba(255,255,255,.08);color:var(--ink);font-weight:550;padding:8px 16px;border-radius:9999px}
.egg .btn.opt:hover{background:rgba(255,255,255,.16)}
.egg .btn.opt.on{background:var(--teal);color:#082b2a;font-weight:750}
.egg textarea{background:rgba(255,255,255,.08) !important;border-color:rgba(255,255,255,.20) !important;color:var(--ink) !important;min-height:96px}
.egg textarea::placeholder{color:rgba(169,185,220,.65)}
.egg textarea:focus{border-color:rgba(99,224,200,.6) !important;box-shadow:0 0 0 3px var(--teal-soft) !important;background:rgba(255,255,255,.12) !important}
.egg #verdict{display:none;margin:16px 0;padding:18px;white-space:pre-line;line-height:1.85;font-size:14px;background:var(--glass);border-left:4px solid var(--teal);border-radius:18px}
.egg .back{display:inline-flex;align-items:center;margin-top:14px;font-size:13px;color:var(--muted);font-weight:600}
.egg .note{font-size:12.5px;line-height:1.85;margin-top:20px}
.egg code{background:rgba(255,255,255,.12);padding:2px 8px;border-radius:8px;font-size:12px;color:#cfe0ff}
@media (max-width:640px){
  .shell{padding:28px 14px 28px}
  h1{font-size:25px}
  .card{padding:20px;border-radius:24px}
  .admin .stat > p{flex:1 1 100%}
  .btn{font-size:13px;padding:9px 15px}
}
@media (prefers-reduced-motion:reduce){
  *{transition:none !important;animation:none !important;scroll-behavior:auto !important}
}
:root[data-theme="dark"]{
  color-scheme:dark;
  --bg:#0e1415;
  --ink:#dee4e4;
  --muted:#9eb0b3;
  --line:#374547;
  --glass:#161d1e;
  --glass-2:#252d2f;
  --accent:#72dbd0;
  --accent-soft:#2c4340;
  --on-accent:#003732;
  --on-soft:#b0f2ea;
  --teal:#72dbd0;
  --teal-soft:#144f49;
  --danger:#ffb4ab;
  --danger-soft:#93000a;
  --warn:#f5c563;
  --ok:#72dbd0;
  --input-bg:#1b2324;
  --input-border:#6c7d80;
  --input-focus-bg:#1b2324;
  --btn-bg:#252d2f;
  --btn-border:transparent;
  --btn-hover:#2c4340;
  --chip-bg:#2c4340;
  --chip-border:transparent;
  --warn-bg:#553e00;
  --warn-border:transparent;
  --warn-ink:#ffdea6;
  --danger-border:transparent;
  --pre-bg:#1b2324;
  --dash-border:#374547;
  --code-bg:#2c4340;
  --code-ink:#b0f2ea;
}
:root[data-theme="dark"] .btn-primary,
:root[data-theme="dark"] .btn-ok{color:var(--on-accent)}
:root[data-theme="dark"] .btn-danger{color:#690005}
:root[data-theme="dark"] input:not([type="hidden"]),
:root[data-theme="dark"] select,
:root[data-theme="dark"] textarea{color-scheme:dark}
:root[data-theme="dark"] input[type="datetime-local"]::-webkit-calendar-picker-indicator{filter:invert(.85)}
.theme-toggle{
  position:fixed;top:16px;right:16px;z-index:60;
  width:42px;height:42px;display:flex;align-items:center;justify-content:center;
  font-size:16px;font-weight:700;line-height:1;cursor:pointer;
  border-radius:9999px;border:0;
  background:var(--glass-2);color:var(--ink);
  transition:transform .18s var(--spring),background .16s var(--std);
}
.theme-toggle:hover{transform:translateY(-1px);background:var(--btn-hover)}
.egg .theme-toggle{display:none}
.hint{
  margin:0 0 12px;padding:10px 14px;border-radius:16px;
  background:var(--warn-bg);color:var(--warn-ink);
  font-size:12.5px;line-height:1.7;
}
code,.hint code,.admin code{
  background:var(--code-bg);color:var(--code-ink);
  padding:2px 8px;border-radius:8px;font-size:12px;
}
.egg code{background:rgba(255,255,255,.12);color:#cfe0ff}
`;

const uiThemeScript = '<script>' + "(function(){\nvar d=document.documentElement,k='ui-theme';\nvar m=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)');\nvar saved=null;try{saved=localStorage.getItem(k)}catch(e){}\nvar cur=saved||(m&&m.matches?'dark':'light');\nd.setAttribute('data-theme',cur);\nfunction sync(){var b=document.getElementById('themeToggle');if(!b)return;var dark=d.getAttribute('data-theme')==='dark';b.textContent=dark?'☀':'☾';b.title=dark?'切换浅色':'切换深色';}\nfunction set(v){d.setAttribute('data-theme',v);sync();}\nif(m&&m.addEventListener){m.addEventListener('change',function(e){var s=null;try{s=localStorage.getItem(k)}catch(x){}if(!s)set(e.matches?'dark':'light');});}\ndocument.addEventListener('DOMContentLoaded',function(){\n  var b=document.createElement('button');b.type='button';b.id='themeToggle';b.className='theme-toggle';b.setAttribute('aria-label','切换深浅色');\n  document.body.appendChild(b);sync();\n  b.addEventListener('click',function(){var v=d.getAttribute('data-theme')==='dark'?'light':'dark';try{localStorage.setItem(k,v)}catch(e){}set(v);});\n});\n})();" + '</script>';

const uiI18nScript = `<script>(function(){
var valid=['zh-CN','zh-TW','en'],key='lsocean-language',dict=${JSON.stringify({
'作业提交系统':['作業提交系統','Homework Submission System'],'作业提交':['作業提交','Homework Submission'],'提交情况':['提交情況','Submission status'],'实时':['即時','Live'],'绑定身份后，可个人提交或使用所属组提交。':['綁定身分後，可個人提交或使用所屬組提交。','Link your identity to submit individually or with your team.'],'正在检查登录状态…':['正在檢查登入狀態…','Checking sign-in status…'],'提交已截止':['提交已截止','Submissions are closed'],'如有老师给的临时凭证，在下方验证后可补交一次。':['如有老師提供的臨時憑證，可在下方驗證後補交一次。','If your teacher gave you a temporary pass, verify it below to submit once.'],'提交前，请先使用账号通行证登录。':['提交前，請先使用帳號通行證登入。','Sign in with your account pass before submitting.'],'提交作业前，请先使用账号通行证登录。':['提交作業前，請先使用帳號通行證登入。','Sign in with your account pass before submitting.'],'登录 / 注册并授权':['登入 / 註冊並授權','Sign in / Register'],'绑定提交身份':['綁定提交身分','Link submission identity'],'绑定信息保存在作业系统中，不会写入账号通行证。':['綁定資訊保存在作業系統中，不會寫入帳號通行證。','Linked identity is stored in this homework system, not your account pass.'],'班级：':['班級：','Class:'],'姓名：':['姓名：','Name:'],'学号：':['學號：','Student ID:'],'保存绑定':['儲存綁定','Save identity'],'退出登录':['登出','Sign out'],'我的组':['我的組','My team'],'收到邀请：':['收到邀請：','Invitation:'],'组员':['組員','member'],'加入':['加入','Join'],'忽略':['忽略','Decline'],'该组已提交，成员名单已锁定。':['該組已提交，成員名單已鎖定。','This team has submitted; its member list is locked.'],'邀请同学':['邀請同學','Invite classmates'],'退出组':['退出組','Leave team'],'你已提交作业，不能再创建或加入组。':['你已提交作業，無法再建立或加入小組。','You have submitted and can no longer create or join a team.'],'创建组后可从本班尚未入组的绑定名单中邀请同学。':['建立小組後，可從本班尚未加入小組的已綁定名單邀請同學。','After creating a team, invite linked classmates who are not in a team yet.'],'组人数需为':['小組人數須為','Team size must be'],'组名':['組名','Team name'],'创建组':['建立小組','Create team'],'邀请本班同学':['邀請本班同學','Invite classmates'],'目前没有未加入组的已绑定同学。':['目前沒有未加入小組的已綁定同學。','No linked classmates are available to invite.'],'发送邀请':['傳送邀請','Send invites'],'取消':['取消','Cancel'],'临时提交凭证':['臨時提交憑證','Temporary submission pass'],'提交已截止。如果老师给了临时凭证，输入并验证后即可补交一次；凭证在提交成功后自动作废。':['提交已截止。如老師提供臨時憑證，輸入並驗證後即可補交一次；憑證於提交成功後自動失效。','Submissions are closed. Enter a temporary pass from your teacher and verify it to submit once; it expires after a successful submission.'],'粘贴临时凭证':['貼上臨時憑證','Paste temporary pass'],'验证凭证':['驗證憑證','Verify pass'],'请输入凭证':['請輸入憑證','Enter the pass'],'验证中…':['驗證中…','Verifying…'],'网络错误，请重试':['網路錯誤，請重試','Network error. Please try again.'],'当前已关闭提交':['目前已關閉提交','Submissions are currently closed'],'临时凭证已验证，本次提交成功后自动作废。':['臨時憑證已驗證，本次提交成功後自動失效。','Temporary pass verified. It expires after this submission.'],'提交方式：':['提交方式：','Submission mode:'],'个人提交（仅提交本人）':['個人提交（僅提交本人）','Individual (only me)'],'小组提交':['小組提交','Team submission'],'请先创建或加入一个组':['請先建立或加入小組','Create or join a team first'],'有成员已提交':['有成員已提交','a member has submitted'],'当前组未达到最少人数，暂不能小组提交。':['目前小組未達最低人數，暫時無法以小組方式提交。','The team has not reached the minimum size and cannot submit yet.'],'提交类型：':['提交類型：','Submission type:'],'视频':['影片','Video'],'音频':['音訊','Audio'],'图片':['圖片','Image'],'其他文档':['其他文件','Other documents'],'文件：':['檔案：','File:'],'提交':['提交','Submit'],'请选择文件':['請選擇檔案','Choose a file'],'提交成功！':['提交成功！','Submission successful!'],'上传失败: ':['上傳失敗：','Upload failed: '],'加载配置失败，请刷新重试':['載入設定失敗，請重新整理再試','Could not load settings. Refresh and try again.'],'表单未加载':['表單尚未載入','Form is not loaded'],'文件选择器未找到':['找不到檔案選擇器','File picker not found'],'组人数未达到最少人数':['小組人數未達最低人數','Team is below the minimum size'],'组人数超过上限':['小組人數超過上限','Team exceeds the maximum size'],'文件不能超过 1GB':['檔案不能超過 1GB','File must be no larger than 1 GB'],'正在转换为 PNG 格式...':['正在轉換為 PNG 格式…','Converting to PNG…'],'PNG 转换失败: ':['PNG 轉換失敗：','PNG conversion failed: '],'图片加载失败':['圖片載入失敗','Could not load image'],'文件读取失败':['檔案讀取失敗','Could not read file'],'① 获取上传凭证...':['① 正在取得上傳憑證…','① Getting upload authorization…'],'② 上传中 ':['② 上傳中 ','② Uploading '],'② WebDAV 上传中... 0%':['② WebDAV 上傳中… 0%','② Uploading to WebDAV… 0%'],'② WebDAV 上传中... ':['② WebDAV 上傳中… ','② Uploading to WebDAV… '],'③ 记录提交信息...':['③ 正在記錄提交資訊…','③ Recording submission…'],'代理上传返回 ':['代理上傳回應 ','Proxy upload returned '],'提交记录失败: ':['提交記錄失敗：','Failed to record submission: '],'代理上传失败: HTTP ':['代理上傳失敗：HTTP ','Proxy upload failed: HTTP '],'提交成功，临时凭证已作废。如需再次补交，请联系老师获取新凭证。':['提交成功，臨時憑證已失效。如需再次補交，請聯絡老師取得新憑證。','Submitted. The temporary pass has expired. Contact your teacher for another pass if needed.'],'已交 ':['已交 ','Submitted '],' / ':' / ','，未交 ':['，未交 ','; missing '],'提交记录：':['提交記錄：','Submissions:'],'尚未提交：':['尚未提交：','Not submitted:'],'暂无班级或绑定身份。':['暫無班級或綁定身分。','No classes or linked identities yet.'],'提交类型不合法':['提交類型無效','Invalid submission type'],'管理后台':'管理後台','授权已失效':['授權已失效','Authorization expired'],'登录失败':['登入失敗','Sign-in failed'],'请返回首页重新发起授权登录。':['請返回首頁重新發起授權登入。','Return home and start sign-in again.'],'返回首页':['返回首頁','Return home'],'OAuth 未配置':['OAuth 未設定','OAuth is not configured'],'管理员尚未配置 OAuth 通行证':['管理員尚未設定 OAuth 通行證','The administrator has not configured the OAuth account pass.'],'授权已失效':['授權已失效','Authorization expired'],'OAuth 授权已失效，请重新登录':['OAuth 授權已失效，請重新登入','OAuth authorization expired. Please sign in again.'],'邀请人数超过组人数上限（含待处理邀请）':['邀請人數超過小組上限（包含待處理邀請）','Invite count exceeds the team limit, including pending invites.'],'小组已提交，不能再调整成员':['小組已提交，無法再調整成員','Team submitted; members can no longer be changed.'],'小组已提交，不能再加入成员':['小組已提交，無法再加入成員','Team submitted; members can no longer join.'],'小组已提交，不能再退出成员':['小組已提交，無法再退出成員','Team submitted; members can no longer leave.'],'你已经加入一个组':['你已加入一個小組','You have already joined a team.'],'被邀请人未绑定本班身份、已加入组或已提交':['受邀者未綁定本班身分、已加入小組或已提交','Invitee is not linked to this class, already in a team, or has submitted.'],'邀请已失效':['邀請已失效','Invitation expired.'],'组不存在或班级不匹配':['小組不存在或班級不符','Team not found or class does not match.'],'你尚未加入组':['你尚未加入小組','You have not joined a team.'],'操作失败':['操作失敗','Operation failed'],'创建组失败':['建立小組失敗','Could not create the team.'],'发送邀请失败':['傳送邀請失敗','Could not send invites.'],'组人数未达到最少人数':['小組人數未達最低人數','Team is below the minimum size.'],'组人数超过上限':['小組人數超過上限','Team exceeds the maximum size.'],'文件不能超过 1GB':['檔案不能超過 1GB','File must be no larger than 1 GB.'],'PNG 转换失败: ':['PNG 轉換失敗：','PNG conversion failed: '],'① 正在转换为 PNG 格式...':['① 正在轉換為 PNG 格式…','① Converting to PNG…'],'① 获取上传凭证...':['① 正在取得上傳憑證…','① Getting upload authorization…'],'③ 记录提交信息...':['③ 正在記錄提交資訊…','③ Recording submission…'],'提交记录失败: ':['提交記錄失敗：','Failed to record submission: '],'代理上传返回 ':['代理上傳回應 ','Proxy upload returned '],'代理上传失败: HTTP ':['代理上傳失敗：HTTP ','Proxy upload failed: HTTP '],'存储未配置':['儲存未設定','Storage is not configured.'],'上传凭证无效或已过期':['上傳授權無效或已過期','Upload authorization is invalid or expired.'],'暂时提交凭证无效或已被使用':['臨時提交憑證無效或已使用','Temporary submission pass is invalid or already used.'],'提交班级必须与已绑定班级一致':['提交班級必須與已綁定班級一致','Submission class must match your linked class.'],'管理员仅允许小组提交':['管理員僅允許小組提交','Administrator allows team submissions only.'],'管理员仅允许个人提交':['管理員僅允許個人提交','Administrator allows individual submissions only.'],'组不存在或身份不匹配':['小組不存在或身分不符','Team not found or identity does not match.'],'提交方式无效':['提交方式無效','Invalid submission mode.'],'该身份或小组已经提交过':['此身分或小組已提交過','This identity or team has already submitted.'],'提交类型不合法':['提交類型無效','Invalid submission type.'],'作业后台':['作業後台','Homework admin'],'管理后台':['管理後台','Administration'],'名单管理':['名單管理','Roster'],'提交设置':['提交設定','Submission settings'],'存储设置':['儲存設定','Storage settings'],'服务器内部错误':['伺服器內部錯誤','Internal server error'],' Method Not Allowed':[' Method Not Allowed','Method not allowed'],
'管理后台':['管理後台','Administration'],'名单管理':['名單管理','Roster management'],'提交设置':['提交設定','Submission settings'],'存储设置':['儲存設定','Storage settings'],'截止时间':['截止時間','Deadline'],'已截止':['已截止','Closed'],'剩 ':'剩餘 ','小时 ':'小時 ','⏰ 提交截止时间：':['⏰ 提交截止時間：','⏰ Submission deadline:'],'💾 更新截止时间':['💾 更新截止時間','💾 Update deadline'],'🗑 清除':['🗑 清除','🗑 Clear'],'⛔ 立即截止':['⛔ 立即截止','⛔ Close now'],'未设置截止时间':['未設定截止時間','No deadline set'],'（提交持续开放）':['（提交持續開放）','(submissions remain open)'],'➕ 设置截止时间':['➕ 設定截止時間','➕ Set deadline'],' 人。清除小组会解除全部组员关系及待处理邀请，不删除已经提交的作业记录。':[' 人。清除小組會解除所有組員關係及待處理邀請，不會刪除已提交的作業記錄。',' people. Clearing teams removes memberships and pending invites but keeps submitted work.'],'组人数限制：':['小組人數限制：','Team size limit:'],'截止后学生凭凭证可补交一次，提交成功即自动作废。凭证只是「绕过截止时间」，手动关闭提交时仍然拒绝。':['截止後學生可憑憑證補交一次，提交成功後自動失效。憑證只會略過截止時間，手動關閉提交時仍會被拒絕。','After the deadline, students can submit once with a pass. It expires after use and does not override manually closed submissions.'],'备注：':['備註：','Note:'],'使用组：':['使用小組：','Used by team:'],'📊 已上传：':['📊 已上傳：','📊 Uploaded:'],'各班提交情况：':['各班提交情況：','Status by class:'],'📦 批量下载：':['📦 批次下載：','📦 Bulk download:'],'已选 0 个文件':['已選 0 個檔案','0 files selected'],' 选中本组':[' 選取本組',' Select team'],'🗑 删除整组':['🗑 刪除整組','🗑 Delete team'],'成员：':['成員：','Members:'],'（无成员）':['（沒有成員）','(no members)'],'✅已下载':['✅已下載','✅ Downloaded'],'⬇️标记':['⬇️標記','⬇️ Mark'],'❌删':['❌刪除','❌ Delete'],'手动复制：':['手動複製：','Copy manually:'],' 个文件，请勿关闭页面...':[' 個檔案，請勿關閉頁面…',' files. Do not close this page…'],'下载已开始，完成后页面可继续使用。':['下載已開始，完成後可繼續使用頁面。','Download started. You may continue using this page.'],'测试中...':['測試中…','Testing…'],'提交方式配置无效':['提交方式設定無效','Invalid submission mode'],'组最少人数不能大于最多人数':['小組最少人數不能高於最多人數','Minimum team size cannot exceed maximum'],'至少选择一种提交类型':['至少選擇一種提交類型','Select at least one submission type'],'学号 → 姓名 名单':['學號 → 姓名名單','Student ID to name roster'],'粘贴 JSON 对象，键为学号、值为姓名。保存后，后台、提交页、下载文件名、ZIP 内路径中的学号都会显示为「学号_姓名」。':['貼上 JSON 物件，鍵為學號、值為姓名。儲存後，後台、提交頁、下載檔名及 ZIP 路徑中的學號都會顯示為「學號_姓名」。','Paste a JSON object with student IDs as keys and names as values. Saved names appear in admin pages, submission pages, download names, and ZIP paths.'],'💾 保存名单':['💾 儲存名單','💾 Save roster'],'清空名单？所有显示将回退为纯学号':['清空名單？所有顯示將恢復為純學號','Clear roster? Names will revert to student IDs.'],'当前已登记':['目前已登記','Registered'],'身份绑定与提交统计均按班级管理；小组成员通过组邀请加入，小组提交自动使用组员名单。':['身分綁定與提交統計依班級管理；小組成員透過邀請加入，小組提交會自動使用組員名單。','Identity links and submission stats are managed by class. Teams use invited members for submissions.'],'开放提交（关闭后服务端也会拒绝，不只隐藏表单）':['開放提交（關閉後伺服器也會拒絕，不只是隱藏表單）','Open submissions (the server also rejects submissions when disabled)'],'允许的提交方式：':['允許的提交方式：','Allowed submission modes:'],'仅个人提交':['僅限個人提交','Individual only'],'仅小组提交':['僅限小組提交','Team only'],'个人和小组都可以':['個人與小組皆可','Individual and team'],'最少':['最少','Minimum'],'最多':['最多','Maximum'],'班级名单（每行一个）：':['班級名單（每行一個）：','Class roster (one per line):'],'请先在通行证管理页登记精确回调地址：本作业站点地址 +':['請先在通行證管理頁登記精確回呼網址：本作業站網址 +','Register the exact callback URL in account pass admin: this site URL +'],'提交类型：':['提交類型：','Submission types:'],'返回':['返回','Back'],'当前后端：':['目前後端：','Current backend:'],'存储后端：':['儲存後端：','Storage backend:'],'用户名：':['使用者名稱：','Username:'],'密码：':['密碼：','Password:'],'留空=不修改':['留空＝不修改','Leave blank to keep unchanged'],'测试连接':['測試連線','Test connection'],'测试中...':['測試中…','Testing…'],'截止时间':['截止時間','Deadline'],'已截止':['已截止','Closed'],'剩 ':'剩餘 ','⏰ 提交截止时间：':['⏰ 提交截止時間：','⏰ Submission deadline:'],'💾 更新截止时间':['💾 更新截止時間','💾 Update deadline'],'🗑 清除':['🗑 清除','🗑 Clear'],'⛔ 立即截止':['⛔ 立即截止','⛔ Close now'],'未设置截止时间':['未設定截止時間','No deadline set'],'（提交持续开放）':['（提交持續開放）','(submissions remain open)'],'➕ 设置截止时间':['➕ 設定截止時間','➕ Set deadline'],'小组管理':['小組管理','Team management'],'组人数限制：':['小組人數限制：','Team size limit:'],'一键清除所有组':['一鍵清除所有組','Clear all teams'],'截止后学生凭凭证可补交一次，提交成功即自动作废。凭证只是「绕过截止时间」，手动关闭提交时仍然拒绝。':['截止後學生可憑憑證補交一次，提交成功後自動失效。憑證只會略過截止時間，手動關閉提交時仍會被拒絕。','After the deadline, students may submit once with a pass. It expires after use and does not override manually closed submissions.'],'备注（可选，如：张三补交）':['備註（選填，例如：補交）','Note (optional, e.g. late submission)'],'生成凭证':['產生憑證','Generate pass'],'暂无凭证，点上面按钮生成一个发给学生即可。':['目前沒有憑證，按上方按鈕產生一個並交給學生即可。','No passes yet. Generate one above and give it to the student.'],'已使用':['已使用','Used'],'可用':['可用','Available'],'复制':['複製','Copy'],'删除':['刪除','Delete'],'当前可用':['目前可用','Available'],'已上传：':['已上傳：','Uploaded:'],'未下载：':['未下載：','Not downloaded:'],'各班提交情况：':['各班提交情況：','Status by class:'],'批量下载：':['批次下載：','Bulk download:'],'全选':['全選','Select all'],'清空':['清空','Clear'],'仅选未下载':['僅選未下載','Select not downloaded'],'下载选中 (ZIP)':['下載所選項目 (ZIP)','Download selected (ZIP)'],'下载选中并标记已下载':['下載所選項目並標記為已下載','Download selected and mark downloaded'],'已选 0 个文件':['已選 0 個檔案','0 files selected'],'选中本组':['選取本組','Select team'],'删除整组':['刪除整組','Delete team'],'成员：':['成員：','Members:'],'（无成员）':['（沒有成員）','(no members)'],'已下载':['已下載','Downloaded'],'标记':['標記','Mark'],'手动复制：':['手動複製：','Copy manually:'],' 个文件，请勿关闭页面...':[' 個檔案，請勿關閉頁面…',' files. Do not close this page…'],'下载已开始，完成后页面可继续使用。':['下載已開始，完成後可繼續使用頁面。','Download started. You may continue using this page.'],'组最少人数不能大于最多人数':['小組最少人數不能高於最多人數','Minimum team size cannot exceed maximum'],'至少选择一种提交类型':['至少選擇一種提交類型','Select at least one submission type']
})};
function detected(){var a=navigator.languages&&navigator.languages.length?navigator.languages:[navigator.language||''];for(var i=0;i<a.length;i++){var x=String(a[i]).toLowerCase();if(x==='zh-tw'||x==='zh-hk'||x==='zh-mo'||x.indexOf('zh-hant')===0)return 'zh-TW';if(x.indexOf('en')===0)return 'en';if(x.indexOf('zh')===0)return 'zh-CN'}return 'zh-CN'}
function locale(){var v=null;try{v=localStorage.getItem(key)}catch(e){}if(v===null)return detected();return valid.indexOf(v)>=0?v:'zh-CN'}
window.hwLocale=locale;window.hwT=function(s){var x=dict[s];return locale()==='zh-CN'||!x?s:(x[locale()==='zh-TW'?0:1]||s)};
var apply;function translateNode(n){if(!n||n.nodeType!==3)return;var p=n.parentElement;if(!p||p.closest('script,style,textarea,input'))return;var original=n.__hwOriginal;if(original==null){original=n.nodeValue;n.__hwOriginal=original}var translated=window.hwT(original);if(translated===original){Object.keys(dict).sort(function(a,b){return b.length-a.length}).some(function(src){if(src.length<4||original.indexOf(src)<0)return false;translated=original.split(src).join(window.hwT(src));return translated!==original})}if(n.nodeValue!==translated)n.nodeValue=translated}
function visit(root){if(!root)return;if(root.nodeType===3){translateNode(root);return}if(root.nodeType!==1&&root.nodeType!==9)return;if(root.nodeType===1&&root.matches('script,style,textarea,input,select,option'))return;var children=Array.prototype.slice.call(root.childNodes||[]).filter(function(c){return c.nodeType===3&&c.nodeValue.trim()});if(children.length===1&&root.children.length===0){translateNode(children[0]);return}Array.prototype.forEach.call(root.childNodes||[],visit)}
apply=function(root){document.documentElement.lang=locale();var title=document.querySelector('title');if(title){if(title.__hwOriginal==null)title.__hwOriginal=title.textContent;title.textContent=window.hwT(title.__hwOriginal)}visit(root||document.body);var sel=document.getElementById('localeToggle');if(sel)sel.value=locale()};
var obs=new MutationObserver(function(ms){ms.forEach(function(m){if(m.type==='characterData'){if(m.target.__hwOriginal==null)m.target.__hwOriginal=m.oldValue||m.target.nodeValue;translateNode(m.target)}else m.addedNodes.forEach(function(n){visit(n)})})});
function boot(){var s=document.createElement('select');s.id='localeToggle';s.className='locale-toggle';s.setAttribute('aria-label','Language');[['zh-CN','简体中文'],['zh-TW','繁體中文'],['en','English']].forEach(function(x){var o=document.createElement('option');o.value=x[0];o.textContent=x[1];s.appendChild(o)});document.body.appendChild(s);s.value=locale();s.addEventListener('change',function(){try{localStorage.setItem(key,valid.indexOf(s.value)>=0?s.value:'zh-CN')}catch(e){}apply(document.body)});apply(document.body);obs.observe(document.body,{subtree:true,childList:true,characterData:true})}document.addEventListener('DOMContentLoaded',boot);
})();</script>`;

function uiHead(title) {
  return '<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" type="image/png" href="/icon.png">' +
  '<title>' + title + '</title><style>' + uiCss + '</style>' + uiThemeScript + uiI18nScript;
}

const indexHtml = `<!DOCTYPE html>
<html><head>${uiHead("作业提交")}</head>
<body class="app front">
<div class="aurora" aria-hidden="true"><span></span><span></span></div>
<main class="shell">
<header class="hero">
<div class="brand"><span class="dot"></span> 作业提交系统</div>
<h1>📤 作业提交</h1>
<p class="lede">绑定身份后，可个人提交或使用所属组提交。</p>
</header>
<div id="closedTip" class="glass notice notice-warn" style="display:none">⏰ <b>提交已截止</b>。如有老师给的临时凭证，在下方验证后可补交一次。</div>
<section class="glass card"><div id="box"><p>绑定身份后，可个人提交或使用所属组提交。</p><p>正在检查登录状态…</p></div></section>
<section class="glass card">
<div class="section-head"><h2>📋 提交情况</h2><span class="pill">实时</span></div>
<div id="status"></div>
</section>
<footer class="foot">简洁提交 · 安全存储 · 该系统全量开源：<a href="https://github.com/WhisperSea-LS/lsocean-web" target="_blank" rel="noopener noreferrer">github.com/WhisperSea-LS/lsocean-web</a></footer>
</main>
<script>
let CFG = null;
let STORAGE = null;
let deadlinePassed = false;
let GRANT_OK = "";
let USER_IDENTITY = null;
let TEAM_DATA = null;
const typeLabels = {video:"视频",audio:"音频",image:"图片",ppt:"PPT",doc:"其他文档"};
const acceptMap = {
  video:"video/*", audio:"audio/*", image:"image/*",
  ppt:".ppt,.pptx", doc:".pdf,.doc,.docx,.zip,.rar"
};
async function init() {
  try {
    const [cfgRes, storRes, dlRes] = await Promise.all([
      fetch('/api/config', {cache:'no-store'}),
                                                       fetch('/api/storage-public', {cache:'no-store'}),
                                                       fetch('/api/deadline', {cache:'no-store'})
    ]);
    CFG = await cfgRes.json();
    STORAGE = await storRes.json();
    const dl = await dlRes.json();
    deadlinePassed = dl.passed;
  } catch(e) {
    document.getElementById('box').innerHTML = '<p class="msg err">加载配置失败，请刷新重试</p>';
    return;
  }
  let identityRes;
  try { identityRes = await fetch('/api/identity', {cache:'no-store'}); } catch(e) {}
  if (!identityRes || identityRes.status === 401) {
    document.getElementById('box').innerHTML = '<p>提交作业前，请先使用账号通行证登录。</p><a class="btn btn-primary btn-block" href="/oauth/start">登录 / 注册并授权</a>';
    loadStatus(); return;
  }
  const identityData = await identityRes.json(); USER_IDENTITY = identityData.identity;
  if (!USER_IDENTITY) { renderIdentityGate(identityData.classes || []); loadStatus(); return; }
  await loadTeams();
  render();
  loadStatus();
}
function renderIdentityGate(classes) {
  const opts=classes.map(c=>'<option value="'+escapeAttr(c)+'">'+escapeAttr(c)+'</option>').join('');
  document.getElementById('box').innerHTML='<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:6px"><h3>绑定提交身份</h3><a class="btn btn-ghost btn-xs" href="/oauth/logout">退出登录</a></div><p class="lede">绑定信息保存在作业系统中，不会写入账号通行证。</p><form id="identityForm"><p>班级：<select name="class" required>'+opts+'</select></p><p>姓名：<input name="name" required maxlength="50"></p><p>学号：<input name="sid" required inputmode="numeric"></p><button class="btn btn-primary btn-block">保存绑定</button></form><p id="identityMsg" class="msg"></p>';
  document.getElementById('identityForm').addEventListener('submit',async e=>{e.preventDefault();const f=e.currentTarget;const r=await fetch('/api/identity',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({class:f.elements.namedItem('class').value,name:f.elements.namedItem('name').value,sid:f.elements.namedItem('sid').value})});const t=await r.text();if(!r.ok){document.getElementById('identityMsg').textContent=t;return;}USER_IDENTITY=JSON.parse(t).identity;await loadTeams();render();});
}
function escapeAttr(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');}
async function loadTeams(){const r=await fetch('/api/teams',{cache:'no-store'});if(r.ok)TEAM_DATA=await r.json();}
function renderTeamPanel(){
  const d=TEAM_DATA||{team:null,teamMembers:[],invites:[],candidates:[],groupMin:2,groupMax:4};
  let h='<section class="glass card"><div class="section-head"><h2>👥 我的组</h2>';
  if(d.team)h+='<span class="pill">'+escapeAttr(d.team.name)+'</span>';
  h+='</div>';
  for(const inv of (d.mySubmitted?[]:d.invites||[]))h+='<p>收到邀请：<b>'+escapeAttr(inv.teamName)+'</b>（'+escapeAttr(inv.class)+'，邀请人 '+escapeAttr(inv.inviter||'组员')+'） <button type="button" class="btn btn-ok btn-xs" onclick="teamAction(&quot;accept&quot;,&quot;'+escapeAttr(inv.teamId)+'&quot;)">加入</button> <button type="button" class="btn btn-ghost btn-xs" onclick="teamAction(&quot;decline&quot;,&quot;'+escapeAttr(inv.teamId)+'&quot;)">忽略</button></p>';
  if(d.team){h+='<p>班级：'+escapeAttr(d.team.class)+'；组员：'+(d.teamMembers||[]).map(x=>escapeAttr(x.name)+'（'+escapeAttr(x.sid)+'）').join('、')+'</p>';if(d.teamSubmitted)h+='<p class="meta">该组已提交，成员名单已锁定。</p>';else h+='<button type="button" class="btn btn-ghost btn-xs" onclick="openInviteDialog()">邀请同学</button> <button type="button" class="btn btn-danger-ghost btn-xs" onclick="teamAction(&quot;leave&quot;)">退出组</button>';
  }else if(d.mySubmitted){h+='<p class="meta">你已提交作业，不能再创建或加入组。</p>';}
  else{h+='<p class="meta">创建组后可从本班尚未入组的绑定名单中邀请同学。组人数需为 '+d.groupMin+'–'+d.groupMax+' 人。</p><form id="createTeamForm"><input name="name" required maxlength="50" placeholder="组名"><button type="submit" class="btn btn-primary btn-xs">创建组</button></form>';}
  h+='<dialog id="inviteDialog" style="max-width:440px;width:calc(100% - 32px);border:0;border-radius:16px;padding:20px;box-shadow:0 12px 40px #0004"><h3>邀请本班同学</h3><div id="candidateList" style="max-height:50vh;overflow:auto;margin:14px 0">';
  if(!(d.candidates||[]).length)h+='<p>目前没有未加入组的已绑定同学。</p>';
  for(const c of d.candidates||[])h+='<label style="display:block;padding:7px"><input type="checkbox" name="inviteSid" value="'+escapeAttr(c.sid)+'"> '+escapeAttr(c.name)+'</label>';
  h+='</div><button type="button" class="btn btn-primary btn-xs" onclick="sendTeamInvites()">发送邀请</button> <button type="button" class="btn btn-ghost btn-xs" onclick="document.getElementById(&quot;inviteDialog&quot;).close()">取消</button><p id="teamMsg" class="msg"></p></dialog></section>';
  return h;
}
async function teamAction(action,teamId){const r=await fetch('/api/teams',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,teamId})});const t=await r.json();if(!r.ok){alert(t.reason||'操作失败');return;}await loadTeams();render();}
function openInviteDialog(){const d=document.getElementById('inviteDialog');if(d)d.showModal();}
async function sendTeamInvites(){const sids=Array.from(document.querySelectorAll('input[name="inviteSid"]:checked')).map(x=>x.value);const r=await fetch('/api/teams',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'invite',teamId:TEAM_DATA.team.id,sids})});const t=await r.json();if(!r.ok){document.getElementById('teamMsg').textContent=t.reason||'发送邀请失败';return;}await loadTeams();render();}
function renderGrantGate(box) {
  box.innerHTML =
    '<h3>🔑 临时提交凭证</h3>' +
    '<p class="lede" style="font-size:13px;margin:0 0 14px">提交已截止。如果老师给了临时凭证，输入并验证后即可补交一次；凭证在提交成功后自动作废。</p>' +
    '<p><input id="grantInput" placeholder="粘贴临时凭证" autocomplete="off" spellcheck="false" style="width:100%"></p>' +
    '<button type="button" class="btn btn-primary btn-block" onclick="verifyGrant()">验证凭证</button>' +
    '<p id="grantMsg" class="msg"></p>';
}
async function verifyGrant() {
  var el = document.getElementById('grantInput');
  var msg = document.getElementById('grantMsg');
  var v = el ? el.value.trim() : '';
  if (!v) { msg.textContent = '请输入凭证'; return; }
  msg.textContent = '验证中…';
  try {
    var r = await fetch('/api/grant-verify', {
      method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ grant: v })
    });
    if (!r.ok) { msg.textContent = await r.text(); return; }
    GRANT_OK = v;
    render();
  } catch(e) { msg.textContent = '网络错误，请重试'; }
}
function render() {
  const box = document.getElementById('box');
  box.style.display = '';
  document.getElementById('closedTip').style.display = 'none';
  if (deadlinePassed && !GRANT_OK) {
    document.getElementById('closedTip').style.display = 'block';
    renderGrantGate(box);
    return;
  }
  if (!CFG.submissionOpen) {
    box.innerHTML = '<p class="msg err">当前已关闭提交</p>';
    return;
  }
  let h = '';
  if (GRANT_OK) {
    h += '<div class="glass notice" style="padding:10px 14px;margin:0 0 14px;font-size:13px;border-color:rgba(21,154,104,.35);color:#128a5d">🔑 临时凭证已验证，本次提交成功后自动作废。</div>';
  }
  h += renderTeamPanel();
  h += '<form id="f"><p style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap"><span>班级：<b>'+escapeAttr(USER_IDENTITY.class)+'</b>　身份：'+escapeAttr(USER_IDENTITY.name)+'（'+escapeAttr(USER_IDENTITY.sid)+'）</span><a class="btn btn-ghost btn-xs" href="/oauth/logout">退出登录</a></p>';
  h += '<p>提交方式：<select name="mode">';
  if(CFG.submissionMode!=="team")h+='<option value="personal">个人提交（仅提交本人）</option>';
  if(CFG.submissionMode!=="personal" && TEAM_DATA && TEAM_DATA.team){const locked=(TEAM_DATA.teamMembers||[]).some(m=>m.submitted);h+='<option value="team" '+(locked?'disabled':'')+'>小组提交（'+escapeAttr(TEAM_DATA.team.name)+(locked?'，有成员已提交':'')+'）</option>'; }
  if(CFG.submissionMode==="team" && !(TEAM_DATA&&TEAM_DATA.team))h+='<option value="" selected disabled>请先创建或加入一个组</option>';
  h+='</select></p>';
  if(TEAM_DATA && TEAM_DATA.team && TEAM_DATA.team.members.length<CFG.groupMin)h+='<p class="hint">当前组未达到最少 '+CFG.groupMin+' 人，暂不能小组提交。</p>';
  h += '<p>提交类型：<select name="submitType">';
  CFG.submitTypes.forEach(function(t) {
    h += '<option value="' + t + '">' + (typeLabels[t]||t) + '</option>';
  });
  h += '</select></p>';
  h += '<p>文件：<input type="file" id="fileInput" required></p>';
  h += '<button type="button" class="btn btn-primary btn-block" onclick="doUpload()">提交</button>';
  h += '</form>';
  h += '<div id="progress" class="progress"></div>';
  h += '<p id="msg" class="msg"></p>';
  box.innerHTML = h;
  const createForm=document.getElementById('createTeamForm'); if(createForm)createForm.addEventListener('submit',async e=>{e.preventDefault();const r=await fetch('/api/teams',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'create',name:createForm.elements.name.value})});const t=await r.json();if(!r.ok){alert(t.reason||'创建组失败');return;}await loadTeams();render();});
  var sel = document.querySelector('select[name="submitType"]');
  var fi = document.getElementById('fileInput');
  if (sel && fi) {
    fi.accept = acceptMap[sel.value] || "";
    sel.addEventListener('change', function() { fi.accept = acceptMap[sel.value] || ""; });
  }
}
function setMsg(s) { var el = document.getElementById('msg'); if (el) el.textContent = s; }
function setProgress(s) { var el = document.getElementById('progress'); if (el) el.innerHTML = s; }
function convertImageToPNG(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const reader = new FileReader();
    reader.onload = (e) => {
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0);
        canvas.toBlob((blob) => {
          if (blob) {
            const newName = file.name.replace(/\.[^.]+$/, '') + '.png';
            resolve(new File([blob], newName, { type: 'image/png' }));
          } else {
            reject(new Error('Canvas 转 PNG 失败'));
          }
        }, 'image/png', 0.92);
      };
      img.onerror = () => reject(new Error('图片加载失败'));
      img.src = e.target.result;
    };
    reader.onerror = () => reject(new Error('文件读取失败'));
    reader.readAsDataURL(file);
  });
}
async function loadStatus() {
  try {
    var res=await fetch('/api/status',{cache:'no-store'}),data=await res.json(),div=document.getElementById('status');
    var h='';
    (data.classes||[]).forEach(function(c){
      h+='<details open><summary>'+escapeAttr(c.name)+'：已交 '+c.submitted+' / '+c.bound+'，未交 '+c.missing+'</summary>';
      if(c.groups.length)h+='<p>提交记录：'+c.groups.map(function(g){return escapeAttr(g.name)+'（'+(g.memberLabels||[]).map(escapeAttr).join('、')+'）';}).join('；')+'</p>';
      if(c.missingLabels.length)h+='<p>尚未提交：'+c.missingLabels.map(escapeAttr).join('、')+'</p>';
      h+='</details>';
    });
    div.innerHTML=h||'<p>暂无班级或绑定身份。</p>';
  }catch(e){}
}
async function doUpload() {
  var form = document.getElementById('f');
  if (!form) return setMsg('表单未加载');
  var group = USER_IDENTITY.class;
  var mode = form.mode.value;
  var sids = mode === 'team' ? (TEAM_DATA.teamMembers || []).map(function(m){return m.sid;}) : [USER_IDENTITY.sid];
  var submitType = form.submitType ? form.submitType.value : 'unknown';
  var fileInput = document.getElementById('fileInput');
  if (!fileInput) return setMsg('文件选择器未找到');
  var file = fileInput.files[0];
  if (mode === 'team' && !TEAM_DATA.team) return setMsg('请先创建或加入一个组');
  if (mode === 'team' && sids.length < CFG.groupMin) return setMsg('组人数未达到最少人数');
  if (mode === 'team' && sids.length > CFG.groupMax) return setMsg('组人数超过上限');
  if (!file) return setMsg('请选择文件');
  if (file.size > 1024 * 1024 * 1024) return setMsg('文件不能超过 1GB');

  if (file.type.startsWith('image/')) {
    setProgress('① 正在转换为 PNG 格式...');
    try {
      file = await convertImageToPNG(file);
      file = new File([file], sids.join('-') + '.png', { type: 'image/png' });
    } catch (e) {
      return setMsg('PNG 转换失败: ' + e.message);
    }
  }

  setProgress('① 获取上传凭证...');
  var meta;
  try {
    var r1 = await fetch('/api/presign', {
      method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ class: group, mode: mode, teamId: mode === 'team' && TEAM_DATA.team ? TEAM_DATA.team.id : '', filename: file.name, type: file.type, submitType: submitType, grant: GRANT_OK })
    });
    if (r1.status === 400) {
      var err = null;
      try { err = await r1.json(); } catch (e2) {}
      if (err && err.egg) { location.href = '/egg?from=' + encodeURIComponent(err.from || group); return; }
    }
    if (!r1.ok) {
      var why = await r1.text();
      // 页面打开后管理员才点「立即截止」：就地切到临时凭证入口
      if (why.indexOf('提交已截止') >= 0) { deadlinePassed = true; render(); return; }
      return setMsg(why);
    }
    meta = await r1.json();
  } catch(e) { return setMsg('网络错误，请重试'); }
  try {
    if (STORAGE.backend === 'webdav' && STORAGE.webdav) {
      await uploadWebDAV(meta.token, file);
    } else {
      await uploadViaProxy(meta.key, meta.token, file);
    }
    if (GRANT_OK) {
      GRANT_OK = '';
      document.getElementById('box').innerHTML = '<p class="msg" style="color:#128a5d">✅ 提交成功，临时凭证已作废。如需再次补交，请联系老师获取新凭证。</p>';
      loadStatus();
    } else {
      setMsg('✅ 提交成功！');
      loadStatus();
    }
  } catch(e) { setMsg('上传失败: ' + e.message); }
}
async function recordUpload(token, file) {
  var r2 = await fetch('/api/upload', {
    method: 'POST', headers: {'Content-Type':'application/json'},
    body: JSON.stringify({ token: token, originalName: file.name, size: file.size })
  });
  if (!r2.ok) throw new Error('提交记录失败: ' + (await r2.text()));
}
function uploadViaProxy(key, token, file) {
  return new Promise(function(resolve, reject) {
    var fd = new FormData();
    fd.append('token', token);
    fd.append('file', file);
    var xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload-proxy');
    xhr.upload.onprogress = function(e) { if (e.lengthComputable) setProgress('② 上传中 ' + Math.round(e.loaded/e.total*100) + '%'); };
    xhr.onload = async function() {
      if (xhr.status === 200 || xhr.status === 204) {
        setProgress('③ 记录提交信息...');
        try { await recordUpload(token, file); resolve(); }
        catch(e) { reject(e); }
      } else { reject(new Error('代理上传返回 ' + xhr.status + ': ' + xhr.responseText)); }
    };
    xhr.onerror = function() { reject(new Error('网络错误')); };
    xhr.send(fd);
  });
}
async function uploadWebDAV(token, file) {
  var proxyUrl = '/api/webdav-upload?token=' + encodeURIComponent(token);
  setProgress('② WebDAV 上传中... 0%');
  await new Promise(function(resolve, reject) {
    var xhr = new XMLHttpRequest();
    xhr.open('PUT', proxyUrl);
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    xhr.upload.onprogress = function(e) { if (e.lengthComputable) setProgress('② WebDAV 上传中... ' + Math.round(e.loaded / file.size * 100) + '%'); };
    xhr.onload = async function() {
      if (xhr.status >= 200 && xhr.status < 300) {
        setProgress('③ 记录提交信息...');
        try { await recordUpload(token, file); resolve(); }
        catch(e) { reject(e); }
      } else { reject(new Error('代理上传失败: HTTP ' + xhr.status)); }
    };
    xhr.onerror = function() { reject(new Error('网络错误')); };
    xhr.send(file);
  });
  setProgress('');
}
init();
</script>
<footer class="foot">该系统全量开源：<a href="https://github.com/WhisperSea-LS/lsocean-web" target="_blank" rel="noopener noreferrer">github.com/WhisperSea-LS/lsocean-web</a></footer>
</main></body></html>`;

function eggHtml(raw) {
  const shown = escapeHtml(String(raw || "personal").slice(0, 50));
  const sidEgg = String(raw || "").trim() === "-1";
  const copy = {
    'zh-CN': {
      brand:'彩蛋', heading:'🕵️ 你填了「{raw}」？', sidQ1:'① 你知道 -1 在系统里代表什么吗？', personalQ1:'① 你知道 personal 是什么意思吗？', sidQ2:'② 为什么要在「学号」里填它？', personalQ2:'② 为什么要在「小组名」里填它？',
      sidNote:'小科普：<code>-1</code> 是预留的测试学号，只有后台「测试模式」开启时才会被接受；没开启时填它就会跳到这里。你填的原文只显示在这个页面上，不会发给服务器。',
      personalNote:'小科普：关掉小组制后，每个人单独交的作业会统一记在 <code>grp:personal</code> 下。如果小组模式也允许叫 personal，两种提交就会挤进同一个分组里，成员和文件会串在一起——所以它被拦下了。你填的原文只显示在这个页面上，不会发给服务器。',
      sidLede1:'这个学号被系统保留了，测试模式没开时不能提交。',personalLede1:'这个词被系统保留了，小组模式下不能当组名用。',sidLede2:'先回答三个问题，再回去换个学号 👇',personalLede2:'先回答三个问题，再回去换个名字 👇',sidBack:'← 回去老实填学号',personalBack:'← 回去老实填小组名',sidHint:'比如：手滑 / 好奇 / 觉得是个隐藏学号……',personalHint:'比如：手滑 / 好奇 / 觉得听起来像个组名……',
      sidTitle:'🕵️ -1 彩蛋',personalTitle:'🕵️ personal 彩蛋',sidA1:'知道，是测试学号',personalA1:'知道，就是「个人的」',guess:'大概猜得到',hint:'看提示说的',looked:'刚查的',unknown:'完全不知道',source:'翻过源码了 😏',slip:'纯手滑',sidA3:'我猜它是测试学号',personalA3:'我猜它是保留字',probe:'只是来试探彩蛋',q3:'③ 是猜到我的代码怎么写的了吗？',go:'提交口供（不会上传，纯本地娱乐）',
      verdictSid:['结论：好眼力，-1 确实写在代码里，而且只有后台打开测试模式才会放行。不过作业还是要按名单内的学号交 😄','结论：猜对了，-1 是预留的测试学号。真想交它，得让管理员打开测试模式 👇','结论：手滑无罪，回去换个名单内的学号就行 🙌','结论：不管怎么来的，-1 这个彩蛋你算是找到了 🎉'],
      verdictPersonal:['结论：好眼力，grp:personal 确实写在代码里。不过作业还是要按小组名交 😄','结论：猜对了，就是保留字。奖励你一个返回按钮 👇','结论：手滑无罪，回去改个组名就行 🙌','结论：不管怎么来的，这个彩蛋你算是找到了 🎉'],
      noWhy:'（没写，沉默也是一种回答）',noAnswer:'（没选）',record:'📝 口供记录',safe:'放心，以上全部只在你自己的浏览器里，没发到服务器。'
    },
    'zh-TW': {
      brand:'彩蛋', heading:'🕵️ 你填了「{raw}」？', sidQ1:'① 你知道 -1 在系統裡代表什麼嗎？', personalQ1:'① 你知道 personal 是什麼意思嗎？', sidQ2:'② 為什麼要在「學號」裡填它？', personalQ2:'② 為什麼要在「小組名稱」裡填它？',
      sidNote:'小知識：<code>-1</code> 是預留的測試學號，只有管理後台開啟「測試模式」時才會接受；未開啟時填它就會來到這裡。你填寫的原文只會顯示在此頁，不會傳送到伺服器。',
      personalNote:'小知識：關閉小組制後，每個人單獨提交的作業會統一記在 <code>grp:personal</code> 底下。如果小組模式也允許使用 personal，兩種提交就會擠進同一個群組，成員和檔案會混在一起——所以它被擋下了。你填寫的原文只會顯示在此頁，不會傳送到伺服器。',
      sidLede1:'這個學號已被系統保留，未開啟測試模式時不能提交。',personalLede1:'這個詞已被系統保留，小組模式下不能作為組名。',sidLede2:'先回答三個問題，再回去換個學號 👇',personalLede2:'先回答三個問題，再回去換個名字 👇',sidBack:'← 回去填個正常學號',personalBack:'← 回去填個正常組名',sidHint:'例如：手滑 / 好奇 / 覺得是個隱藏學號……',personalHint:'例如：手滑 / 好奇 / 覺得聽起來像個組名……',
      sidTitle:'🕵️ -1 彩蛋',personalTitle:'🕵️ personal 彩蛋',sidA1:'知道，是測試學號',personalA1:'知道，就是「個人的」',guess:'大概猜得到',hint:'看提示說的',looked:'剛查的',unknown:'完全不知道',source:'看過原始碼了 😏',slip:'純粹手滑',sidA3:'我猜它是測試學號',personalA3:'我猜它是保留字',probe:'只是來試探彩蛋',q3:'③ 猜到我的程式碼是怎麼寫的了嗎？',go:'提交口供（不會上傳，純本地娛樂）',
      verdictSid:['結論：好眼力，-1 確實寫在程式碼裡，而且只有管理後台開啟測試模式才會放行。不過作業還是要用名單內的學號提交 😄','結論：猜對了，-1 是預留的測試學號。真想用它提交，得請管理員開啟測試模式 👇','結論：手滑無罪，回去換個名單內的學號就好 🙌','結論：不管怎麼來的，你算是找到 -1 這個彩蛋了 🎉'],
      verdictPersonal:['結論：好眼力，grp:personal 確實寫在程式碼裡。不過作業還是要用組名提交 😄','結論：猜對了，就是保留字。送你一個返回按鈕 👇','結論：手滑無罪，回去改個組名就好 🙌','結論：不管怎麼來的，這個彩蛋算是被你找到了 🎉'],
      noWhy:'（沒寫，沉默也是一種回答）',noAnswer:'（未選擇）',record:'📝 口供紀錄',safe:'放心，以上內容只會留在你的瀏覽器，不會傳送到伺服器。'
    },
    en: {
      brand:'Easter egg', heading:'🕵️ You entered “{raw}”?', sidQ1:'① Do you know what -1 means in this system?', personalQ1:'① Do you know what “personal” means?', sidQ2:'② Why enter it as your student ID?', personalQ2:'② Why enter it as your team name?',
      sidNote:'A quick note: <code>-1</code> is a reserved test student ID. It is accepted only when “Test Mode” is enabled in admin; otherwise entering it brings you here. Your original text is shown only on this page and is never sent to the server.',
      personalNote:'A quick note: with teams disabled, individual submissions are stored under <code>grp:personal</code>. Allowing a team to also be named “personal” would mix both submission types, members, and files in one group, so that name is blocked. Your original text is shown only on this page and is never sent to the server.',
      sidLede1:'This student ID is reserved and cannot be submitted while Test Mode is off.',personalLede1:'This word is reserved and cannot be used as a team name in team mode.',sidLede2:'Answer three questions, then go back and choose another student ID 👇',personalLede2:'Answer three questions, then go back and choose another name 👇',sidBack:'← Go enter a regular student ID',personalBack:'← Go enter a regular team name',sidHint:'For example: a typo / curiosity / thought it was a secret student ID…',personalHint:'For example: a typo / curiosity / thought it sounded like a team name…',
      sidTitle:'🕵️ -1 Easter egg',personalTitle:'🕵️ personal Easter egg',sidA1:'Yes, it is a test student ID',personalA1:'Yes, it means “for one person”',guess:'I can roughly guess',hint:'I read the hint',looked:'I just looked it up',unknown:'No idea',source:'I read the source code 😏',slip:'Just a typo',sidA3:'I guessed it was a test student ID',personalA3:'I guessed it was a reserved word',probe:'I was just looking for Easter eggs',q3:'③ Did you guess how my code is written?',go:'Submit your confession (local fun only; nothing is uploaded)',
      verdictSid:['Verdict: Sharp eyes! -1 really is in the code, and only admins can allow it by enabling Test Mode. Homework still needs an ID on the roster 😄','Verdict: Correct! -1 is a reserved test student ID. Ask an admin to enable Test Mode if you really need to use it 👇','Verdict: Typos happen. Go back and use a student ID on the roster 🙌','Verdict: However you got here, you found the -1 Easter egg 🎉'],
      verdictPersonal:['Verdict: Sharp eyes! grp:personal really is in the code. Homework still needs a team name 😄','Verdict: Correct, it is a reserved word. Here is a bonus return button 👇','Verdict: Typos happen. Go back and change the team name 🙌','Verdict: However you got here, you found the Easter egg 🎉'],
      noWhy:'(No answer; silence says something too)',noAnswer:'(not selected)',record:'📝 Confession',safe:'No worries: this stays in your browser and is never sent to the server.'
    }
  };
  const locale = "<script>(function(){try{var k='lsocean-language',v=localStorage.getItem(k);window.eggLang=(v==='zh-TW'||v==='en')?v:'zh-CN'}catch(e){window.eggLang='zh-CN'}})();document.addEventListener('DOMContentLoaded',function(){var s=document.createElement('select');s.id='localeToggle';s.className='locale-toggle';[['zh-CN','简体中文'],['zh-TW','繁體中文'],['en','English']].forEach(function(x){var o=document.createElement('option');o.value=x[0];o.textContent=x[1];s.appendChild(o)});s.value=window.eggLang;s.setAttribute('aria-label','Language');s.addEventListener('change',function(){try{localStorage.setItem('lsocean-language',s.value)}catch(e){}location.reload()});document.body.appendChild(s)})<\/script>";
  const question1 = sidEgg ? "sidQ1" : "personalQ1", question2 = sidEgg ? "sidQ2" : "personalQ2";
  const q1Values = sidEgg ? ["知道，是测试学号","大概猜得到","看提示说的","完全不知道"] : ["知道，就是「个人的」","大概猜得到","刚查的","完全不知道"];
  const q1Keys = sidEgg ? ["sidA1","guess","hint","unknown"] : ["personalA1","guess","looked","unknown"];
  const q3Values = ["翻过源码了","纯手滑",sidEgg?"我猜它是测试学号":"我猜它是保留字","只是来试探彩蛋"];
  const q3Keys = ["source","slip",sidEgg?"sidA3":"personalA3","probe"];
  const options = (q, values, keys) => '<div class="opts" data-q="'+q+'">'+values.map((v,i)=>'<button class="btn opt" data-v="'+escapeHtml(v)+'" data-tkey="'+keys[i]+'">'+escapeHtml(v)+'</button>').join('')+'</div>';
  const verdicts = sidEgg ? [
    'Sharp eyes, -1 is in the code and only passes when an admin enables Test Mode. Homework still needs an ID on the roster 😄',
    'Correct: -1 is a reserved test student ID. Ask an admin to enable Test Mode 👇',
    'Typos happen. Go back and use an ID on the roster 🙌',
    'However you got here, you found the -1 Easter egg 🎉'
  ] : [
    'Sharp eyes, grp:personal is in the code. Homework still needs a team name 😄',
    'Correct: it is a reserved word. Here is a bonus return button 👇',
    'Typos happen. Go back and change the team name 🙌',
    'However you got here, you found the Easter egg 🎉'
  ];
  const q1Opts = options('q1', q1Values, q1Keys), q3Opts = options('q3', q3Values, q3Keys);
  return String.raw`<!DOCTYPE html>
  <html><head>${uiHead(sidEgg ? '🕵️ -1 彩蛋' : '🕵️ personal 彩蛋')}${locale}</head>
  <body class="app egg">
  <div class="aurora" aria-hidden="true"><span></span><span></span></div>
  <main class="shell">
  <header class="hero">
  <div class="brand"><span class="dot"></span> <span data-egg="brand">彩蛋</span></div>
  <h1 data-egg="heading" data-raw="${shown}">🕵️ 你填了「<span>${shown}</span>」？</h1>
  <p class="lede" data-egg="${sidEgg?'sidLede1':'personalLede1'}"></p>
  <p class="lede" data-egg="${sidEgg?'sidLede2':'personalLede2'}"></p>
  </header>
  <section class="glass card"><h2 data-egg="${question1}"></h2>${q1Opts}</section>
  <section class="glass card"><h2 data-egg="${question2}"></h2><textarea id="why" data-egg-placeholder="${sidEgg?'sidHint':'personalHint'}"></textarea></section>
  <section class="glass card"><h2 data-egg="q3"></h2>${q3Opts}</section>
  <button class="btn btn-primary btn-block" id="go" data-egg="go"></button>
  <div id="verdict" class="glass"></div>
  <a class="back" href="/" data-egg="${sidEgg?'sidBack':'personalBack'}"></a>
  <p class="note" data-egg-html="${sidEgg?'sidNote':'personalNote'}"></p>
  </main>
  <script>
  var C = ${JSON.stringify(copy)}, isSid=${sidEgg}, raw=${JSON.stringify(String(raw || 'personal').slice(0,50))}, V=${JSON.stringify(verdicts)};
  function applyEggLocale(){var c=C[window.eggLang]||C['zh-CN'];document.documentElement.lang=window.eggLang;document.title=isSid?c.sidTitle:c.personalTitle;
    document.querySelectorAll('[data-egg]').forEach(function(n){var k=n.getAttribute('data-egg'),s=c[k];if(k==='heading')s=s.replace('{raw}',raw);n.textContent=s});
    document.querySelectorAll('[data-tkey]').forEach(function(n){n.textContent=c[n.getAttribute('data-tkey')]});
    var ta=document.getElementById('why');ta.placeholder=c[ta.getAttribute('data-egg-placeholder')];document.querySelector('[data-egg-html]').innerHTML=c[document.querySelector('[data-egg-html]').getAttribute('data-egg-html')];
  }
  applyEggLocale();
  document.addEventListener('DOMContentLoaded',applyEggLocale);
  var answers={q1:'',q3:''};
  document.querySelectorAll('.opts').forEach(function(box){var q=box.dataset.q;box.querySelectorAll('.opt').forEach(function(btn){btn.addEventListener('click',function(){box.querySelectorAll('.opt').forEach(function(b){b.classList.remove('on')});btn.classList.add('on');answers[q]=btn.dataset.v})})});
  document.getElementById('go').addEventListener('click',function(){var c=C[window.eggLang]||C['zh-CN'], why=document.getElementById('why').value.trim()||c.noWhy, q1=answers.q1||c.noAnswer,q3=answers.q3||c.noAnswer, idx=q3.indexOf('源码')>=0?0:(q3.indexOf('保留字')>=0||q3.indexOf('测试学号')>=0)?1:q3.indexOf('手滑')>=0?2:3;
    var display=function(q,val){var n=document.querySelector('[data-q="'+q+'"] [data-v="'+val.replace(/"/g,'&quot;')+'"]');return n?n.textContent:val};
    var lines=[c.record,'① '+display('q1',q1),'② '+why,'③ '+display('q3',q3),'',c[sidEgg?'verdictSid':'verdictPersonal'][idx],'',c.safe],v=document.getElementById('verdict');v.textContent=lines.join(String.fromCharCode(10));v.style.display='block';v.scrollIntoView({behavior:'smooth',block:'nearest'})});
  </script>
  <footer class="foot">该系统全量开源：<a href="https://github.com/WhisperSea-LS/lsocean-web" target="_blank" rel="noopener noreferrer">github.com/WhisperSea-LS/lsocean-web</a></footer>
  </main></body></html>`;
}

export default {
  async fetch(req, env, ctx) {
    try { return await router(req, env, ctx); }
    catch (e) {
      console.error(e);
      return new Response("服务器内部错误", {
        status: 500,
        headers: { "Content-Type": "text/plain; charset=utf-8" }
      });
    }
  }
};

async function router(req, env, ctx) {
  var url = new URL(req.url);

  if (url.pathname === "/icon.png" && env.ASSETS) return env.ASSETS.fetch(req);
  if (url.pathname === "/") {
    return new Response(indexHtml, {
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }
    });
  }

  if (url.pathname === "/oauth/start") return oauthStart(req, env);
  if (url.pathname === "/oauth/callback") return oauthCallback(req, env);
  if (url.pathname === "/oauth/logout") return new Response(null, { status:302, headers:{Location:"/", "Set-Cookie":"hw_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0"} });
  if (url.pathname === "/api/identity") return handleIdentity(req, env);
  if (url.pathname === "/api/teams") return handleTeams(req, env);
  if (url.pathname === "/admin/clear-teams") return handleClearTeams(req, env);

  if (url.pathname === "/egg") {
    return new Response(eggHtml(url.searchParams.get("from")), {
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }
    });
  }

  if (url.pathname === "/api/config") {
    const cfg = await getConfig(env);
    return Response.json(Object.assign({}, cfg, {
    }), { headers: { "Cache-Control": "no-store" } });
  }

  if (url.pathname === "/api/storage-public") {
    var cfg = await getStorageConfig(env);
    return Response.json({
      backend: cfg.backend,
      webdav: cfg.backend === "webdav" ? { configured: !!cfg.webdav.baseUrl } : null
    }, { headers: { "Cache-Control": "no-store" } });
  }

  if (url.pathname === "/api/deadline") return handleGetDeadline(req, env);
  if (url.pathname === "/api/grant-verify") return handleGrantVerify(req, env);
  if (url.pathname === "/api/status") return handleStatus(req, env);
  if (url.pathname === "/api/presign") return handlePresign(req, env);
  if (url.pathname === "/api/upload") return handleUpload(req, env);
  if (url.pathname === "/api/upload-proxy") return handleUploadProxy(req, env);
  if (url.pathname === "/api/webdav-upload") return handleWebDAVProxy(req, env);

  if (url.pathname === "/admin") return handleAdmin(req, env);
  if (url.pathname === "/admin/config") return handleAdminConfig(req, env);
  if (url.pathname === "/admin/names") return Response.redirect(url.origin + "/admin/config", 302);
  if (url.pathname === "/admin/storage") return handleAdminStorage(req, env);
  if (url.pathname === "/admin/test-storage") return handleTestStorage(req, env);
  if (url.pathname === "/admin/clear-submissions") return handleClearSubmissions(req, env);
  if (url.pathname === "/admin/set-deadline") return handleSetDeadline(req, env);
  if (url.pathname === "/admin/grant-add") return handleGrantAdd(req, env);
  if (url.pathname === "/admin/grant-delete") return handleGrantDelete(req, env);
  if (url.pathname === "/admin/edit-members") return handleEditMembers(req, env);
  if (url.pathname.startsWith("/admin/delete/")) return handleDeleteGroup(req, env);
  if (url.pathname.startsWith("/admin/delete-file/")) return handleDeleteFile(req, env);
  if (url.pathname.startsWith("/admin/mark-downloaded/")) return handleMarkDownloaded(req, env);
  if (url.pathname.startsWith("/admin/download/")) return handleDownload(req, env);
  if (url.pathname === "/admin/download-zip") return handleDownloadZip(req, env, ctx);
  if (url.pathname.startsWith("/ac6694e52bf4e8a7ed70febe7f591b4e.txt")) return new Response("2da07700dc16bf37265a588b796fb64c0f110f94", { status: 200 });

  return new Response("Not Found", { status: 404 });
}

async function handleUploadProxy(req, env) {
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });

  try {
    const form = await req.formData();
    const file = form.get("file");
    const claims = await readPayload(env, form.get("token"));
    var closed = await assertSubmissionOpen(env, !!(claims && claims.grant));
    if (closed) return new Response(closed, { status: 403 });
    if (!file || !claims || claims.scope !== "upload" || !claims.key) {
      return new Response("上传凭证无效或已过期", { status: 403 });
    }

    const store = await getStorageConfig(env);
    if (store.backend !== "b2" && store.backend !== "s3") {
      return new Response("存储未配置", { status: 500 });
    }
    const client = storageClient(store);
    const upstream = await client.putObject(claims.key, file.stream(), file.type || "application/octet-stream");

    if (!upstream.ok) {
      return new Response("对象存储上传失败: " + upstream.status, { status: 502 });
    }
    return new Response("OK", { status: 200 });
  } catch (e) {
    console.error(e);
    return new Response("代理上传异常", { status: 500 });
  }
}

async function handleGetDeadline(req, env) {
  var deadline = await getDeadline(env);
  return Response.json({
    deadline: deadline,
    passed: deadline !== null ? Date.now() >= deadline : false,
                       now: Date.now()
  }, { headers: { "Cache-Control": "no-store" } });
}

// 只校验、不核销：真正的核销发生在 /api/upload 的 DO 串行区里
async function handleGrantVerify(req, env) {
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  var cfg = await getConfig(env);
  if (!cfg.submissionOpen) return new Response("当前已关闭提交", { status: 403 });
  var body;
  try { body = await req.json(); } catch (_) { return new Response("请求格式错误", { status: 400 }); }
  var id = normalizeGrant(body && body.grant);
  if (!id) return new Response("请输入凭证", { status: 400 });
  var g = await getGrant(env, id);
  if (!g || g.used) return new Response("临时凭证无效或已被使用", { status: 403 });
  return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}

async function handleGrantAdd(req, env) {
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  var fd = await req.formData();
  if (!await adminOk(req, env, fd.get("token"))) return basicChallenge();
  var note = String(fd.get("note") || "").trim().slice(0, 60);
  var id = crypto.randomUUID().toLowerCase();
  await env.GROUP_KV.put("grant:" + id, JSON.stringify({
    created: Date.now(), note: note, used: false
  }));
  return Response.redirect(new URL(req.url).origin + "/admin#grants", 302);
}

async function handleGrantDelete(req, env) {
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  var fd = await req.formData();
  if (!await adminOk(req, env, fd.get("token"))) return basicChallenge();
  var id = normalizeGrant(fd.get("id"));
  if (id) await env.GROUP_KV.delete("grant:" + id);
  return Response.redirect(new URL(req.url).origin + "/admin#grants", 302);
}

async function listBoundIdentities(env) {
  const out=[];let cursor=null;
  for(;;){const opt={prefix:"identity:sid:"};if(cursor)opt.cursor=cursor;const page=await env.GROUP_KV.list(opt);for(const k of page.keys){try{const x=JSON.parse(await env.GROUP_KV.get(k.name)||"null");if(x)out.push(x)}catch(_){} }if(page.list_complete||!page.cursor)break;cursor=page.cursor;}
  return out;
}

async function normalizeIdentityKeys(env) {
  const keys=[];let cursor=null;for(;;){const opt={prefix:"identity:sid:"};if(cursor)opt.cursor=cursor;const page=await env.GROUP_KV.list(opt);keys.push(...page.keys.map(k=>k.name));if(page.list_complete||!page.cursor)break;cursor=page.cursor;}
  for(const key of keys){let x;try{x=JSON.parse(await env.GROUP_KV.get(key)||"null")}catch(_){}if(!x||!x.class||!x.sid)continue;const canonical=identitySidKey(x.class,x.sid);if(key!==canonical){if(!await env.GROUP_KV.get(canonical))await env.GROUP_KV.put(canonical,JSON.stringify(x));await env.GROUP_KV.delete(key);}}
}

async function buildStatusData(env) {
  await normalizeIdentityKeys(env);
  const cfg=await getConfig(env), identities=await listBoundIdentities(env), keys=await listGroupKeys(env), records=[];
  for(const k of keys){let g;try{g=JSON.parse(await env.GROUP_KV.get(k)||"{}")}catch(_){continue}
    let cls=g.class||"";if(!cls)cls=(cfg.classes||[]).find(c=>k.slice(4)===c||k.slice(4).startsWith(c+"::"))||"";
    records.push({key:k.slice(4),class:cls,data:g});
  }
  const classes=(cfg.classes||[]).map(name=>{
    const bound=identities.filter(x=>x.class===name), submitted=new Set(), groups=[];
    const classNames=Object.fromEntries(bound.map(x=>[x.sid,x.name]));
    for(const rec of records.filter(x=>x.class===name)){
      const members=rec.data.members||[];for(const sid of members)submitted.add(String(Number(sid)));
      groups.push({name:rec.data.teamName||rec.key,members:members,memberLabels:members.map(s=>classNames[String(s)]||String(s)),mode:rec.data.teamId?"team":"personal"});
    }
    const missing=bound.filter(x=>!submitted.has(String(Number(x.sid))));
    const done=bound.filter(x=>submitted.has(String(Number(x.sid))));
    return {name,bound:bound.length,submitted:done.length,missing:missing.length,submittedLabels:done.map(x=>x.name),missingLabels:missing.map(x=>x.name),groups};
  });
  return {classes};
}

async function handleStatus(req, env) {
  const data=await buildStatusData(env);
  return Response.json(data,{headers:{"Cache-Control":"no-store"}});
}

async function handlePresign(req, env) {
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  var body = await req.json();
  var cfg = await getConfig(env);
  var store = await getStorageConfig(env);

  // 凭证只在「已截止」时生效；未截止的正常提交不会消耗凭证
  var deadline = await getDeadline(env);
  var deadlinePassed = deadline !== null && Date.now() >= deadline;
  var grant = deadlinePassed ? normalizeGrant(body && body.grant) : "";
  var grantRecord = grant ? await getGrant(env, grant) : null;
  if (grant && (!grantRecord || grantRecord.used)) {
    return new Response("临时凭证无效或已被使用", { status: 403 });
  }
  var closed = await assertSubmissionOpen(env, !!grantRecord);
  if (closed) return new Response(closed, { status: 403 });

  const user = await oauthUser(req, env);
  if (!user) return new Response("请先使用 OAuth 通行证登录", { status:401 });
  const ownRaw = await env.GROUP_KV.get("identity:uid:" + user.uid);
  let own; try { own = ownRaw ? JSON.parse(ownRaw) : null; } catch (_) {}
  if (!own) return new Response("请先绑定班级、姓名和学号", {status:403});
  var className = String(body.class || "").trim();
  if (!(cfg.classes || []).includes(className) || className !== own.class) return new Response("提交班级必须与已绑定班级一致",{status:403});
  const submitMode=String(body.mode||"");
  if(submitMode==="personal" && cfg.submissionMode==="team")return new Response("管理员仅允许小组提交",{status:403});
  if(submitMode==="team" && cfg.submissionMode==="personal")return new Response("管理员仅允许个人提交",{status:403});
  let team=null, validSids=[own.sid], identities=[own];
  let recordGroup=className+"::personal:"+own.sid;
  if(submitMode==="team"){
    const teamId=String(body.teamId||""), actualTeamId=await env.GROUP_KV.get(teamSidKey(className,own.sid));
    if(!teamId||teamId!==actualTeamId)return new Response("请先创建或加入一个组",{status:403});
    try{team=JSON.parse(await env.GROUP_KV.get("team:"+teamId)||"null")}catch(_){}
    if(!team||team.class!==className||!team.members.includes(own.sid))return new Response("组不存在或身份不匹配",{status:403});
    if(team.members.length<cfg.groupMin)return new Response("组人数未达到最少人数（"+cfg.groupMin+"人）",{status:400});
    if(team.members.length>cfg.groupMax)return new Response("组人数超过最多人数（"+cfg.groupMax+"人）",{status:400});
    validSids=team.members.slice(); identities=[];
    for(const sid of validSids){let item;try{item=JSON.parse(await env.GROUP_KV.get(identitySidKey(className,sid))||"null")}catch(_){}if(!item||item.class!==className)return new Response("组员身份资料无效，请联系管理员",{status:409});identities.push(item);}
    recordGroup=className+"::team:"+team.id;
  } else if(submitMode!=="personal") return new Response("提交方式无效",{status:400});
  const existingRecord=await env.GROUP_KV.get("grp:"+recordGroup);
  if(existingRecord){const prev=JSON.parse(existingRecord);if((prev.members||[]).some(s=>validSids.includes(s)))return new Response("该身份或小组已经提交过",{status:409});}
  for(const sid of validSids)if(await wasSubmittedInClass(env,className,sid) )return new Response("组员「"+sid+"」已经提交过",{status:409});

  var submitType = String(body.submitType || "");
  if (!Array.isArray(cfg.submitTypes) || !cfg.submitTypes.includes(submitType)) {
    return new Response("提交类型不合法", { status: 400 });
  }

  var key = buildObjectKey(className, validSids, body.filename, identities.map(x => x.name));
  var claims = {
    scope: "upload",
    group: recordGroup,
    class: className,
    mode: submitMode,
    teamId: team ? team.id : null,
    teamName: team ? team.name : "个人提交",
    sids: validSids,
    key: key,
    submitType: submitType,
    grant: grant,
    nonce: crypto.randomUUID(),
    exp: Date.now() + 2 * 3600 * 1000
  };
  var token = await signPayload(env, claims);
  return Response.json({ backend: store.backend, key: key, token: token });
}

async function handleUpload(req, env) {
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  var body = await req.json();
  var claims = await readPayload(env, body.token);
  if (!claims || claims.scope !== "upload" || !claims.nonce || !claims.key || !Array.isArray(claims.sids)) {
    return new Response("上传凭证无效或已过期", { status: 403 });
  }
  var closed = await assertSubmissionOpen(env, !!claims.grant);
  if (closed) return new Response(closed, { status: 403 });
  var originalName = String(body.originalName || claims.key)
  .slice(0, 200)
  .replace(/[\/\\:*?"<>|\r\n]/g, "_");

  var id = env.GROUP_DO.idFromName("submissions");
  var stub = env.GROUP_DO.get(id);
  var resp = await stub.fetch("https://do/commit", {
    method: "POST",
    body: JSON.stringify({
      action: "commit",
      group: claims.group,
      payload: {
        sids: claims.sids,
        claims: claims,
        grant: normalizeGrant(claims.grant),
        file: {
          key: claims.key,
          originalName: originalName,
          size: Number(body.size) || 0,
                         time: Date.now(),
                         downloaded: false,
                         submitType: claims.submitType || "unknown",
                          class: claims.class || "",
                          mode: claims.mode || "personal",
                          teamId: claims.teamId || null,
                          teamName: claims.teamName || "个人提交"
        }
      }
    })
  });
  var result = await resp.json();
  if (!result.ok) return new Response(result.reason || "提交失败", { status: 409 });
  return new Response("OK");
}

async function handleWebDAVProxy(req, env) {
  try {
    if (req.method !== "PUT") return new Response("Method Not Allowed", { status: 405 });
    const url = new URL(req.url);
    const claims = await readPayload(env, url.searchParams.get("token"));
    var closed = await assertSubmissionOpen(env, !!(claims && claims.grant));
    if (closed) return new Response(closed, { status: 403 });
    if (!claims || claims.scope !== "upload" || !claims.key) {
      return new Response("上传凭证无效或已过期", { status: 403 });
    }
    const store = await getStorageConfig(env);
    if (store.backend !== "webdav") return new Response("WebDAV not configured", { status: 400 });
    const dav = store.webdav;
    const base = String(dav.baseUrl || "").replace(/\/+$/, "");
    const cleanKey = encodeStorageKey(claims.key);
    const targetUrl = base + "/" + cleanKey;
    const auth = "Basic " + btoa(dav.username + ":" + dav.password);
    const dirParts = cleanKey.split("/").slice(0, -1);
    let dirUrl = base;
    for (const part of dirParts) {
      dirUrl += "/" + part;
      await fetch(dirUrl, { method: "MKCOL", headers: { Authorization: auth } });
    }
    const upstream = await fetch(targetUrl, {
      method: "PUT",
      headers: {
        Authorization: auth,
        "Content-Type": req.headers.get("Content-Type") || "application/octet-stream"
      },
      body: req.body,
      duplex: "half"
    });
    if (!upstream.ok) return new Response("WebDAV upstream " + upstream.status, { status: 502 });
    return new Response(null, { status: 204 });
  } catch (e) {
    console.error(e);
    return new Response("Proxy error", { status: 500 });
  }
}

async function handleAdmin(req, env) {
  if (!await authOk(req, env)) return basicChallenge();
  var at = await makeAdminToken(env);
  var cfg = await getConfig(env);
  var store = await getStorageConfig(env);
  var deadline = await getDeadline(env);
  var now = Date.now();
  var keys = await listGroupKeys(env);
  var grants = await listGrants(env);
  var totalSize = 0, undownloadedSize = 0;
  var groupDataList = [];
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    var g = JSON.parse(await env.GROUP_KV.get(k) || "{}");
    var gn = k.slice(4);
    for (var j = 0; j < (g.files || []).length; j++) {
      totalSize += (g.files[j].size || 0);
      if (!g.files[j].downloaded) undownloadedSize += (g.files[j].size || 0);
    }
    groupDataList.push({ name: gn, data: g });
  }
  function fmt(b) {
    return b >= 1024 * 1024 * 1024 ? (b/1024/1024/1024).toFixed(2) + " GB" : (b/1024/1024).toFixed(1) + " MB";
  }
  var classStatus = (await buildStatusData(env)).classes;

  var deadlineHtml = "";
  if (deadline) {
    var d = new Date(deadline);
    var passed = now >= deadline;
    var remain = deadline - now;
    var remainStr = passed ? "已截止" :
    "剩 " + Math.floor(remain/86400000) + "天 " +
    Math.floor(remain%86400000/3600000) + "小时 " +
    Math.floor(remain%3600000/60000) + "分";
    var localStr = new Date(deadline - d.getTimezoneOffset()*60000).toISOString().slice(0,16);
    deadlineHtml +=
    '<div style="border:1px solid #ff9900;background:#fffaf0;padding:12px 16px;border-radius:8px;margin:12px 0">' +
    '<b>⏰ 提交截止时间：</b> ' + d.toLocaleString() +
    ' <span style="color:' + (passed?'#c00':'#28a745') + '">(' + remainStr + ')</span>' +
    '<form method="POST" action="/admin/set-deadline" style="margin-top:10px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">' +
    '<input type="hidden" name="token" value="' + at + '">' +
    '<input type="hidden" name="action" value="set">' +
    '<input type="datetime-local" name="dt" value="' + localStr + '" style="padding:4px 8px">' +
    '<input type="hidden" name="at_ts" id="ts">' +
    '<button type="submit" onclick="document.getElementById(\'ts\').value=Math.floor(new Date(document.querySelector(\'[name=dt]\').value).getTime())" class="btn btn-primary btn-xs">💾 更新截止时间</button>' +
    '</form>' +
    '<div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap">' +
    '<form method="POST" action="/admin/set-deadline" onsubmit="return confirm(\'清除截止时间？提交将重新开放\')">' +
    '<input type="hidden" name="token" value="' + at + '"><input type="hidden" name="action" value="clear">' +
    '<button type="submit" class="btn btn-danger-ghost btn-xs">🗑 清除</button></form>' +
    '<form method="POST" action="/admin/set-deadline" onsubmit="return confirm(\'立即截止当前提交？\')">' +
    '<input type="hidden" name="token" value="' + at + '"><input type="hidden" name="action" value="set"><input type="hidden" name="at" value="now">' +
    '<button type="submit" class="btn btn-danger btn-xs">⛔ 立即截止</button></form>' +
    '</div></div>';
  } else {
    deadlineHtml +=
    '<div style="border:1px dashed #ccc;padding:12px 16px;border-radius:8px;margin:12px 0;color:#666">' +
    '⏰ 当前<b>未设置截止时间</b>（提交持续开放）' +
    '<form method="POST" action="/admin/set-deadline" style="margin-top:10px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">' +
    '<input type="hidden" name="token" value="' + at + '"><input type="hidden" name="action" value="set">' +
    '<input type="datetime-local" name="dt" style="padding:4px 8px">' +
    '<input type="hidden" name="at_ts" id="ts2">' +
    '<button type="submit" onclick="document.getElementById(\'ts2\').value=Math.floor(new Date(document.querySelector(\'[name=dt]\').value).getTime())" class="btn btn-primary btn-xs">➕ 设置截止时间</button>' +
    '</form></div>';
  }

  var html = "";
  html += '<!DOCTYPE html><html><head>' + uiHead('作业后台') + '</head>';
  html += '<body class="app admin"><div class="aurora" aria-hidden="true"><span></span><span></span></div><main class="shell shell-wide">';
  html += '<header class="hero"><div class="brand"><span class="dot"></span> 管理后台</div><h1>📁 作业后台</h1>';
  html += '<nav><a class="toplink" href="/admin/storage">🗄 存储设置</a>';
  html += '<a class="toplink" href="/admin/config">⚙️ 班级与提交设置</a></nav>';
  html += '<p class="meta">当前后端：<b>' + escapeHtml(String(store.backend).toUpperCase() + (store.backend === 'b2' ? ' (Cloudflare 免流)' : '')) + '</b></p></header>';
  html += deadlineHtml;

  var teamPage=await env.GROUP_KV.list({prefix:"team:"});
  html += '<section class="glass card"><div class="section-head"><h2>👥 小组管理</h2><span class="pill">'+teamPage.keys.length+' 组</span></div><p><span>组人数限制：</span>'+cfg.groupMin+'–'+cfg.groupMax+'<span> 人。清除小组会解除全部组员关系及待处理邀请，不删除已经提交的作业记录。</span></p><form method="POST" action="/admin/clear-teams" onsubmit="return confirm(\'清除所有小组和邀请？已提交作业会保留。\')"><input type="hidden" name="token" value="'+at+'"><button type="submit" class="btn btn-danger-ghost btn-xs">一键清除所有组</button></form></section>';
  var usableGrants = grants.filter(function (x) { return !x.used; });
  html += '<section id="grants" class="glass card"><div class="section-head"><h2>🔑 临时提交凭证</h2><span class="pill">一次性</span></div>';
  html += '<p class="meta" style="font-size:13px;color:#687892;margin:0 0 12px">截止后学生凭凭证可补交一次，提交成功即自动作废。凭证只是「绕过截止时间」，手动关闭提交时仍然拒绝。</p>';
  html += '<form method="POST" action="/admin/grant-add" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px">';
  html += '<input type="hidden" name="token" value="' + at + '">';
  html += '<input name="note" placeholder="备注（可选，如：张三补交）" style="flex:1;min-width:200px">';
  html += '<button type="submit" class="btn btn-primary btn-xs">＋ 生成凭证</button></form>';
  if (!grants.length) {
    html += '<p class="meta" style="font-size:13px">暂无凭证，点上面按钮生成一个发给学生即可。</p>';
  } else {
    html += '<ul style="list-style:none;padding:0;margin:0;font-size:13px">';
    for (var gi = 0; gi < grants.length; gi++) {
      var gr = grants[gi];
      var gid = escapeHtml(gr.id);
      html += '<li style="padding:9px 0;border-top:1px solid var(--dash-border);display:flex;gap:8px;align-items:center;flex-wrap:wrap">';
      html += '<code style="word-break:break-all;flex:1;min-width:220px">' + gid + '</code>';
      html += gr.used
        ? '<span style="color:#888;white-space:nowrap">已使用</span>'
        : '<span style="color:#159a68;font-weight:700;white-space:nowrap">可用</span>';
      html += '<button type="button" class="btn btn-ghost btn-xs" onclick="copyGrant(this,\'' + gid + '\')">复制</button>';
      html += '<form method="POST" action="/admin/grant-delete" style="display:inline;margin:0">' +
        '<input type="hidden" name="token" value="' + at + '">' +
        '<input type="hidden" name="id" value="' + gid + '">' +
        '<button type="submit" class="btn btn-danger-ghost btn-xs">删除</button></form>';
      if (gr.note || gr.usedBy) {
        html += '<span style="width:100%;color:#888;font-size:12px">' +
          escapeHtml(gr.note ? '备注：' + gr.note : '') +
          (gr.usedBy ? ' · 使用组：' + escapeHtml(gr.usedBy) : '') + '</span>';
      }
      html += '</li>';
    }
    html += '</ul>';
  }
  html += '<p class="meta" style="font-size:12px;margin-top:10px">当前可用 <b>' + usableGrants.length + '</b> 个，共 ' + grants.length + ' 个。</p></section>';

  html += '<div class="stat"><p>📊 已上传：' + fmt(totalSize) + ' | <b style="color:#c00">未下载：' + fmt(undownloadedSize) + '</b></p>';
  html += '<p>各班提交情况：</p>';
  classStatus.forEach(function(c){html += '<p>🏫 '+escapeHtml(c.name)+'：已绑定 '+c.bound+' 人，已交 '+c.submitted+' 人，未交 '+c.missing+' 人'+(c.missingLabels.length?'（'+escapeHtml(c.missingLabels.join('、'))+'）':'')+'</p>';});
  html += '</div>';

  html += '<div id="zbar" style="border:1px solid #28a745;background:#f6fff9;padding:12px 16px;border-radius:8px;margin:12px 0">';
  html += '<b>📦 批量下载：</b> ';
  html += '<button type="button" onclick="zAll(true)" class="btn btn-ghost btn-xs">全选</button>';
  html += '<button type="button" onclick="zAll(false)" class="btn btn-ghost btn-xs">清空</button>';
  html += '<button type="button" onclick="zUndownloaded()" class="btn btn-ghost btn-xs">仅选未下载</button>';
  html += '<button type="button" onclick="zSubmit(false)" class="btn btn-primary btn-xs">⬇ 下载选中 (ZIP)</button>';
  html += '<button type="button" onclick="zSubmit(true)" class="btn btn-ok btn-xs">⬇ 下载选中并标记已下载</button>';
  html += '<span id="zcnt" style="margin-left:10px;color:#555;font-size:14px">已选 0 个文件</span>';
  html += '<div id="zmsg" style="margin-top:8px;color:#c00;font-size:14px"></div>';
  html += '</div>';

  var fileIndex = 0;
  for (var i = 0; i < groupDataList.length; i++) {
    var gn2 = groupDataList[i].name;
    var g2 = groupDataList[i].data;
    var groupClass=g2.class||(cfg.classes||[]).find(c=>gn2===c||gn2.startsWith(c+"::"))||"";
    var groupNmap = await getNameMap(env,groupClass);
    var gn2e = escapeHtml(gn2);
    html += '<div style="border:1px solid #ddd;padding:10px;margin:10px 0;border-radius:6px">';
    html += '<h3>📦 <b>' + escapeHtml(groupClass || gn2) + ' / ' + escapeHtml(g2.teamName || gn2e) + '</b>';
    html += ' <label style="font-size:12px;font-weight:normal;margin-left:10px;cursor:pointer"><input type="checkbox" onclick="zToggleGroup(this,' + i + ')"> 选中本组</label>';
    html += '<form method="POST" action="/admin/delete/' + encodeURIComponent(gn2) + '" onsubmit="return confirm(\'删除整组？\')" style="display:inline;margin-left:10px">' +
    '<input type="hidden" name="token" value="' + at + '">' +
    '<button type="submit" class="btn btn-danger-ghost btn-xs">🗑 删除整组</button></form></h3>';
    html += '<div style="background:#f5f5f5;padding:8px;border-radius:4px;margin-bottom:8px"><b>成员：</b> ';
    for (var j = 0; j < (g2.members || []).length; j++) {
      var sid = g2.members[j];
      var sLb = escapeHtml(labelOf(groupNmap, sid));
      html += '<span style="display:inline-block;margin:2px 4px;padding:2px 6px;background:#e0e8ff;border-radius:3px">' + sLb;
      html += '<form method="POST" action="/admin/edit-members" onsubmit="return confirm(\'移除该成员？\')" style="display:inline;margin:0 0 0 4px">' +
      '<input type="hidden" name="token" value="' + at + '">' +
      '<input type="hidden" name="action" value="remove">' +
      '<input type="hidden" name="group" value="' + gn2e + '">' +
      '<input type="hidden" name="remove" value="' + escapeHtml(sid) + '">' +
      '<button type="submit" class="btn btn-danger-ghost btn-icon">✕</button></form></span>';
    }
    if (!(g2.members || []).length) html += '<span style="color:#999">（无成员）</span>';
    html += '</div><ul style="margin:4px 0;padding-left:20px">';
    for (var j = 0; j < (g2.files || []).length; j++) {
      var f = g2.files[j];
      var dn = buildDownloadName(groupNmap, f.key, f.originalName) || (gn2 + '_' + f.originalName);
      var idx = fileIndex++;
      html += '<li><input type="checkbox" class="zf" data-i="' + idx + '" data-k="' + encodeURIComponent(f.key) + '" data-n="' + encodeURIComponent(dn) + '" data-dl="' + (f.downloaded ? '1' : '0') + '" onchange="zCount()" style="margin-right:6px">';
      html += '[' + escapeHtml(f.submitType || '?') + '] <a href="/admin/download/' + encodeURIComponent(f.key) + '?as=' + encodeURIComponent(dn) + '">' + escapeHtml(f.originalName) + '</a> (' + ((f.size||0)/1024/1024).toFixed(1) + 'MB) ';
      if (f.downloaded) {
        html += '<span style="color:green;font-size:12px">✅已下载</span>';
      } else {
        html += '<form method="POST" action="/admin/mark-downloaded/' + encodeURIComponent(f.key) + '" onsubmit="return confirm(\'标记已下载？\')" style="display:inline;margin:0">' +
        '<input type="hidden" name="token" value="' + at + '">' +
        '<button type="submit" class="btn btn-ghost btn-xs">⬇️标记</button></form>';
      }
      html += '<form method="POST" action="/admin/delete-file/' + encodeURIComponent(f.key) + '" onsubmit="return confirm(\'仅删除该文件？\')" style="display:inline;margin:0 0 0 6px">' +
      '<input type="hidden" name="token" value="' + at + '">' +
      '<button type="submit" class="btn btn-danger-ghost btn-xs">❌删</button></form></li>';
    }
    html += '</ul></div>';
  }

  var groupsJson = JSON.stringify(groupDataList.map(function (x) { return x.data.files || []; }))
  .replace(/</g, "\\u003c");
  html += '<script>';
  html += 'function copyGrant(btn,id){var done=function(){btn.textContent="已复制";setTimeout(function(){btn.textContent="复制"},1500);};' +
    'if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(id).then(done,function(){prompt("手动复制：",id)})}else{prompt("手动复制：",id)}}';
  html += 'var GROUPS=' + groupsJson + ';';
  html += 'var ADMIN_TOKEN="' + at + '";';
  html += 'function zBoxes(){return document.querySelectorAll(".zf");}';
  html += 'function zCount(){var n=0;zBoxes().forEach(function(b){if(b.checked)n++;});document.getElementById("zcnt").textContent="已选 "+n+" 个文件";}';
  html += 'function zAll(v){zBoxes().forEach(function(b){b.checked=v;});zCount();}';
  html += 'function zUndownloaded(){zBoxes().forEach(function(b){b.checked=(b.dataset.dl!=="1");});zCount();}';
  html += 'function zToggleGroup(el,i){var ks=(GROUPS[i]||[]).map(function(f){return encodeURIComponent(f.key);});zBoxes().forEach(function(b){if(ks.indexOf(b.dataset.k)>=0)b.checked=el.checked;});zCount();}';
  html += 'function zSubmit(mark){';
  html += '  var sel=[];zBoxes().forEach(function(b){if(b.checked)sel.push({k:decodeURIComponent(b.dataset.k),n:decodeURIComponent(b.dataset.n)});});';
  html += '  if(!sel.length){document.getElementById("zmsg").textContent="请先勾选文件";return;}';
  html += '  document.getElementById("zmsg").style.color="#555";';
  html += '  document.getElementById("zmsg").textContent="正在打包 "+sel.length+" 个文件，请勿关闭页面...";';
  html += '  var form=document.createElement("form");form.method="POST";form.action="/admin/download-zip";';
  html += '  var im=document.createElement("input");im.type="hidden";im.name="mark";im.value=mark?"1":"0";form.appendChild(im);';
  html += '  var it=document.createElement("input");it.type="hidden";it.name="token";it.value=ADMIN_TOKEN;form.appendChild(it);';
  html += '  sel.forEach(function(s){var a=document.createElement("input");a.type="hidden";a.name="k";a.value=s.k;form.appendChild(a);';
  html += '    var b=document.createElement("input");b.type="hidden";b.name="n";b.value=s.n;form.appendChild(b);});';
  html += '  document.body.appendChild(form);form.submit();document.body.removeChild(form);';
  html += '  setTimeout(function(){var m=document.getElementById("zmsg");if(m)m.textContent="下载已开始，完成后页面可继续使用。";},3000);';
  html += '}';
  html += '</script><footer class="foot">该系统全量开源：<a href="https://github.com/WhisperSea-LS/lsocean-web" target="_blank" rel="noopener noreferrer">github.com/WhisperSea-LS/lsocean-web</a></footer></main></body></html>';
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

async function handleAdminNames(req, env) {
  if (req.method === "GET" && !await authOk(req, env)) return basicChallenge();
  var origin = new URL(req.url).origin;
  var at = await makeAdminToken(env);
  var nmap = await getNameMap(env);

  if (req.method === "GET") {
    var preview = {};
    var keys = Object.keys(nmap).sort(function (a, b) {
      var na = Number(a), nb = Number(b);
      if (isNaN(na) || isNaN(nb)) return a < b ? -1 : 1;
      return na - nb;
    });
    for (var i = 0; i < keys.length; i++) preview[keys[i]] = nmap[keys[i]];

    var html = '<!DOCTYPE html><html><head>' + uiHead('名单管理') + '</head>';
    html += '<body class="app admin"><div class="aurora" aria-hidden="true"><span></span><span></span></div><main class="shell shell-wide">';
    html += '<header class="hero"><div class="brand"><span class="dot"></span> 管理后台</div><h2>👥 学号 → 姓名 名单</h2></header>';
    html += '<p style="color:#555;font-size:14px">粘贴 JSON 对象，键为学号、值为姓名。保存后，后台、提交页、下载文件名、ZIP 内路径中的学号都会显示为「学号_姓名」。</p>';
    html += '<form method="POST" action="/admin/names"><input type="hidden" name="token" value="' + at + '">';
    html += '<textarea name="json" rows="14" style="width:100%;box-sizing:border-box;padding:8px;font-family:monospace;font-size:14px;border:1px solid #ccc;border-radius:6px">' + escapeHtml(JSON.stringify(preview, null, 2)) + '</textarea>';
    html += '<p><button type="submit" class="btn btn-primary">💾 保存名单</button> ';
    html += '<button type="submit" name="clear" value="1" onclick="return confirm(\'清空名单？所有显示将回退为纯学号\')" class="btn btn-danger">🗑 清空</button></p>';
    html += '</form><p>当前已登记 <b>' + keys.length + '</b> 人。</p>';
    html += '<p style="color:#888;font-size:13px">允许 // 注释、单引号与尾部逗号；姓名中的 / \\ : * ? " &lt; &gt; | 和空格会替换为下划线，单个姓名最多 30 字符。</p>';
    html += '<p><a class="toplink" href="/admin">← 返回</a></p><footer class="foot">该系统全量开源：<a href="https://github.com/WhisperSea-LS/lsocean-web" target="_blank" rel="noopener noreferrer">github.com/WhisperSea-LS/lsocean-web</a></footer></main></body></html>';
    return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  }

  if (req.method === "POST") {
    var fd = await req.formData();
    if (!await adminOk(req, env, fd.get("token"))) return basicChallenge();
    if (fd.get("clear") === "1") {
      await env.GROUP_KV.delete("namemap");
      return Response.redirect(origin + "/admin/names", 302);
    }
    var txt = String(fd.get("json") || "").trim();
    if (!txt) {
      await env.GROUP_KV.delete("namemap");
      return Response.redirect(origin + "/admin/names", 302);
    }
    var cleaned = txt.split("\n").map(function (line) {
      var ci = line.indexOf("//");
      return ci >= 0 ? line.slice(0, ci) : line;
    }).join("\n")
    .replace(/'/g, '"')
    .replace(/,\s*([}\]])/g, "$1");
    var obj;
    try { obj = JSON.parse(cleaned); }
    catch (e) {
      return new Response("❌ JSON 解析失败：" + escapeHtml(e.message) + "<p><a href='/admin/names'>← 返回修改</a></p>", {
        status: 400, headers: { "Content-Type": "text/html; charset=utf-8" }
      });
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
      return new Response('❌ 顶层必须是一个 JSON 对象，例如 {"1": "张三"}', { status: 400, headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    var out = {};
    var bad = [];
    for (const k of Object.keys(obj)) {
      var sid = String(k).trim();
      var nm = String(obj[k] == null ? "" : obj[k]).trim().replace(/[\/\\:*?"<>|\s]/g, "_");
      if (!/^\d{1,10}$/.test(sid)) { bad.push("键「" + k + "」不是纯数字学号"); continue; }
      if (!nm) { bad.push("学号 " + sid + " 的姓名为空"); continue; }
      out[sid] = nm.slice(0, 30);
    }
    if (bad.length) {
      return new Response("❌ 有 " + bad.length + " 处问题：<br>" + bad.map(escapeHtml).join("<br>") + "<p><a href='/admin/names'>← 返回修改</a></p>", {
        status: 400, headers: { "Content-Type": "text/html; charset=utf-8" }
      });
    }
    await env.GROUP_KV.put("namemap", JSON.stringify(out));
    return Response.redirect(origin + "/admin", 302);
}
return new Response("Method Not Allowed", { status: 405 });
}

async function handleAdminConfig(req, env) {
  if (req.method === "GET" && !await authOk(req, env)) return basicChallenge();
  var at = await makeAdminToken(env);
  if (req.method === "GET") {
    var cfg = await getConfig(env);
    var html = '<!DOCTYPE html><html><head>' + uiHead('提交设置') + '</head>' + '<body class="app admin"><div class="aurora" aria-hidden="true"><span></span><span></span></div><main class="shell shell-wide">';
    html += '<header class="hero"><div class="brand"><span class="dot"></span> 管理后台</div><h2>⚙️ 提交设置</h2></header><form method="POST" action="/admin/config"><input type="hidden" name="token" value="' + at + '">';
    html += '<p class="meta">身份绑定与提交统计均按班级管理；小组成员通过组邀请加入，小组提交自动使用组员名单。</p>';
    html += '<p><label><input type="checkbox" name="submissionOpen" ' + (cfg.submissionOpen ? 'checked' : '') + '> 开放提交（关闭后服务端也会拒绝，不只隐藏表单）</label></p>';
    html += '<p>允许的提交方式：<select name="submissionMode"><option value="personal" ' + (cfg.submissionMode==='personal'?'selected':'') + '>仅个人提交</option><option value="team" ' + (cfg.submissionMode==='team'?'selected':'') + '>仅小组提交</option><option value="both" ' + (cfg.submissionMode==='both'?'selected':'') + '>个人和小组都可以</option></select></p>';
    html += '<p>组人数限制：最少 <input type="number" name="groupMin" min="1" max="10" value="' + Number(cfg.groupMin) + '" style="width:60px"> 人，最多 <input type="number" name="groupMax" min="1" max="10" value="' + Number(cfg.groupMax) + '" style="width:60px"> 人</p>';
    html += '<p>班级名单（每行一个）：<br><textarea name="classes" rows="4" placeholder="例如：高一（1）班&#10;高一（2）班" style="width:100%">' + escapeHtml((cfg.classes || []).join("\n")) + '</textarea></p>';
    html += '<p>OAuth 通行证 Issuer URL：<input name="oauthIssuer" value="' + escapeHtml(cfg.oauthIssuer || '') + '" placeholder="https://account.example.com" style="width:100%"></p>';
    html += '<p>OAuth Client ID：<input name="oauthClientId" value="' + escapeHtml(cfg.oauthClientId || '') + '" style="width:100%"></p>';
    html += '<p class="meta">请先在通行证管理页登记精确回调地址：本作业站点地址 + <code>/oauth/callback</code>。</p>';
    html += '<p>提交类型：<br>';
    ['video','audio','image','ppt','doc'].forEach(function(t) {
      html += '<label style="margin-right:12px"><input type="checkbox" name="types" value="' + t + '" ' + (Array.isArray(cfg.submitTypes) && cfg.submitTypes.indexOf(t) >= 0 ? 'checked' : '') + '> ' + t + '</label>';
    });
    html += '</p><button type="submit" class="btn btn-primary">💾 保存</button></form><p><a class="toplink" href="/admin">← 返回</a></p></main></body></html>';
    return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  }
  if (req.method === "POST") {
    var fd = await req.formData();
    if (!await adminOk(req, env, fd.get("token"))) return basicChallenge();
    var submissionMode=String(fd.get("submissionMode")||"both");
    if(!["personal","team","both"].includes(submissionMode))return new Response("提交方式配置无效",{status:400});
    var cfg = {
      submissionMode: submissionMode,
      groupMin: Math.max(1, Math.min(10, Number(fd.get("groupMin") || 2))),
      groupMax: Math.max(1, Math.min(10, Number(fd.get("groupMax") || 4))),
      submitTypes: fd.getAll("types").map(String),
      submissionOpen: fd.get("submissionOpen") === "on",
      classes: [...new Set(String(fd.get("classes") || "").split(/\r?\n/).map(x=>x.trim()).filter(Boolean))].slice(0,50),
      oauthIssuer: String(fd.get("oauthIssuer") || "").trim().replace(/\/$/, ""),
      oauthClientId: String(fd.get("oauthClientId") || "").trim()
    };
    if (cfg.groupMin > cfg.groupMax) return new Response("组最少人数不能大于最多人数", { status:400 });
    if (cfg.submitTypes.length === 0) return new Response("至少选择一种提交类型", { status: 400 });
    await env.GROUP_KV.put("config", JSON.stringify(cfg));
    return Response.redirect(new URL(req.url).origin + "/admin", 302);
  }
  return new Response("Method Not Allowed", { status: 405 });
}

async function handleSetDeadline(req, env) {
  var url = new URL(req.url);
  if (req.method !== "POST") return Response.redirect(url.origin + "/admin", 302);
  var fd = await req.formData();
  if (!await adminOk(req, env, fd.get("token"))) return basicChallenge();
  if (fd.get("action") === "clear") {
    await env.GROUP_KV.delete("deadline");
  } else {
    var ts = null;
    if (fd.get("at") === "now") ts = Date.now();
    else if (fd.get("at_ts")) ts = Number(fd.get("at_ts"));
    if (Number.isFinite(ts) && ts > 0) await env.GROUP_KV.put("deadline", String(ts));
  }
  return Response.redirect(url.origin + "/admin", 302);
}

async function handleClearSubmissions(req, env) {
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  var fd = await req.formData();
  if (!await adminOk(req, env, fd.get("token"))) return basicChallenge();
  var keys = await listGroupKeys(env), cfg=await getConfig(env);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    var g = JSON.parse(await env.GROUP_KV.get(k) || "{}");
    var cls=g.class||(cfg.classes||[]).find(c=>k.slice(4)===c||k.slice(4).startsWith(c+"::"))||"";
    for (var j = 0; j < (g.members || []).length; j++) { await env.GROUP_KV.delete("sid:" + g.members[j]); if(cls)await env.GROUP_KV.delete(submittedSidKey(cls,g.members[j])); }
    await env.GROUP_KV.delete(k);
  }
  return Response.redirect(new URL(req.url).origin + "/admin", 302);
}

async function handleEditMembers(req, env) {
  var origin = new URL(req.url).origin;
  if (req.method !== "POST") return Response.redirect(origin + "/admin", 302);
  var fd = await req.formData();
  if (!await adminOk(req, env, fd.get("token"))) return basicChallenge();
  var action = String(fd.get("action") || "");
  var target = String(fd.get("group") || "").trim();
  var sid = String(fd.get(action === "remove" ? "remove" : "add_sid") || "").trim();
  if ((!isValidStudentId(sid) && sid !== "-1") || !target) return Response.redirect(origin + "/admin", 302);
  var gRaw = await env.GROUP_KV.get("grp:" + target);
  if (!gRaw) return new Response("组不存在", { status: 404 });
  var g = JSON.parse(gRaw), cfg=await getConfig(env);
  var cls=g.class||(cfg.classes||[]).find(c=>target===c||target.startsWith(c+"::"))||"";
  if (!cls) return new Response("无法确定提交班级",{status:400});
  if (action === "remove") {
    g.members = (g.members || []).filter(function (s) { return s !== sid; });
    await env.GROUP_KV.delete(submittedSidKey(cls,sid));
    await env.GROUP_KV.delete("sid:"+sid);
    await env.GROUP_KV.put("grp:" + target, JSON.stringify(g));
  } else {
    const bound=await env.GROUP_KV.get(identitySidKey(cls,sid));
    if(!bound)return new Response("该学号未绑定此班级身份",{status:409});
    if (await env.GROUP_KV.get(submittedSidKey(cls,sid))) return new Response("该身份已经提交过",{status:409});
    if ((g.members || []).indexOf(sid) < 0) {
      g.members = (g.members || []).concat([sid]);
      await env.GROUP_KV.put("grp:" + target, JSON.stringify(g));
      await env.GROUP_KV.put(submittedSidKey(cls,sid), target);
    }
  }
  return Response.redirect(origin + "/admin", 302);
}

async function handleAdminStorage(req, env) {
  if (req.method === "GET" && !await authOk(req, env)) return basicChallenge();
  var at = await makeAdminToken(env);
  var store = await getStorageConfig(env);
  if (req.method === "GET") {
    var v = function (s) { return escapeHtml(s); };
    var html = '<!DOCTYPE html><html><head>' + uiHead('存储设置') + '</head>';
    html += '<body class="app admin"><div class="aurora" aria-hidden="true"><span></span><span></span></div><main class="shell shell-wide">';
    html += '<header class="hero"><div class="brand"><span class="dot"></span> 管理后台</div><h2>🗄 存储设置</h2></header>';
    html += '<form method="POST" action="/admin/storage"><input type="hidden" name="token" value="' + at + '">';
    html += '<p><b>存储后端：</b> ';
    html += '<label><input type="radio" name="backend" value="s3" ' + (store.backend === "s3" ? "checked" : "") + '> S3</label> ';
    html += '<label><input type="radio" name="backend" value="webdav" ' + (store.backend === "webdav" ? "checked" : "") + '> WebDAV</label> ';
    html += '<label><input type="radio" name="backend" value="b2" ' + (store.backend === "b2" ? "checked" : "") + '> B2 (S3 兼容)</label></p>';
    html += '<fieldset style="margin:12px 0;padding:12px;border:1px solid #ccc;border-radius:6px"><legend><b>S3</b></legend>';
    html += '<p>Endpoint:<br><input name="s3_endpoint" style="width:100%;padding:4px" value="' + v(store.s3.endpoint) + '"></p>';
    html += '<p>Bucket:<br><input name="s3_bucket" value="' + v(store.s3.bucket) + '"></p>';
    html += '<p>Region:<br><input name="s3_region" value="' + v(store.s3.region) + '"></p>';
    html += '<p>AccessKeyId:<br><input name="s3_access" style="width:100%;padding:4px" value="' + v(store.s3.accessKeyId) + '"></p>';
    html += '<p>SecretKey:<br><input name="s3_secret" type="password" style="width:100%;padding:4px" placeholder="留空=不修改"></p></fieldset>';
    html += '<fieldset style="margin:12px 0;padding:12px;border:1px solid #ccc;border-radius:6px"><legend><b>WebDAV</b></legend>';
    html += '<p>Base URL:<br><input name="dav_url" style="width:100%;padding:4px" value="' + v(store.webdav.baseUrl) + '"></p>';
    html += '<p>用户名:<br><input name="dav_user" value="' + v(store.webdav.username) + '"></p>';
    html += '<p>密码:<br><input name="dav_pass" type="password" placeholder="留空=不修改"></p></fieldset>';
    html += '<fieldset style="margin:12px 0;padding:12px;border:1px solid #ff9900;border-radius:6px;background:#fffaf0"><legend><b>🪣 Backblaze B2</b></legend>';
    html += '<p>Application Key ID:<br><input name="b2_key_id" style="width:100%;padding:4px" value="' + v(store.b2.applicationKeyId) + '"></p>';
    html += '<p>Application Key:<br><input name="b2_key" type="password" style="width:100%;padding:4px" placeholder="留空=不修改"></p>';
    html += '<p>Bucket Name:<br><input name="b2_bucket" style="width:100%;padding:4px" value="' + v(store.b2.bucketName) + '"></p>';
    html += '<p>Region:<br><input name="b2_region" style="width:200px;padding:4px" value="' + v(store.b2.region) + '"></p>';
    html += '<p>S3 Endpoint:<br><input name="b2_s3_endpoint" style="width:100%;padding:4px" value="' + v(store.b2.s3Endpoint) + '"></p></fieldset>';
    html += '<button type="submit" class="btn btn-primary">💾 保存</button></form><hr>';
    html += '<button onclick="testConn()" class="btn btn-ghost">🔌 测试连接</button>';
    html += '<pre id="out" style="margin-top:12px;padding:12px;background:#f5f5f5;border-radius:6px"></pre>';
    html += '<p><a class="toplink" href="/admin">← 返回</a></p>';
    html += '<script>async function testConn(){document.getElementById("out").textContent="测试中...";var r=await fetch("/admin/test-storage",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:"token="+encodeURIComponent("' + at + '")});document.getElementById("out").textContent=await r.text();}</script>';
    html += '<footer class="foot">该系统全量开源：<a href="https://github.com/WhisperSea-LS/lsocean-web" target="_blank" rel="noopener noreferrer">github.com/WhisperSea-LS/lsocean-web</a></footer>';
    html += '</main></body></html>';
    return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  }
  if (req.method === "POST") {
    var fd = await req.formData();
    if (!await adminOk(req, env, fd.get("token"))) return basicChallenge();
    var cur = await getStorageConfig(env);
    var region = String(fd.get("b2_region") || "us-west-004");
    var next = {
      backend: fd.get("backend") || "s3",
      s3: {
        endpoint: String(fd.get("s3_endpoint") || ""),
        bucket: String(fd.get("s3_bucket") || ""),
        region: String(fd.get("s3_region") || "auto"),
        accessKeyId: String(fd.get("s3_access") || ""),
        secretAccessKey: String(fd.get("s3_secret") || cur.s3.secretAccessKey)
      },
      webdav: {
        baseUrl: String(fd.get("dav_url") || ""),
        username: String(fd.get("dav_user") || ""),
        password: String(fd.get("dav_pass") || cur.webdav.password)
      },
      b2: {
        applicationKeyId: String(fd.get("b2_key_id") || ""),
        applicationKey: String(fd.get("b2_key") || cur.b2.applicationKey),
        bucketName: String(fd.get("b2_bucket") || ""),
        region: region,
        s3Endpoint: String(fd.get("b2_s3_endpoint") || `https://s3.${region}.backblazeb2.com`)
      }
    };
    if (!["s3","webdav","b2"].includes(next.backend)) next.backend = "s3";
    await env.GROUP_KV.put("storage", JSON.stringify(next));
    return Response.redirect(new URL(req.url).origin + "/admin/storage", 302);
  }
  return new Response("Method Not Allowed", { status: 405 });
}

async function testB2(b2Config) {
  const { applicationKeyId, applicationKey, bucketName, region, s3Endpoint } = b2Config;
  if (!applicationKeyId || !applicationKey || !bucketName || !region) {
    return { ok: false, msg: "❌ 缺少必填字段" };
  }
  const endpoint = (s3Endpoint || `https://s3.${region}.backblazeb2.com`).replace(/\/+$/, '');
  const client = new S3Client({ endpoint, bucket: bucketName, region, accessKeyId: applicationKeyId, secretAccessKey: applicationKey });
  return client.testConnection();
}

async function handleTestStorage(req, env) {
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  var fd = await req.formData().catch(() => null);
  if (!await adminOk(req, env, fd && fd.get("token"))) return basicChallenge();
  var store = await getStorageConfig(env);
  if (store.backend === "b2") {
    const result = await testB2(store.b2);
    return new Response(result.msg);
  }
  if (store.backend === "webdav") {
    try {
      var testUrl = store.webdav.baseUrl.replace(/\/+$/, "") + "/";
      var res = await fetch(testUrl, {
        method: "PROPFIND",
        headers: { "Authorization": "Basic " + btoa(store.webdav.username + ":" + store.webdav.password), "Depth": "0", "Content-Type": "application/xml" },
                            body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>'
      });
      if (res.ok || res.status === 207) return new Response("✅ WebDAV 连接成功");
      if (res.status === 401) return new Response("❌ WebDAV 认证失败");
      return new Response("❌ WebDAV 返回 " + res.status);
    } catch (e) { return new Response("❌ " + e.message); }
  }
  try {
    var s3 = new S3Client(store.s3);
    var ok = await s3.testConnection ? (await s3.testConnection()).ok : false;
    return new Response(ok ? "✅ S3 连接成功" : "❌ S3 连接失败");
  } catch (e) { return new Response("❌ " + e.message); }
}

async function handleDeleteGroup(req, env) {
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  var fd = await req.formData();
  if (!await adminOk(req, env, fd.get("token"))) return basicChallenge();
  var group = decodeURIComponent(new URL(req.url).pathname.slice("/admin/delete/".length));
  var gRaw = await env.GROUP_KV.get("grp:" + group);
  if (!gRaw) return new Response("组不存在", { status: 404 });
  var g = JSON.parse(gRaw), cfg=await getConfig(env);
  var cls=g.class||(cfg.classes||[]).find(c=>group===c||group.startsWith(c+"::"))||"";
  var store = await getStorageConfig(env);
  for (var i = 0; i < (g.files || []).length; i++) await deleteStorageObject(store, g.files[i].key);
  for (var i = 0; i < (g.members || []).length; i++) { if(cls)await env.GROUP_KV.delete(submittedSidKey(cls,g.members[i])); await env.GROUP_KV.delete("sid:"+g.members[i]); }
  await env.GROUP_KV.delete("grp:" + group);
  return Response.redirect(new URL(req.url).origin + "/admin", 302);
}

async function handleDeleteFile(req, env) {
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  var fd = await req.formData();
  if (!await adminOk(req, env, fd.get("token"))) return basicChallenge();
  var key = decodeURIComponent(new URL(req.url).pathname.slice("/admin/delete-file/".length));
  var store = await getStorageConfig(env);
  var keys = await listGroupKeys(env);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    var gRaw = await env.GROUP_KV.get(k);
    if (!gRaw) continue;
    var g = JSON.parse(gRaw);
    if ((g.files || []).find(function (f) { return f.key === key; })) {
      g.files = g.files.filter(function (f) { return f.key !== key; });
      await env.GROUP_KV.put(k, JSON.stringify(g));
      break;
    }
  }
  await deleteStorageObject(store, key);
  return Response.redirect(new URL(req.url).origin + "/admin", 302);
}

async function handleMarkDownloaded(req, env) {
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  var fd = await req.formData();
  if (!await adminOk(req, env, fd.get("token"))) return basicChallenge();
  var key = decodeURIComponent(new URL(req.url).pathname.slice("/admin/mark-downloaded/".length));
  var keys = await listGroupKeys(env);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    var gRaw = await env.GROUP_KV.get(k);
    if (!gRaw) continue;
    var g = JSON.parse(gRaw);
    var changed = false;
    for (var j = 0; j < (g.files || []).length; j++) {
      if (g.files[j].key === key && !g.files[j].downloaded) { g.files[j].downloaded = true; changed = true; }
    }
    if (changed) { await env.GROUP_KV.put(k, JSON.stringify(g)); break; }
  }
  return Response.redirect(new URL(req.url).origin + "/admin", 302);
}

async function handleDownload(req, env) {
  if (!await authOk(req, env)) return basicChallenge();
  var key = decodeURIComponent(new URL(req.url).pathname.slice("/admin/download/".length));
  var as = buildDownloadName(await getNameMap(env), key, null)
  || new URL(req.url).searchParams.get("as") || "file";
  var store = await getStorageConfig(env);

  if (store.backend === "webdav") {
    var dav = store.webdav;
    var base = String(dav.baseUrl || "").replace(/\/+$/, "");
    var upstream = await fetch(base + "/" + encodeStorageKey(key), {
      headers: { Authorization: "Basic " + btoa(dav.username + ":" + dav.password) }
    });
    if (!upstream.ok) return new Response("下载失败: " + upstream.status, { status: 502 });
    var headers = new Headers({
      "Content-Type": upstream.headers.get("Content-Type") || "application/octet-stream",
                              "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(as)
    });
    var len = upstream.headers.get("Content-Length");
    if (len) headers.set("Content-Length", len);
    return new Response(upstream.body, { headers: headers });
  }

  var client = storageClient(store);
  if (!client) return new Response("存储未配置", { status: 500 });
  var signedUrl = await client.getSignedDownloadUrl(key, 3600, as);
  if (store.backend === "s3") return Response.redirect(signedUrl, 302);
  var b2res = await fetch(signedUrl);
  if (!b2res.ok) return new Response("B2 下载失败: " + b2res.status, { status: 502 });
  var b2headers = new Headers({
    "Content-Type": b2res.headers.get("Content-Type") || "application/octet-stream",
                              "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(as)
  });
  var b2len = b2res.headers.get("Content-Length");
  if (b2len) b2headers.set("Content-Length", b2len);
  return new Response(b2res.body, { headers: b2headers });
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Update(crc, bytes) {
  let c = crc;
  for (let i = 0; i < bytes.length; i++) {
    c = (c >>> 8) ^ CRC_TABLE[(c ^ bytes[i]) & 0xff];
  }
  return c >>> 0;
}

function dosTime(d) {
  const t = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() / 2) & 0x1f);
  const dt = (((d.getFullYear() - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
  return { time: t, date: dt };
}

class ZipStreamer {
  constructor(writer) {
    this.w = writer;
    this.offset = 0;
    this.entries = [];
    this.closed = false;
  }

  async _write(bytes) {
    const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    await this.w.write(buf);
    this.offset += buf.length;
  }

  _u16(n) { return new Uint8Array([n & 0xff, (n >> 8) & 0xff]); }
  _u32(n) { return new Uint8Array([n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >> 24) & 0xff]); }

  async addFile(name, entry) {
    const nameBytes = new TextEncoder().encode(name);
    const { time, date } = dosTime(new Date());
    const sizeHint = Number(entry.size) || 0;
    if (sizeHint > 0xffffffff || this.offset + sizeHint + nameBytes.length + 46 > 0xffffffff) {
      throw new Error("单个文件超过 4GB 或压缩包过大");
    }
    const localOffset = this.offset;

    await this._write(concatBytes([
      this._u32(0x04034b50),
                                  this._u16(20),
                                  this._u16(0x0808),
                                  this._u16(0),
                                  this._u16(time), this._u16(date),
                                  this._u32(0), this._u32(0), this._u32(0),
                                  this._u16(nameBytes.length), this._u16(0),
    ]));
    await this._write(nameBytes);

    let crc = 0xffffffff;
    let size = 0;
    const reader = entry.stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      crc = crc32Update(crc, chunk);
      size += chunk.length;
      await this._write(chunk);
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    if (size > 0xffffffff || this.offset > 0xffffffff) throw new Error("文件超过 4GB");

    await this._write(concatBytes([
      this._u32(0x08074b50),
                                  this._u32(crc), this._u32(size), this._u32(size),
    ]));

    this.entries.push({ nameBytes, crc, size, offset: localOffset, time, date });
  }

  async finish() {
    if (this.closed) return;
    const cdStart = this.offset;
    let cdSize = 0;
    for (const e of this.entries) {
      const part = concatBytes([
        this._u32(0x02014b50),
                               this._u16(20), this._u16(20),
                               this._u16(0x0808), this._u16(0),
                               this._u16(e.time), this._u16(e.date),
                               this._u32(e.crc), this._u32(e.size), this._u32(e.size),
                               this._u16(e.nameBytes.length),
                               this._u16(0), this._u16(0), this._u16(0), this._u16(0),
                               this._u32(0), this._u32(e.offset),
      ]);
      await this._write(part);
      cdSize += part.length;
      await this._write(e.nameBytes);
      cdSize += e.nameBytes.length;
    }
    if (cdSize > 0xffffffff || cdStart > 0xffffffff || this.entries.length > 0xffff) {
      throw new Error("压缩包超过 ZIP32 上限");
    }
    await this._write(concatBytes([
      this._u32(0x06054b50),
                                  this._u16(0), this._u16(0),
                                  this._u16(this.entries.length), this._u16(this.entries.length),
                                  this._u32(cdSize), this._u32(cdStart),
                                  this._u16(0),
    ]));
    this.closed = true;
    await this.w.close();
  }

  async abort(err) {
    try { await this.w.abort(err); } catch (_) {}
  }
}

function concatBytes(list) {
  let total = 0;
  for (const b of list) total += b.length;
  const out = new Uint8Array(total);
  let p = 0;
  for (const b of list) { out.set(b, p); p += b.length; }
  return out;
}

async function openStorageStream(store, key) {
  if (store.backend === "webdav") {
    const dav = store.webdav;
    const base = String(dav.baseUrl || "").replace(/\/+$/, "");
    const res = await fetch(base + "/" + encodeStorageKey(key), {
      headers: { Authorization: "Basic " + btoa(dav.username + ":" + dav.password) }
    });
    if (!res.ok || !res.body) throw new Error("WebDAV 读取失败 " + res.status);
    return { stream: res.body, size: Number(res.headers.get("Content-Length")) || 0 };
  }
  const client = storageClient(store);
  if (!client) throw new Error("存储未配置");
  const url = await client.getSignedDownloadUrl(key, 3600, null);
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error("对象存储读取失败 " + res.status);
  return { stream: res.body, size: Number(res.headers.get("Content-Length")) || 0 };
}

async function handleDownloadZip(req, env, ctx) {
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  let fd;
  try { fd = await req.formData(); } catch (_) { return new Response("请求解析失败", { status: 400 }); }
  if (!await adminOk(req, env, fd.get("token"))) return basicChallenge();

  const keys = fd.getAll("k").map(String);
  const names = fd.getAll("n").map(String);
  const mark = String(fd.get("mark") || "0") === "1";
  const nmap = await getNameMap(env);

  if (!keys.length) return new Response("未选择文件", { status: 400 });
  if (keys.length > 500) return new Response("单次最多打包 500 个文件", { status: 400 });

  const store = await getStorageConfig(env);
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const zipName = `作业批量下载_${stamp}_${keys.length}个文件.zip`;

  const { readable, writable } = new TransformStream();
  const zip = new ZipStreamer(writable.getWriter());

  const task = (async () => {
    let okCount = 0;
    const used = new Set();
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      let name = (buildDownloadName(nmap, key, null) || names[i] || key)
      .replace(/[\\/:*?"<>|]/g, "_");
      if (used.has(name)) {
        const dot = name.lastIndexOf(".");
        name = dot > 0 ? name.slice(0, dot) + `_${i + 1}` + name.slice(dot) : name + `_${i + 1}`;
      }
      used.add(name);
      try {
        const entry = await openStorageStream(store, key);
        await zip.addFile(name, entry);
        okCount++;
      } catch (e) {
        const msg = new TextEncoder().encode(`下载失败：${e.message || e}\n原始 Key：${key}\n`);
        await zip.addFile("下载失败/" + name + ".txt", { stream: byteStream(msg), size: msg.length });
      }
    }
    await zip.finish();

    if (mark && okCount > 0) {
      const groupKeys = await listGroupKeys(env);
      for (const k of groupKeys) {
        const raw = await env.GROUP_KV.get(k);
        if (!raw) continue;
        const g = JSON.parse(raw);
        let changed = false;
        for (const f of (g.files || [])) {
          if (keys.includes(f.key) && !f.downloaded) { f.downloaded = true; changed = true; }
        }
        if (changed) await env.GROUP_KV.put(k, JSON.stringify(g));
      }
    }
  })();

  const guarded = task.catch(async (err) => {
    console.error("ZIP 打包失败", err);
    await zip.abort(err);
  });
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(guarded);

  return new Response(readable, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(zipName),
                      "Cache-Control": "no-store"
    }
  });
}