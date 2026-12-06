import { registerPage, adminPage, accountPage, CSS, THEME_SCRIPT } from "./web.js";

const HOUR = 36e5;
const enc = new TextEncoder();
const norm = (x) => String(x ?? "").trim().toLowerCase();
const b64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b)));
const un64 = (s) => Uint8Array.from(atob(String(s)), c => c.charCodeAt(0));
const ACC_RE = /^[a-z0-9_.-]{3,64}$/;
const DEFAULT_CFG = { allow_web_register: true, login_max: 10, login_window: 300, register_max: 5, register_window: 3600 };
const SEC_HEADERS = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-store" };
const json = (o, status = 200, extra = {}) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json; charset=utf-8", ...SEC_HEADERS, ...extra } });
const page = (html, csp) => new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": csp, "x-frame-options": "DENY", ...SEC_HEADERS } });
const CSP_REGISTER = "default-src 'none'; img-src 'self'; script-src 'unsafe-inline' 'wasm-unsafe-eval' https://esm.sh; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const CSP_ADMIN = "default-src 'none'; img-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const CSP_ACCOUNT = CSP_REGISTER;
const CSP_OAUTH = "default-src 'none'; img-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'";
const decodedLen = (s) => { try { return atob(String(s)).length; } catch { return -1; } };

function checkRegistration(m) {
    const acc = norm(m.acc), edpk = String(m.edpk ?? ""), v = m.vault;
    if (!ACC_RE.test(acc)) return { err: "账号须为 3-64 位字母、数字、点、下划线或短横线" };
    if (!/^[A-Za-z0-9+/]{43}=$/.test(edpk) || decodedLen(edpk) !== 32) return { err: "身份公钥格式错误" };
    if (!v || typeof v !== "object" || JSON.stringify(v).length > 4096 || Number(v.version) !== 2 || decodedLen(v.salt) !== 16 || decodedLen(v.nonce) !== 12) return { err: "私钥保险库格式错误" };
    const ct = decodedLen(v.ciphertext), k = v.kdf || {};
    if (ct < 48 || ct > 1024 || !(k.time_cost >= 3 && k.time_cost <= 10 && k.memory_cost >= 65536 && k.memory_cost <= 262144 && k.parallelism >= 1 && k.parallelism <= 4 && k.hash_len === 32)) return { err: "私钥保险库格式错误" };
    return { acc, edpk, vault: { version: 2, salt: v.salt, nonce: v.nonce, ciphertext: v.ciphertext, kdf: { time_cost: k.time_cost, memory_cost: k.memory_cost, parallelism: k.parallelism, hash_len: 32 } } };
}
function cleanCfg(i) {
    const out = {}, errs = [];
    for (const k of ["allow_web_register"]) { if (typeof i[k] !== "boolean") errs.push(k); else out[k] = i[k]; }
    for (const [k, lo, hi] of [["login_max",1,1000],["login_window",10,86400],["register_max",1,1000],["register_window",10,86400]]) { const n = Number(i[k]); if (!Number.isInteger(n) || n < lo || n > hi) errs.push(k); else out[k] = n; }
    return errs.length ? { err: "设置无效：" + errs.join("、") } : { cfg: out };
}
function cleanOAuthClient(m) {
    const name=String(m.name||"").trim().slice(0,80),redirect_uris=[...new Set((Array.isArray(m.redirect_uris)?m.redirect_uris:[]).map(x=>String(x).trim()).filter(Boolean))],allowed_scopes=m.allowed_scopes===undefined?["profile"]:m.allowed_scopes;
    if(!name||!redirect_uris.length||redirect_uris.length>10)return {err:"请输入应用名称和 1-10 个回调地址"};
    for(const raw of redirect_uris){try{const u=new URL(raw),local=["localhost","127.0.0.1","[::1]"].includes(u.hostname);if(u.href!==raw||(!local&&u.protocol!=="https:")||(local&&!['http:','https:'].includes(u.protocol))||u.username||u.password||u.hash)return {err:"回调地址必须是规范 HTTPS 地址（本地开发可用 localhost、127.0.0.1 或 [::1]），且不能含用户名、密码或片段"};}catch{return {err:"回调地址格式无效"};}}
    if(!Array.isArray(allowed_scopes)||!allowed_scopes.length||allowed_scopes.some(s=>!["profile","vault"].includes(s))||new Set(allowed_scopes).size!==allowed_scopes.length)return {err:"允许的 scope 无效"};
    return {client:{name,redirect_uris,allowed_scopes:[...allowed_scopes],status:"active"}};
}

export default { fetch(req, env) { if (new URL(req.url).pathname === "/icon.png" && env.ASSETS) return env.ASSETS.fetch(req); return env.DO.get(env.DO.idFromName("accounts")).fetch(req); } };

