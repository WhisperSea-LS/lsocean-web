import { dashboard } from "./web.js";

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" };
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...headers } });
const encoder = new TextEncoder();
const SCOPE_ALLOWLIST = new Set(["profile", "vault"]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (path === "/icon.png" && env.ASSETS) return env.ASSETS.fetch(request);
    if (path === "/" && request.method === "GET") return new Response(dashboard(), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'", "x-frame-options": "DENY", "x-content-type-options": "nosniff" } });
    if (path === "/login" && request.method === "GET") return loginStart(env);
    if (path === "/admin" && request.method === "GET") return Response.redirect(new URL("/admin", env.ACCOUNT_PUBLIC_ORIGIN).toString(), 302);
    if (path === "/auth/callback" && request.method === "GET") return loginCallback(request, env);
    if (path === "/logout" && request.method === "POST") return json({ ok: true }, 200, { "set-cookie": "dev_account_token=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0" });
    const internal = path.match(/^\/internal\/oauth\/v1\/clients\/([0-9a-f]{32})$/);
    if (internal && request.method === "GET") return internalClient(request, env, internal[1]);
    if (path === "/api/oauth/apps") {
      if (request.method === "GET") return listApps(request, env);
      if (request.method === "POST") return createApp(request, env);
      return methodNotAllowed("GET, POST");
    }
    const app = path.match(/^\/api\/oauth\/apps\/([0-9a-f]{32})$/);
    if (app) {
      if (request.method === "PATCH") return updateApp(request, env, app[1]);
      if (request.method === "DELETE") return deleteApp(request, env, app[1]);
      return methodNotAllowed("PATCH, DELETE");
    }
    return json({ error: "not_found" }, 404);
  }
};

export class OAuthRegistry {
  constructor(state) { this.state = state; }
  async fetch(request) {
    const { op, client_id, record, owner_uid, payload } = await request.json();
    return this.state.blockConcurrencyWhile(async () => {
      if (op === "loginPut") { await this.state.storage.put("login:" + payload.state, payload); return json({ ok: true }); }
      if (op === "loginTake") { const key = "login:" + payload.state, value = await this.state.storage.get(key); if (value) await this.state.storage.delete(key); return json(value || null); }
      if (op === "get") return json(await this.state.storage.get("client:" + client_id) || null);
      if (op === "list") {
        const rows = await this.state.storage.list({ prefix: "client:" });
        return json([...rows.values()].filter(x => x.owner_uid === owner_uid));
      }
      const key = "client:" + client_id;
      if (op === "create") {
        if (await this.state.storage.get(key)) return json({ error: "conflict" }, 409);
        await this.state.storage.put(key, record);
        return json(record, 201);
      }
      if (op === "putOwned") {
        const current = await this.state.storage.get(key);
        if (!current || current.owner_uid !== owner_uid) return json({ error: "not_found" }, 404);
        await this.state.storage.put(key, record);
        return json(record);
      }
      if (op === "deleteOwned") {
        const current = await this.state.storage.get(key);
        if (!current || current.owner_uid !== owner_uid) return json({ error: "not_found" }, 404);
        await this.state.storage.delete(key);
        return json({ ok: true });
      }
      return json({ error: "bad_request" }, 400);
    });
  }
}

async function loginStart(env) {
  const clientId = String(env.ACCOUNT_OAUTH_CLIENT_ID || "");
  const accountOrigin = String(env.ACCOUNT_PUBLIC_ORIGIN || "").replace(/\/+$/, "");
  if (!/^[0-9a-f]{32}$/.test(clientId) || !accountOrigin) return json({ error: "oauth_login_not_configured", error_description: "Set ACCOUNT_OAUTH_CLIENT_ID and ACCOUNT_PUBLIC_ORIGIN, and register this console callback with Account." }, 503);
  const state = makeId() + makeId(), verifier = [...crypto.getRandomValues(new Uint8Array(48))].map(x => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"[x % 66]).join("");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(verifier)));
  const challenge = btoa(String.fromCharCode(...digest)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  await store(env, { op: "loginPut", payload: { state, verifier, exp: Date.now() + 600000 } });
  const publicOrigin = String(env.PUBLIC_ORIGIN || "").replace(/\/+$/, "");
  if (!publicOrigin) return json({ error: "oauth_login_not_configured", error_description: "Set PUBLIC_ORIGIN to this development site's HTTPS origin." }, 503);
  const callback = new URL("/auth/callback", publicOrigin).toString();
  const authorize = new URL("/oauth/authorize", accountOrigin);
  authorize.search = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: callback, scope: "profile", state, code_challenge: challenge, code_challenge_method: "S256" });
  return Response.redirect(authorize.toString(), 302);
}
async function loginCallback(request, env) {
  const url = new URL(request.url), state = url.searchParams.get("state") || "", code = url.searchParams.get("code") || "";
  if (!/^[0-9a-f]{64}$/.test(state) || !code) return json({ error: "invalid_authorization_response" }, 400);
  const tx = await store(env, { op: "loginTake", payload: { state } });
  if (!tx || tx.exp < Date.now()) return json({ error: "authorization_expired" }, 400);
  const accountOrigin = String(env.ACCOUNT_PUBLIC_ORIGIN || "").replace(/\/+$/, "");
  const form = new URLSearchParams({ grant_type: "authorization_code", client_id: String(env.ACCOUNT_OAUTH_CLIENT_ID || ""), redirect_uri: new URL("/auth/callback", env.PUBLIC_ORIGIN || url.origin).toString(), code, code_verifier: tx.verifier });
  const response = await env.ACCOUNT.fetch(new Request(new URL("/oauth/token", accountOrigin), { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form }));
  const token = await response.json().catch(() => ({}));
  if (!response.ok || !/^[a-f0-9]{64}$/.test(token.access_token || "")) return json({ error: "token_exchange_failed", account_status: response.status }, 502);
  const check = await env.ACCOUNT.fetch("https://account.internal/internal/session", { headers: { authorization: "Bearer " + token.access_token, accept: "application/json" } });
  if (!check.ok) return json({ error: "issued_token_rejected", account_status: check.status }, 502);
  let session; try { session = await check.json(); } catch { session = null; }
  if (!session || typeof session.uid !== "string" || !session.uid) return json({ error: "invalid_session_response" }, 502);
  const maxAge = Math.max(60, Math.min(3600, Number(token.expires_in) || 3600));
  return new Response(null, { status: 302, headers: { location: "/", "cache-control": "no-store", "set-cookie": `dev_account_token=${token.access_token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}` } });
}
function registry(env) {
  if (!env.OAUTH_REGISTRY) throw new Error("Missing OAUTH_REGISTRY binding");
  return env.OAUTH_REGISTRY.get(env.OAUTH_REGISTRY.idFromName("oauth-client-registry"));
}
async function store(env, payload) {
  const response = await registry(env).fetch("https://registry.internal/", { method: "POST", body: JSON.stringify(payload) });
  return response.json();
}
async function readJson(request) {
  if (!(request.headers.get("content-type") || "").toLowerCase().includes("application/json")) throw new Error("content_type");
  const text = await request.text();
  if (text.length > 16384) throw new Error("too_large");
  try { return JSON.parse(text); } catch { throw new Error("json"); }
}
async function currentUid(request, env) {
  let authorization = request.headers.get("authorization") || "";
  if (!authorization) {
    const match = /(?:^|;\s*)dev_account_token=([a-f0-9]{64})(?:;|$)/.exec(request.headers.get("cookie") || "");
    if (match) authorization = "Bearer " + match[1];
  }
  if (!/^Bearer\s+\S+$/.test(authorization)) return null;
  if (!env.ACCOUNT) throw new Error("Missing ACCOUNT service binding");
  const response = await env.ACCOUNT.fetch("https://account.internal/internal/session", {
    method: "GET", headers: { authorization, accept: "application/json" }
  });
  if (!response.ok) return null;
  let data; try { data = await response.json(); } catch { return null; }
  return typeof data.uid === "string" && data.uid ? data.uid : null;
}
async function requireUid(request, env) {
  let uid;
  try { uid = await currentUid(request, env); } catch { return { response: json({ error: "temporarily_unavailable" }, 503) }; }
  return uid ? { uid } : { response: json({ error: "unauthorized" }, 401, { "www-authenticate": "Bearer" }) };
}
function validRedirect(value) {
  try {
    const u = new URL(value);
    if (u.href !== value || u.username || u.password || u.hash) return false;
    return u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname));
  } catch { return false; }
}
function validateInput(input, prior = null, env = {}) {
  const name = input.name === undefined && prior ? prior.name : String(input.name ?? "").trim();
  const redirectInput = input.redirect_uris === undefined && prior ? prior.redirect_uris : input.redirect_uris;
  const scopesInput = input.allowed_scopes === undefined && prior ? prior.allowed_scopes : input.allowed_scopes;
  if (!name || name.length > 80) return { error: "name must be 1-80 characters" };
  if (!Array.isArray(redirectInput) || !redirectInput.length || redirectInput.length > 10 || redirectInput.some(x => typeof x !== "string" || !validRedirect(x))) return { error: "redirect_uris must contain 1-10 valid HTTPS or loopback HTTP URIs" };
  const redirect_uris = [...new Set(redirectInput)];
  if (!Array.isArray(scopesInput) || !scopesInput.length || scopesInput.some(s => !SCOPE_ALLOWLIST.has(s) || (s === "vault" && env.OAUTH_VAULT_SCOPE_ENABLED === "false")) || new Set(scopesInput).size !== scopesInput.length) return { error: "allowed_scopes contains an unsupported or unapproved scope" };
  return { name, redirect_uris, allowed_scopes: [...scopesInput] };
}
function makeId() { return [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, "0")).join(""); }
function publicClient(record, includeTimestamps = false) {
  const { client_id, name, redirect_uris, allowed_scopes, status } = record;
  const result = { client_id, name, redirect_uris, allowed_scopes, status };
  if (includeTimestamps) Object.assign(result, { created_at: record.created_at, updated_at: record.updated_at });
  return result;
}
async function listApps(request, env) {
  const auth = await requireUid(request, env); if (auth.response) return auth.response;
  const rows = await store(env, { op: "list", owner_uid: auth.uid });
  return json(rows.map(row => publicClient(row, true)));
}
async function createApp(request, env) {
  const auth = await requireUid(request, env); if (auth.response) return auth.response;
  let input; try { input = await readJson(request); } catch { return json({ error: "invalid_request" }, 400); }
  const valid = validateInput(input || {}, null, env); if (valid.error) return json({ error: "invalid_request", error_description: valid.error }, 400);
  for (let attempt = 0; attempt < 3; attempt++) {
    const now = new Date().toISOString();
    const record = { client_id: makeId(), owner_uid: auth.uid, ...valid, status: "active", created_at: now, updated_at: now };
    const result = await store(env, { op: "create", client_id: record.client_id, record });
    if (result?.error !== "conflict") return json(publicClient(result, true), 201);
  }
  return json({ error: "temporarily_unavailable" }, 503);
}
async function ownedRecord(env, id, uid) {
  const record = await store(env, { op: "get", client_id: id });
  if (!record || record.owner_uid !== uid) return null;
  return record;
}
async function updateApp(request, env, id) {
  const auth = await requireUid(request, env); if (auth.response) return auth.response;
  let input; try { input = await readJson(request); } catch { return json({ error: "invalid_request" }, 400); }
  const prior = await ownedRecord(env, id, auth.uid); if (!prior) return json({ error: "not_found" }, 404);
  const valid = validateInput(input || {}, prior, env); if (valid.error) return json({ error: "invalid_request", error_description: valid.error }, 400);
  const status = input.status === undefined ? prior.status : input.status;
  if (!["active", "disabled"].includes(status)) return json({ error: "invalid_request", error_description: "status must be active or disabled" }, 400);
  const record = { ...prior, ...valid, status, updated_at: new Date().toISOString() };
  const result = await store(env, { op: "putOwned", client_id: id, owner_uid: auth.uid, record });
  if (!result || result.error === "not_found") return json({ error: "not_found" }, 404);
  return json(publicClient(result, true));
}
async function deleteApp(request, env, id) {
  const auth = await requireUid(request, env); if (auth.response) return auth.response;
  const prior = await ownedRecord(env, id, auth.uid); if (!prior) return json({ error: "not_found" }, 404);
  const result = await store(env, { op: "deleteOwned", client_id: id, owner_uid: auth.uid });
  if (result?.error === "not_found") return json({ error: "not_found" }, 404);
  return json({ ok: true });
}
async function internalClient(request, env, id) {
  if (!await verifyInternal(request, env)) return json({ error: "unauthorized" }, 401);
  const record = await store(env, { op: "get", client_id: id });
  if (!record) return json({ error: "not_found" }, 404);
  return json(publicClient(record));
}
async function verifyInternal(request, env) {
  const secret = env.INTERNAL_API_SECRET;
  if (!secret || secret.length < 32) return false;
  const timestamp = request.headers.get("x-oauth-timestamp") || "";
  const signature = request.headers.get("x-oauth-signature") || "";
  if (!/^\d{10,13}$/.test(timestamp) || !/^[0-9a-f]{64}$/.test(signature)) return false;
  const millis = timestamp.length === 10 ? Number(timestamp) * 1000 : Number(timestamp);
  if (Math.abs(Date.now() - millis) > 30000) return false;
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const message = `${request.method}\n${new URL(request.url).pathname}\n${timestamp}`;
  const expected = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(message)))].map(x => x.toString(16).padStart(2, "0")).join("");
  let diff = signature.length ^ expected.length;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ (signature.charCodeAt(i) || 0);
  return diff === 0;
}
function serviceInfo() {
  return new Response(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>LsOcean Development API</title><link rel="icon" type="image/png" href="/icon.png"><style>:root{color-scheme:light;--bg:#eef3fb;--ink:#1b2740;--muted:#687892;--glass:rgba(255,255,255,.72);--line:rgba(255,255,255,.72);--accent:#4f6bed;--teal:#12a89a;--soft:rgba(79,107,237,.12);--shadow:0 18px 52px rgba(28,48,92,.12);--grad:linear-gradient(135deg,#eaf0ff 0%,#f5f9ff 42%,#eaf8f6 100%)}@media(prefers-color-scheme:dark){:root{color-scheme:dark;--bg:#0a1020;--ink:#e9effc;--muted:#97a9c9;--glass:rgba(22,31,52,.78);--line:rgba(255,255,255,.12);--accent:#8fa3ff;--teal:#4fdac2;--soft:rgba(143,163,255,.18);--shadow:0 18px 52px rgba(0,0,0,.38);--grad:linear-gradient(135deg,#0a1226 0%,#101b31 44%,#0a2229 100%)}}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:32px 18px;font:15px/1.7 system-ui,-apple-system,"Segoe UI","PingFang SC",sans-serif;color:var(--ink);background:var(--grad)}.card{width:min(760px,100%);background:var(--glass);border:1px solid var(--line);padding:clamp(24px,5vw,34px);border-radius:22px;box-shadow:var(--shadow);-webkit-backdrop-filter:blur(20px);backdrop-filter:blur(20px)}.brand{display:inline-flex;align-items:center;gap:9px;margin-bottom:16px;color:var(--muted);font-size:11.5px;font-weight:750;letter-spacing:.15em}.dot{width:8px;height:8px;border-radius:50%;background:linear-gradient(135deg,var(--accent),var(--teal));box-shadow:0 0 0 4px var(--soft)}h1{margin:0 0 8px;font-size:28px;letter-spacing:-.03em}h2{margin:24px 0 10px;font-size:17px}p,li{color:var(--muted)}ul{padding-left:20px}li{margin:.55em 0}code{background:var(--soft);color:var(--accent);padding:2px 7px;border-radius:6px;font-size:13px}</style></head><body><main class="card"><div class="brand"><span class="dot"></span>LSOCEAN · DEVELOPMENT API</div><h1>LsOcean Development API</h1><p>此域名提供 OAuth 客户端注册与查询 API，不提供浏览器登录页面。</p><h2>接口</h2><ul><li><code>GET /internal/oauth/v1/clients/{client_id}</code>：通行证服务端查询客户端，需 HMAC 签名。</li><li><code>GET /api/oauth/apps</code>：列出当前账号的客户端，需账号 Bearer token。</li><li><code>POST /api/oauth/apps</code>：创建客户端，需账号 Bearer token。</li><li><code>PATCH /api/oauth/apps/{client_id}</code>：修改客户端，需账号 Bearer token。</li><li><code>DELETE /api/oauth/apps/{client_id}</code>：删除客户端，需账号 Bearer token。</li></ul><p>浏览器直接访问 API 根路径不会创建应用；请由已登录的客户端或服务端按接口说明调用。</p></main></body></html>`, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'", "x-frame-options": "DENY" } });
}
function methodNotAllowed(allow) { return json({ error: "method_not_allowed" }, 405, { allow }); }