export class Hub {
    constructor(state, env) { this.st = state.storage; this.env = env; this.registering = new Set(); }
    async fetch(req) { try { return await this.http(req); } catch { return json({ ok: false, msg: "server error" }, 500); } }
    async getAcc(acc) { return (await this.st.get("acc:" + acc)) || null; }
    async getAccById(uid) { return (await this.st.get("id:" + String(uid ?? ""))) || null; }
    async putAcc(acc, rec) { await this.st.put("acc:" + acc, rec); }
    async fakeChallenge(acc) {
        let k = await this.st.get("enumkey");
        if (!k) { k = b64(crypto.getRandomValues(new Uint8Array(32))); await this.st.put("enumkey", k); }
        const key = await crypto.subtle.importKey("raw", un64(k), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
        const h = async label => new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`fake|${label}|${acc}`)));
        return { uid: [...(await h("uid")).slice(0,8)].map(x=>x.toString(16).padStart(2,"0")).join(""), edpk: b64(await h("edpk")), vault: { version: 2, salt: b64((await h("salt")).slice(0,16)), nonce: b64((await h("nonce")).slice(0,12)), ciphertext: b64((await h("ct")).slice(0,126)), kdf: { time_cost:3, memory_cost:65536, parallelism:1, hash_len:32 } } };
    }
    async cfg() { return { ...DEFAULT_CFG, ...((await this.st.get("cfg")) || {}) }; }
    publicCfg(c) { return { allow_web_register: c.allow_web_register }; }
    async hit(key, max, windowSec) {
        const now=Date.now(), name="rl:"+key; let r=await this.st.get(name);
        if (!r || now>=r.exp) r={n:0,exp:now+windowSec*1000}; r.n++; await this.st.put(name,r);
        if (!(await this.st.getAlarm())) await this.st.setAlarm(now+HOUR);
        return r.n>max ? Math.max(1,Math.ceil((r.exp-now)/1000)) : 0;
    }
    async createAccount(m) {
        const c=checkRegistration(m); if(c.err)return c;
        if(this.registering.has(c.acc))return {err:"账号已存在"}; this.registering.add(c.acc);
        try { if(await this.getAcc(c.acc))return {err:"账号已存在"}; const uid=crypto.randomUUID().replaceAll("-","").slice(0,16);
            await this.putAcc(c.acc,{uid,nick:c.acc,bio:"",edpk:c.edpk,vault:c.vault}); await this.st.put("id:"+uid,c.acc); return {uid,acc:c.acc};
        } finally { this.registering.delete(c.acc); }
    }
    async http(req) {
        const url=new URL(req.url), p=url.pathname.replace(/\/+$/,"")||"/", ip=req.headers.get("CF-Connecting-IP")||"?";
        const readJson=async()=>{const t=await req.text();if(t.length>8192)throw new Error("too big");return JSON.parse(t);};
        if(req.method==="GET"&&(p==="/"||p==="/account"))return page(accountPage(),CSP_ACCOUNT);
        if(req.method==="GET"&&p==="/register")return page(registerPage(),CSP_REGISTER);
        if(p==="/.well-known/oauth-authorization-server"&&req.method==="GET")return json({issuer:url.origin,authorization_endpoint:url.origin+"/oauth/authorize",token_endpoint:url.origin+"/oauth/token",userinfo_endpoint:url.origin+"/oauth/userinfo",response_types_supported:["code"],grant_types_supported:["authorization_code","refresh_token"],code_challenge_methods_supported:["S256"],scopes_supported:["profile","vault"],token_endpoint_auth_methods_supported:["none"]});
        if((p.startsWith("/internal/oleander/v1/accounts/")||p==="/internal/oleander/v1/challenge"||p==="/internal/oleander/v1/register")&&["GET","POST","DELETE"].includes(req.method))return this.internalOleanderAccount(req,p);
        if(p==="/internal/session"&&req.method==="GET")return this.internalSession(req);
        if(p==="/oauth/authorize"&&req.method==="GET")return this.oauthAuthorize(req,url);
        if(p==="/oauth/consent"&&req.method==="POST")return this.oauthConsent(req,readJson);
        if(p==="/oauth/token"&&req.method==="POST")return this.oauthToken(req);
        if(p==="/oauth/userinfo"&&req.method==="GET")return this.oauthUserinfo(req);
        if(p.startsWith("/account/api/"))return this.accountHttp(req,p,readJson);
        if(req.method==="GET"&&p==="/api/config")return json(this.publicCfg(await this.cfg()));
        if(req.method==="POST"&&p==="/api/register"){
            if(!(req.headers.get("content-type")||"").includes("application/json"))return json({ok:false,msg:"bad request"},415);
            const cfg=await this.cfg(); if(!cfg.allow_web_register)return json({ok:false,msg:"本服务器已关闭网页注册"},403);
            const wait=await this.hit("reg:"+ip,cfg.register_max,cfg.register_window); if(wait)return json({ok:false,msg:`注册过于频繁，请 ${wait} 秒后再试`},429,{"retry-after":String(wait)});
            let m;try{m=await readJson();}catch{return json({ok:false,msg:"bad request"},400);} const r=await this.createAccount(m||{});
            if(r.err)return json({ok:false,msg:r.err},r.err==="账号已存在"?409:400); return json({ok:true,uid:r.uid,acc:r.acc});
        }
        if(p==="/admin"&&req.method==="GET")return page(adminPage(),CSP_ADMIN);
        if(p.startsWith("/admin/api/"))return this.admin(req,p,ip,readJson);
        return new Response("not found",{status:404,headers:SEC_HEADERS});
    }
    async lookupOAuthClient(id, source = null) {
        if(!/^[0-9a-f]{32}$/.test(String(id||"")))return {kind:"missing"};
        if(source!=="development") {
            const local=await this.st.get("oauth_client:"+id);
            if(local)return {kind:"ok",client:{client_id:id,name:String(local.name||"Application"),redirect_uris:Array.isArray(local.redirect_uris)?local.redirect_uris:[],allowed_scopes:Array.isArray(local.allowed_scopes)?local.allowed_scopes:["profile"],status:local.status||"active",source:"local"}};
            if(source==="local")return {kind:"missing"};
        }
        const secret=String(this.env.INTERNAL_API_SECRET||""),binding=this.env.DEVELOPMENT;
        if(secret.length<32||!binding?.fetch){const reason=secret.length<32?`INTERNAL_API_SECRET is missing or too short (${secret.length} chars; need at least 32)`:`DEVELOPMENT Service Binding is missing`;console.error("OAuth client registry unavailable before request:",reason);return {kind:"unavailable",diagnostic:reason};}
        const pathname="/internal/oauth/v1/clients/"+id,timestamp=String(Date.now());
        const key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
        const mac=new Uint8Array(await crypto.subtle.sign("HMAC",key,enc.encode("GET\n"+pathname+"\n"+timestamp)));
        const signature=[...mac].map(x=>x.toString(16).padStart(2,"0")).join("");
        try {
            const response=await binding.fetch(new Request("https://development"+pathname,{method:"GET",headers:{"X-OAuth-Timestamp":timestamp,"X-OAuth-Signature":signature,"Cache-Control":"no-store"}}));
            if(response.status===404)return {kind:"missing"};
            if(!response.ok){const diagnostic=`Development lookup returned HTTP ${response.status}`;console.error("OAuth client registry request failed:",diagnostic);return {kind:"unavailable",diagnostic};}
            const client=await response.json();
            if(client.client_id!==id||typeof client.name!=="string"||!Array.isArray(client.redirect_uris)||!Array.isArray(client.allowed_scopes)||!["active","disabled"].includes(client.status))return {kind:"unavailable"};
            return {kind:"ok",client:{client_id:id,name:client.name,redirect_uris:client.redirect_uris.filter(x=>typeof x==="string"),allowed_scopes:client.allowed_scopes.filter(x=>["profile","vault"].includes(x)),status:client.status,source:"development"}};
        } catch(error) { const diagnostic=`Development Service Binding request failed (${error?.name||"Error"})`;console.error("OAuth client registry request threw:",diagnostic);return {kind:"unavailable",diagnostic}; }
    }
    async oauthAuthorize(req, url) {
        const q=url.searchParams, lookup=await this.lookupOAuthClient(q.get("client_id")), client=lookup.client, redirect=q.get("redirect_uri"), state=q.get("state"), challenge=q.get("code_challenge");
        const fail=(error,desc,status=400)=>json({error,error_description:desc},status);
        if(q.get("response_type")!=="code")return fail("unsupported_response_type","Only authorization code is supported");
        if(lookup.kind==="unavailable")return fail("temporarily_unavailable",lookup.diagnostic||"OAuth client registry is unavailable",503);
        if(!client||client.status!=="active"||!client.redirect_uris.includes(redirect))return fail("invalid_client","Unknown, disabled, or unregistered OAuth client",400);
        if(!state||state.length>512||q.get("code_challenge_method")!=="S256"||!/^[A-Za-z0-9_-]{43}$/.test(challenge||""))return fail("invalid_request","state and S256 PKCE are required");
        const uid=await this.sessionUid(req);
        if(!uid){const continueTo="/oauth/authorize?"+q.toString();return Response.redirect(new URL("/account?continue="+encodeURIComponent(continueTo),url),302);}
        const acc=await this.getAccById(uid), rec=acc&&await this.getAcc(acc);if(!rec)return fail("login_required","Account session is invalid",401);
        const tx=crypto.randomUUID(), scopes=(q.get("scope")||"profile").split(/\s+/).filter(Boolean);
        if(!scopes.length||scopes.some(s=>!client.allowed_scopes.includes(s))||new Set(scopes).size!==scopes.length)return fail("invalid_scope","Requested scope is not enabled for this client");
        await this.st.put("oauth_tx:"+tx,{client_id:client.client_id,client_source:client.source,client_name:client.name,redirect_uri:redirect,state,challenge,scopes,uid,exp:Date.now()+300000});if(!(await this.st.getAlarm()))await this.st.setAlarm(Date.now()+HOUR);
        const esc=s=>String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
        const body=`<div class="aurora" aria-hidden="true"><span></span><span></span></div><main><div class="brand"><span class="dot"></span>LSOCEAN · OAUTH 2.0</div><div class="card"><h1>授权登录</h1><p class="sub"><b>${esc(client.name)}</b> 请求访问你的账号资料。</p><div class="sw"><span>请求权限 <span class="pill">${esc(scopes.join(", "))}</span><small>profile：公开资料。vault：可读取加密保险库；获准应用可复制密文并离线尝试口令，请只授权可信应用。</small></span></div><form id="consentForm" method="post" action="/oauth/consent"><input type="hidden" name="tx" value="${esc(tx)}"><input type="hidden" name="decision" id="decision"><button id="approve" type="submit" value="approve">允许并继续</button><button id="deny" class="ghost" type="submit" value="deny" style="width:100%">拒绝</button><p id="consentStatus" class="msg" role="status" aria-live="polite"></p></form><script>document.getElementById("consentForm").addEventListener("submit",function(e){var b=e.submitter;document.getElementById("decision").value=b&&b.value==="deny"?"deny":"approve";document.getElementById("approve").disabled=true;document.getElementById("deny").disabled=true;document.getElementById("consentStatus").textContent=document.getElementById("decision").value==="approve"?"授权成功，正在返回应用…":"正在取消授权…";});</script><footer><a href="/account">返回账号管理</a></footer></div></main>`;
        return page(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><link rel="icon" type="image/png" href="/icon.png"><title>授权登录 · LsOceanAccount</title><style>${CSS}</style>${THEME_SCRIPT}</head><body>${body}</body></html>`,CSP_OAUTH);
    }
    async oauthConsent(req) {
        const fetchSite=req.headers.get("sec-fetch-site");
        if(fetchSite&&fetchSite!=="same-origin")return json({error:"invalid_request",error_description:"Cross-site consent submission is not allowed"},403);
        const form=await req.formData(),txid=String(form.get("tx")||"");
        if(!/^[0-9a-f-]{36}$/.test(txid))return new Response("Invalid authorization request",{status:400,headers:SEC_HEADERS});
        const txKey="oauth_tx:"+txid,tx=await this.st.get(txKey);
        if(!tx)return new Response("Authorization request was already used or does not exist. Start a new sign-in.",{status:400,headers:SEC_HEADERS});
        if(tx.exp<Date.now())return new Response("Authorization request expired. Start a new sign-in.",{status:400,headers:SEC_HEADERS});
        const uid=await this.sessionUid(req);if(!uid||uid!==tx.uid)return new Response("Account session is missing or changed. Sign in again and restart authorization.",{status:401,headers:SEC_HEADERS});
        const check=await this.lookupOAuthClient(tx.client_id,tx.client_source||"development");if(check.kind==="unavailable")return new Response("OAuth client registry is temporarily unavailable. Retry shortly.",{status:503,headers:SEC_HEADERS});
        if(!check.client||check.client.status!=="active"||!check.client.redirect_uris.includes(tx.redirect_uri)||tx.scopes.some(s=>!check.client.allowed_scopes.includes(s))){await this.st.delete(txKey);return new Response("OAuth client is disabled or no longer permits this request.",{status:400,headers:SEC_HEADERS});}
        await this.st.delete(txKey);
        const dest=new URL(tx.redirect_uri);dest.searchParams.set("state",tx.state);
        if(form.get("decision")!=="approve"){dest.searchParams.set("error","access_denied");return Response.redirect(dest,303);}
        const code=[...crypto.getRandomValues(new Uint8Array(32))].map(x=>x.toString(16).padStart(2,"0")).join("");
        await this.st.put("oauth_code:"+code,{...tx,exp:Date.now()+60000});if(!(await this.st.getAlarm()))await this.st.setAlarm(Date.now()+HOUR);dest.searchParams.set("code",code);return Response.redirect(dest,303);
    }
    async activeOAuthClient(id, source = null) {
        const result=await this.lookupOAuthClient(id,source);
        if(result.kind==="unavailable")return {error:json({error:"temporarily_unavailable"},503)};
        if(!result.client||result.client.status!=="active")return {error:json({error:"invalid_client"},401)};
        return {client:result.client};
    }
    async oauthToken(req) {
        if(!(req.headers.get("content-type")||"").includes("application/x-www-form-urlencoded"))return json({error:"invalid_request"},400);
        const f=await req.formData(),grant=String(f.get("grant_type")||""),cid=String(f.get("client_id")||"");
        if(grant==="refresh_token"){
            const old=String(f.get("refresh_token")||""),key="oauth_refresh:"+old,r=await this.st.get(key);
            if(!r||r.exp<Date.now()||r.client_id!==cid)return json({error:"invalid_grant"},400);
            const active=await this.activeOAuthClient(cid,r.client_source||"development");if(active.error)return active.error;
            const account=await this.getAccById(r.uid);if(!account)return json({error:"invalid_grant"},400);
            await this.st.delete(key);
            const access=[...crypto.getRandomValues(new Uint8Array(32))].map(x=>x.toString(16).padStart(2,"0")).join(""),refresh=[...crypto.getRandomValues(new Uint8Array(32))].map(x=>x.toString(16).padStart(2,"0")).join(""),exp=Date.now()+3600000,refreshExp=Date.now()+30*86400000;
            await this.st.put("oauth_token:"+access,{uid:r.uid,client_id:cid,client_source:r.client_source||"development",scope:r.scope,exp});await this.st.put("oauth_refresh:"+refresh,{uid:r.uid,client_id:cid,client_source:r.client_source||"development",scope:r.scope,exp:refreshExp});if(!(await this.st.getAlarm()))await this.st.setAlarm(Date.now()+HOUR);
            return json({access_token:access,refresh_token:refresh,token_type:"Bearer",expires_in:3600,refresh_token_expires_in:2592000,scope:r.scope},200,{"cache-control":"no-store",pragma:"no-cache"});
        }
        if(grant!=="authorization_code")return json({error:"unsupported_grant_type"},400);
        const code=String(f.get("code")||""),name="oauth_code:"+code,rec=await this.st.get(name);await this.st.delete(name);
        if(!rec||rec.exp<Date.now()||cid!==rec.client_id||f.get("redirect_uri")!==rec.redirect_uri)return json({error:"invalid_grant"},400);
        const active=await this.activeOAuthClient(cid,rec.client_source||"development");if(active.error)return active.error;
        if(!active.client.redirect_uris.includes(rec.redirect_uri)||rec.scopes.some(s=>!active.client.allowed_scopes.includes(s)))return json({error:"invalid_grant"},400);
        const verifier=String(f.get("code_verifier")||"");if(!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier))return json({error:"invalid_grant"},400);
        const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(verifier))),actual=btoa(String.fromCharCode(...digest)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");if(actual!==rec.challenge)return json({error:"invalid_grant"},400);
        const access=[...crypto.getRandomValues(new Uint8Array(32))].map(x=>x.toString(16).padStart(2,"0")).join(""),refresh=[...crypto.getRandomValues(new Uint8Array(32))].map(x=>x.toString(16).padStart(2,"0")).join(""),scope=rec.scopes.join(" ");
        await this.st.put("oauth_token:"+access,{uid:rec.uid,client_id:cid,client_source:rec.client_source||"development",scope,exp:Date.now()+3600000});await this.st.put("oauth_refresh:"+refresh,{uid:rec.uid,client_id:cid,client_source:rec.client_source||"development",scope,exp:Date.now()+30*86400000});if(!(await this.st.getAlarm()))await this.st.setAlarm(Date.now()+HOUR);
        return json({access_token:access,refresh_token:refresh,token_type:"Bearer",expires_in:3600,refresh_token_expires_in:2592000,scope},200,{"cache-control":"no-store",pragma:"no-cache"});
    }
    async oauthUserinfo(req) {
        const m=/^Bearer ([a-f0-9]{64})$/.exec(req.headers.get("authorization")||"");if(!m)return json({error:"invalid_token"},401,{"www-authenticate":"Bearer"});
        const token=await this.st.get("oauth_token:"+m[1]);if(!token||token.exp<Date.now())return json({error:"invalid_token"},401,{"www-authenticate":"Bearer"});
        const active=await this.activeOAuthClient(token.client_id,token.client_source||"development");if(active.error)return active.error.status===401?json({error:"invalid_token"},401,{"www-authenticate":"Bearer"}):active.error;
        const acc=await this.getAccById(token.uid),rec=acc&&await this.getAcc(acc);if(!rec)return json({error:"invalid_token"},401);
        const scopes=token.scope.split(/\s+/),out={sub:rec.uid};if(scopes.includes("profile"))Object.assign(out,{preferred_username:acc,name:rec.nick||acc,bio:rec.bio||""});if(scopes.includes("vault"))out.vault=rec.vault;return json(out,200,{"cache-control":"no-store"});
    }
    async hmac() { const key=await crypto.subtle.importKey("raw",enc.encode("ocx-admin-v1|"+this.env.ADMIN_PASSWORD),{name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);return {key,sign:async s=>new Uint8Array(await crypto.subtle.sign("HMAC",key,enc.encode(s)))}; }
    async adminOk(req) { const m=/(?:^|;\s*)ocx_admin=(\d+)\.([0-9a-f]{64})/.exec(req.headers.get("cookie")||"");if(!m||Number(m[1])<Date.now())return false;const h=await this.hmac(),sig=Uint8Array.from(m[2].match(/../g),x=>parseInt(x,16));return crypto.subtle.verify("HMAC",h.key,sig,enc.encode(m[1])); }
    async admin(req,p,ip,readJson) {
        const pw=this.env.ADMIN_PASSWORD;if(!pw||String(pw).length<12)return json({ok:false,msg:"管理页未启用：未设置 ADMIN_PASSWORD（至少 12 个字符）"},503);
        if(req.method!=="GET"&&(req.headers.get("x-requested-with")!=="ocx"||!(req.headers.get("content-type")||"").includes("application/json")))return json({ok:false,msg:"bad request"},400);
        if(p==="/admin/api/login"&&req.method==="POST") {const wait=await this.hit("adm:"+ip,5,900);if(wait)return json({ok:false,msg:`尝试次数过多，请 ${wait} 秒后再试`},429);let m;try{m=await readJson();}catch{return json({ok:false,msg:"bad request"},400);}const h=await this.hmac(),a=await h.sign("pw|"+String(m?.password??"")),b=await h.sign("pw|"+pw);let diff=0;for(let i=0;i<a.length;i++)diff|=a[i]^b[i];if(diff)return json({ok:false,msg:"密码错误"},401);const exp=Date.now()+8*HOUR,sig=[...await h.sign(String(exp))].map(x=>x.toString(16).padStart(2,"0")).join("");return json({ok:true},200,{"set-cookie":`ocx_admin=${exp}.${sig}; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=28800`});}
        if(p==="/admin/api/logout"&&req.method==="POST")return json({ok:true},200,{"set-cookie":"ocx_admin=; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=0"});
        if(!await this.adminOk(req))return json({ok:false,msg:"未登录"},401);
        if(p==="/admin/api/config"&&req.method==="GET")return json(await this.cfg());
        if(p==="/admin/api/config"&&req.method==="POST"){let m;try{m=await readJson();}catch{return json({ok:false,msg:"bad request"},400);}const r=cleanCfg(m||{});if(r.err)return json({ok:false,msg:r.err},400);await this.st.put("cfg",r.cfg);return json(await this.cfg());}
        if(p==="/admin/api/clients"&&req.method==="GET"){const rows=await this.st.list({prefix:"oauth_client:"});return json([...rows.values()].map(({client_id,name,redirect_uris,allowed_scopes,status})=>({client_id,name,redirect_uris,allowed_scopes:allowed_scopes||["profile"],status:status||"active"})));}
        if(p==="/admin/api/clients"&&req.method==="POST"){let m;try{m=await readJson();}catch{return json({ok:false,msg:"bad request"},400);}const parsed=cleanOAuthClient(m||{});if(parsed.err)return json({ok:false,msg:parsed.err},400);let client_id="";for(let i=0;i<5;i++){const candidate=crypto.randomUUID().replaceAll("-","");if(!await this.st.get("oauth_client:"+candidate)){client_id=candidate;break;}}if(!client_id)return json({ok:false,msg:"生成唯一 client_id 失败，请重试"},503);const client={client_id,...parsed.client,created_at:new Date().toISOString()};await this.st.put("oauth_client:"+client_id,client);return json(client,201);}
        if(p==="/admin/api/clients"&&req.method==="DELETE"){let m;try{m=await readJson();}catch{return json({ok:false,msg:"bad request"},400);}const id=String(m.client_id||"");if(!/^[0-9a-f]{32}$/.test(id)||!await this.st.get("oauth_client:"+id))return json({ok:false,msg:"OAuth 客户端不存在"},404);await this.st.delete("oauth_client:"+id);for(const prefix of ["oauth_tx:","oauth_code:","oauth_token:","oauth_refresh:"]){const rows=await this.st.list({prefix}),keys=[...rows].filter(([,v])=>v.client_id===id&&(v.client_source==="local"||!v.client_source)).map(([k])=>k);for(let i=0;i<keys.length;i+=128)await this.st.delete(keys.slice(i,i+128));}return json({ok:true});}
        return json({ok:false,msg:"not found"},404);
    }
    async sessionKey() {let raw=await this.st.get("account_session_key");if(!raw){raw=b64(crypto.getRandomValues(new Uint8Array(32)));await this.st.put("account_session_key",raw);}return crypto.subtle.importKey("raw",un64(raw),{name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);}
    async sessionCookie(uid,exp) {const key=await this.sessionKey(),token=`${uid}.${exp}`,sig=[...new Uint8Array(await crypto.subtle.sign("HMAC",key,enc.encode(token)))].map(x=>x.toString(16).padStart(2,"0")).join("");return `ocx_session=${token}.${sig}; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=28800`;}
    async rotateSessionKey() { await this.st.put("account_session_key",b64(crypto.getRandomValues(new Uint8Array(32)))); }
    async sessionUid(req) {const m=/(?:^|;\s*)ocx_session=([0-9a-f]{16})\.(\d+)\.([0-9a-f]{64})(?:;|$)/.exec(req.headers.get("cookie")||"");if(!m||Number(m[2])<Date.now())return null;const key=await this.sessionKey(),sig=Uint8Array.from(m[3].match(/../g),x=>parseInt(x,16));return await crypto.subtle.verify("HMAC",key,sig,enc.encode(`${m[1]}.${m[2]}`))?m[1]:null;}
    async internalOleanderAccount(req,p) {
        const secret=String(this.env.OLEANDER_INTERNAL_API_SECRET||""),timestamp=req.headers.get("x-oleander-timestamp")||"",signature=req.headers.get("x-oleander-signature")||"";
        if(secret.length<32||!/^[0-9]{13}$/.test(timestamp)||Math.abs(Date.now()-Number(timestamp))>30000||!/^[a-f0-9]{64}$/.test(signature))return json({error:"unauthorized"},401);
        let bodyText="",body={};
        if(req.method==="POST"){bodyText=await req.text();if(bodyText.length>8192)return json({error:"bad_request"},400);try{body=JSON.parse(bodyText);}catch{return json({error:"bad_request"},400);}}
        const digest=req.method==="POST"?[...new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(bodyText)))].map(x=>x.toString(16).padStart(2,"0")).join(""):"";
        const canonical=req.method+"\n"+p+"\n"+timestamp+(req.method==="POST"?"\n"+digest:"");
        const key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
        const expected=new Uint8Array(await crypto.subtle.sign("HMAC",key,enc.encode(canonical)));
        const actual=Uint8Array.from(signature.match(/../g),x=>parseInt(x,16));let diff=0;for(let i=0;i<expected.length;i++)diff|=expected[i]^actual[i];if(diff)return json({error:"unauthorized"},401);
        const challengePath=p==="/internal/oleander/v1/challenge",registerPath=p==="/internal/oleander/v1/register",profilePath=p.match(/^\/internal\/oleander\/v1\/accounts\/id\/([0-9a-f]{16})\/profile$/),vaultPath=p.match(/^\/internal\/oleander\/v1\/accounts\/id\/([0-9a-f]{16})\/vault$/),byId=p.match(/^\/internal\/oleander\/v1\/accounts\/id\/([0-9a-f]{16})$/),byName=p.match(/^\/internal\/oleander\/v1\/accounts\/name\/([a-z0-9_.-]{3,64})$/);
        if(req.method==="POST"){
            if(challengePath){const acc=norm(body.acc),ip=String(body.ip||"?").slice(0,80);if(!ACC_RE.test(acc))return json({error:"bad_request"},400);const cfg=await this.cfg(),wait=await this.hit("web-login:"+ip,cfg.login_max,cfg.login_window);if(wait)return json({ok:false,msg:`尝试登录过于频繁，请 ${wait} 秒后再试`},429,{"retry-after":String(wait)});let rec=await this.getAcc(acc),fake=!rec;if(!rec||!rec.edpk||!rec.vault)rec=await this.fakeChallenge(acc);const nonce=b64(crypto.getRandomValues(new Uint8Array(32))),exp=Date.now()+60000;await this.st.put(`http_challenge:${nonce}`,{acc,uid:rec.uid,nonce,fake,exp});if(!(await this.st.getAlarm()))await this.st.setAlarm(Date.now()+HOUR);return json({acc,uid:rec.uid,edpk:rec.edpk,vault:rec.vault,nonce,found:!fake});}
            if(registerPath){const cfg=await this.cfg();if(!cfg.allow_web_register)return json({ok:false,msg:"本服务器已关闭注册"},403);const ip=String(body.ip||"?").slice(0,80),wait=await this.hit("reg:"+ip,cfg.register_max,cfg.register_window);if(wait)return json({ok:false,msg:`注册过于频繁，请 ${wait} 秒后再试`},429,{"retry-after":String(wait)});const result=await this.createAccount(body);if(result.err)return json({ok:false,msg:result.err},result.err==="账号已存在"?409:400);return json({ok:true,uid:result.uid,acc:result.acc});}
            if(profilePath){const acc=await this.getAccById(profilePath[1]),rec=acc&&await this.getAcc(acc);if(!rec||norm(body.acc)!==acc)return json({error:"not_found"},404);rec.nick=String(body.nick??rec.nick??acc).trim().slice(0,32);rec.bio=String(body.bio??rec.bio??"").trim().slice(0,200);await this.putAcc(acc,rec);return json({ok:true,nick:rec.nick,bio:rec.bio});}
            if(!vaultPath)return json({error:"not_found"},404);
            const acc=await this.getAccById(vaultPath[1]),rec=acc&&await this.getAcc(acc);
            if(!rec||norm(body.acc)!==acc)return json({error:"not_found"},404);
            const checked=checkRegistration({acc,edpk:rec.edpk,vault:body.vault});if(checked.err)return json({error:"invalid_vault"},400);
            rec.vault=checked.vault;await this.putAcc(acc,rec);await this.rotateSessionKey();return json({ok:true});
        }
        let acc=byId?await this.getAccById(byId[1]):byName?byName[1]:null;
        const rec=acc&&await this.getAcc(acc);if(!rec)return json({error:"not_found"},404);
        if(req.method==="DELETE"){
            await this.st.delete(["acc:"+acc,"id:"+rec.uid]);
            for(const prefix of ["oauth_token:","oauth_refresh:","oauth_code:","oauth_tx:"]){const rows=await this.st.list({prefix}),keys=[...rows].filter(([,v])=>v.uid===rec.uid).map(([k])=>k);for(let i=0;i<keys.length;i+=128)await this.st.delete(keys.slice(i,i+128));}
            return json({ok:true});
        }
        return json({acc,uid:rec.uid,edpk:rec.edpk,nick:rec.nick||acc,bio:rec.bio||""},200,{"cache-control":"no-store"});
    }
    async internalSession(req) {
        const m=/^Bearer ([a-f0-9]{64})$/.exec(req.headers.get("authorization")||"");if(!m)return json({error:"unauthorized"},401,{"cache-control":"no-store"});
        const token=await this.st.get("oauth_token:"+m[1]);if(!token||token.exp<Date.now())return json({error:"unauthorized"},401,{"cache-control":"no-store"});
        if(!await this.getAccById(token.uid))return json({error:"unauthorized"},401,{"cache-control":"no-store"});
        return json({uid:token.uid},200,{"cache-control":"no-store"});
    }
    async accountHttp(req,p,readJson) {
        const post=req.method==="POST";
        if(post&&(req.headers.get("x-requested-with")!=="ocx-account"||!(req.headers.get("content-type")||"").includes("application/json")||req.headers.get("origin")!==new URL(req.url).origin))return json({ok:false,msg:"bad request"},400);
        if(p==="/account/api/challenge"&&req.method==="GET") {const cfg=await this.cfg(),wait=await this.hit("web-login:"+(req.headers.get("CF-Connecting-IP")||"?"),cfg.login_max,cfg.login_window);if(wait)return json({ok:false,msg:`尝试登录过于频繁，请 ${wait} 秒后再试`},429,{"retry-after":String(wait)});const acc=norm(new URL(req.url).searchParams.get("acc"));if(!ACC_RE.test(acc))return json({ok:false,msg:"bad request"},400);let rec=await this.getAcc(acc),fake=!rec;if(!rec||!rec.edpk||!rec.vault)rec=await this.fakeChallenge(acc);const nonce=b64(crypto.getRandomValues(new Uint8Array(32))),exp=Date.now()+60000;await this.st.put(`http_challenge:${nonce}`,{acc,uid:rec.uid,nonce,fake,exp});if(!(await this.st.getAlarm()))await this.st.setAlarm(Date.now()+HOUR);return json({acc,uid:rec.uid,edpk:rec.edpk,vault:rec.vault,nonce});}
        if(p==="/account/api/auth"&&post){let m;try{m=await readJson();}catch{return json({ok:false,msg:"bad request"},400);}const name=`http_challenge:${m?.nonce}`,ch=await this.st.get(name);if(ch)await this.st.delete(name);if(!ch||ch.fake||ch.exp<Date.now()||ch.acc!==norm(m.acc))return json({ok:false,msg:"身份验证失败"},401);const rec=await this.getAcc(ch.acc);try{const key=await crypto.subtle.importKey("raw",un64(rec.edpk),{name:"Ed25519"},false,["verify"]);if(!await crypto.subtle.verify("Ed25519",key,un64(m.signature),enc.encode(`ocx-auth-v1|${ch.acc}|${ch.nonce}`)))throw 0;}catch{return json({ok:false,msg:"身份验证失败"},401);}return json({ok:true,acc:ch.acc,uid:rec.uid},200,{"set-cookie":await this.sessionCookie(rec.uid,Date.now()+8*HOUR)});}
        const uid=await this.sessionUid(req);if(!uid)return json({ok:false,msg:"未登录"},401);const acc=await this.getAccById(uid),rec=acc&&await this.getAcc(acc);if(!rec)return json({ok:false,msg:"账号不存在"},401);
        if(p==="/account/api/logout"&&post)return json({ok:true},200,{"set-cookie":"ocx_session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0"});
        if(p==="/account/api/profile"&&req.method==="GET")return json({acc,uid,nick:rec.nick||acc,bio:rec.bio||""});
        if(p==="/account/api/profile"&&post){let m;try{m=await readJson();}catch{return json({ok:false,msg:"bad request"},400);}rec.nick=String(m.nick??"").trim().slice(0,32);rec.bio=String(m.bio??"").trim().slice(0,200);await this.putAcc(acc,rec);return json({acc,uid,nick:rec.nick,bio:rec.bio});}
        if(p==="/account/api/vault"&&post){let m;try{m=await readJson();}catch{return json({ok:false,msg:"bad request"},400);}const c=checkRegistration({acc,edpk:rec.edpk,vault:m.vault});if(c.err||typeof m.signature!=="string")return json({ok:false,msg:"保险库格式错误"},400);try{const key=await crypto.subtle.importKey("raw",un64(rec.edpk),{name:"Ed25519"},false,["verify"]);if(!await crypto.subtle.verify("Ed25519",key,un64(m.signature),enc.encode(`ocx-vault-update-v1|${acc}|${JSON.stringify(m.vault)}`)))return json({ok:false,msg:"签名无效"},403);}catch{return json({ok:false,msg:"签名无效"},403);}rec.vault=c.vault;await this.putAcc(acc,rec);await this.rotateSessionKey();return json({ok:true});}
        if(p==="/account/api/delete"&&post){let m;try{m=await readJson();}catch{return json({ok:false,msg:"bad request"},400);}if(m.confirm!==acc)return json({ok:false,msg:"确认账号不匹配"},400);await this.st.delete([`acc:${acc}`,`id:${uid}`]);for(const prefix of ["oauth_token:","oauth_refresh:","oauth_code:","oauth_tx:"]){const rows=await this.st.list({prefix});const keys=[...rows].filter(([,v])=>v.uid===uid).map(([k])=>k);for(let i=0;i<keys.length;i+=128)await this.st.delete(keys.slice(i,i+128));}return json({ok:true},200,{"set-cookie":"ocx_session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0"});}
        return json({ok:false,msg:"not found"},404);
    }
    async alarm() {const now=Date.now(),prefixes=["rl:","http_challenge:","oauth_tx:","oauth_code:","oauth_token:","oauth_refresh:"],sets=await Promise.all(prefixes.map(prefix=>this.st.list({prefix})));let remaining=0;for(const rows of sets){const dead=[...rows].filter(([,v])=>v.exp<=now).map(([k])=>k);remaining+=rows.size-dead.length;for(let i=0;i<dead.length;i+=128)await this.st.delete(dead.slice(i,i+128));}if(remaining)await this.st.setAlarm(now+HOUR);}
}
