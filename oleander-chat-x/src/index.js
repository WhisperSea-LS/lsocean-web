import { adminPage, portalPage, portalAuthorizePage, portalErrorPage } from "./web.js";

const DAY = 864e5, TTL = 7 * DAY, HOUR = 36e5;
const enc = new TextEncoder();
const norm = (x) => String(x ?? "").trim().toLowerCase();
const b64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b)));
const un64 = (s) => Uint8Array.from(atob(String(s)), c => c.charCodeAt(0));
const ACC_RE = /^[a-z0-9_.-]{3,64}$/;

// 管理页可改的设置。存在 Durable Object 存储里，改完立即生效。
const DEFAULT_CFG = {
    allow_client_login: true,
    login_max: 10, login_window: 300
};

export default {
    // WebSocket and HTTP share the chat service Durable Object.
    async fetch(req, env) {
        const path = new URL(req.url).pathname;
        if (path.startsWith("/portal/api/") && req.method === "POST") {
            const origin = req.headers.get("origin");
            if (origin !== new URL(req.url).origin) return new Response(JSON.stringify({ error: "bad_origin" }), { status: 403, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
            if (req.headers.get("x-requested-with") !== "ocx-portal" || !(req.headers.get("content-type") || "").includes("application/json")) return new Response(JSON.stringify({ error: "bad_request" }), { status: 400, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
        }
        return env.DO.get(env.DO.idFromName("hub")).fetch(req);
    },
};

// ---------- 小工具 ----------
const SEC_HEADERS = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-store" };
const json = (o, status = 200, extra = {}) =>
    new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json; charset=utf-8", ...SEC_HEADERS, ...extra } });
const page = (html, csp, status = 200) =>
    new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": csp, "x-frame-options": "DENY", ...SEC_HEADERS } });
const CSP_ADMIN = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function decodedLen(s) { try { return atob(String(s)).length; } catch { return -1; } }

function cleanCfg(i) {
    const out = {}, errs = [];
    for (const k of ["allow_client_login"]) {
        if (typeof i[k] !== "boolean") errs.push(k); else out[k] = i[k];
    }
    for (const [k, lo, hi] of [["login_max", 1, 1000], ["login_window", 10, 86400]]) {
        const n = Number(i[k]);
        if (!Number.isInteger(n) || n < lo || n > hi) errs.push(k); else out[k] = n;
    }
    return errs.length ? { err: "设置无效：" + errs.join("、") } : { cfg: out };
}

export class Hub {
    constructor(state, env) { this.state = state; this.st = state.storage; this.env = env; this.registering = new Set(); }

    // ---------- 入口：WebSocket 或 HTTP ----------
    async fetch(req) {
        if (req.headers.get("Upgrade") === "websocket") {
            const [c, s] = Object.values(new WebSocketPair());
            this.state.acceptWebSocket(s);
            s.serializeAttachment({ ip: req.headers.get("CF-Connecting-IP") || "?" });
            return new Response(null, { status: 101, webSocket: c });
        }
        try { return await this.http(req); } catch (e) { console.error("OleanderChatX HTTP error", e); return json({ ok: false, msg: "server error" }, 500); }
    }

    // ---------- OleanderChatX feature profiles ----------
    async activateChatAccount(identity) {
        if (!identity || !/^[0-9a-f]{16}$/.test(identity.uid || "") || !ACC_RE.test(identity.acc || "") || !identity.edpk) return null;
        const uidKey = "chat_profile:" + identity.uid, nameKey = "chat_name:" + norm(identity.acc);
        const priorUid = await this.st.get("chat_uid:" + identity.uid);
        const priorProfile = priorUid ? await this.st.get("chat_profile:" + identity.uid) : null;
        const legacy = !priorProfile && this.env.KV ? await this.env.KV.get("acc:" + norm(identity.acc), "json") : null;
        const imported = legacy?.uid === identity.uid ? legacy : null;
        if (priorProfile && priorProfile.acc !== identity.acc) return null;
        const collision = await this.st.get(nameKey);
        if (collision && collision !== identity.uid) return null;
        const rec = { ...(imported || {}), ...(priorProfile || {}), uid: identity.uid, acc: identity.acc, edpk: identity.edpk,
            nick: priorProfile?.nick || imported?.nick || identity.nick || identity.acc, bio: priorProfile?.bio ?? imported?.bio ?? identity.bio ?? "",
            service_enabled_at: priorProfile?.service_enabled_at || imported?.service_enabled_at || Date.now() };
        delete rec.vault;
        await this.st.put(uidKey, rec); await this.st.put("chat_uid:" + identity.uid, identity.acc); await this.st.put(nameKey, identity.uid);
        return rec;
    }
    async getChatProfile(uid) { return this.st.get("chat_profile:" + String(uid)); }
    async getChatProfileByName(acc) {
        const uid = await this.st.get("chat_name:" + norm(acc));
        if (uid) return this.getChatProfile(uid);
        const legacy = this.env.KV ? await this.env.KV.get("acc:" + norm(acc), "json") : null;
        return legacy?.uid && legacy.acc ? this.getChatProfile(legacy.uid) : null;
    }
    async getAcc(acc) { return this.getChatProfileByName(acc); }
    async getAccById(uid) {
        uid = String(uid);
        const acc = await this.st.get("chat_uid:" + uid);
        if (acc) return acc;
        if (!this.env.KV) return null;
        const legacyAcc = await this.env.KV.get("id:" + uid), legacy = legacyAcc ? await this.env.KV.get("acc:" + legacyAcc, "json") : null;
        return legacy?.uid === uid && await this.ensureLegacyProfile(legacy) ? legacyAcc : null;
    }
    async putAcc(acc, rec) { return this.saveChatProfile(rec, acc); }
    async ensureLegacyProfile(rec) {
        if (!rec?.uid || !rec.acc) return null;
        const existing = await this.getChatProfile(rec.uid);
        if (existing) return existing;
        const profile = { uid: rec.uid, acc: rec.acc, edpk: rec.edpk, nick: rec.nick || rec.acc, bio: rec.bio || "", service_enabled_at: Date.now() };
        if (await this.st.get("chat_name:" + norm(rec.acc))) return null;
        await this.saveChatProfile(profile);
        return profile;
    }
    async revokeSessions(uid) {
        const rows = await this.st.list({ prefix: "session:" });
        const keys = [...rows].filter(([, v]) => v.uid === uid).map(([k]) => k);
        for (let i = 0; i < keys.length; i += 128) await this.st.delete(keys.slice(i, i + 128));
    }
    async migrateAll() {
        const KV = this.env.KV;
        if (!KV) return null;
        let cursor, moved = 0, had = 0;
        do {
            const page = await KV.list({ prefix: "acc:", cursor });
            for (const key of page.keys) {
                const legacy = await KV.get(key.name, "json");
                if (!legacy?.uid || !legacy.acc || !legacy.edpk || !legacy.vault) continue;
                if (await this.getChatProfile(legacy.uid)) { had++; continue; }
                const profile = { uid: legacy.uid, acc: legacy.acc, edpk: legacy.edpk, nick: legacy.nick || legacy.acc, bio: legacy.bio || "", service_enabled_at: Date.now() };
                if (await this.st.get("chat_name:" + norm(legacy.acc))) continue;
                await this.saveChatProfile(profile); moved++;
            }
            cursor = page.list_complete ? undefined : page.cursor;
        } while (cursor);
        return { moved, had };
    }

    async cfg() { return { ...DEFAULT_CFG, ...((await this.st.get("cfg")) || {}) }; }
    publicCfg() { return { allow_client_register: false, allow_web_register: false, account_managed: true }; }

    // Persistent fixed-window rate limit. Returns the remaining wait in seconds, or zero.
    async hit(key, max, windowSec) {
        const now = Date.now(), k = "rl:" + key;
        let r = await this.st.get(k);
        if (!r || now >= r.exp) r = { n: 0, exp: now + windowSec * 1000 };
        r.n++;
        await this.st.put(k, r);
        if (!(await this.st.getAlarm())) await this.st.setAlarm(now + HOUR);
        return r.n > max ? Math.max(1, Math.ceil((r.exp - now) / 1000)) : 0;
    }

    async chatProfileByName(acc) {
        const index = await this.st.get("chat_name:" + norm(acc));
        return index ? this.getChatProfile(index) : null;
    }
    async saveChatProfile(rec, priorAcc = null) {
        if (priorAcc && priorAcc !== rec.acc) await this.st.delete("chat_name:" + priorAcc);
        await this.st.put("chat_profile:" + rec.uid, rec);
        await this.st.put("chat_uid:" + rec.uid, rec.acc);
        await this.st.put("chat_name:" + norm(rec.acc), rec.uid);
    }
    async removeChatProfile(uid) {
        uid = String(uid);
        const rec = await this.getChatProfile(uid);
        const acc = rec?.acc || await this.st.get("chat_uid:" + uid);
        await this.revokeSessions(uid);
        const [q, friends] = await Promise.all([
            this.st.list({ prefix: `q:${uid}:` }),
            this.st.list({ prefix: "friend:" }),
        ]);
        const keys = [
            "chat_profile:" + uid,
            "chat_uid:" + uid,
            `contacts:${uid}`,
            `contacts_rev:${uid}`,
            ...(acc ? ["chat_name:" + norm(acc)] : []),
            ...q.keys(),
            ...[...friends].filter(([, row]) => row?.from === uid || row?.to === uid).map(([k]) => k),
        ];
        for (let i = 0; i < keys.length; i += 128) await this.st.delete(keys.slice(i, i + 128));
        return !!(rec || acc);
    }
    async accountChallenge(acc) {
        const response = await this.env.ACCOUNT.fetch("https://account.internal/account/api/challenge?acc=" + encodeURIComponent(acc));
        const challenge = await response.json().catch(() => ({}));
        if (!response.ok) return null;
        if (!challenge.found && this.env.KV) {
            const legacy = await this.env.KV.get("acc:" + norm(acc), "json");
            if (legacy?.uid === challenge.uid) challenge.found = true;
        }
        return challenge;
    }
    async confirmAccountProof(acc, nonce, signature) {
        const response = await this.env.ACCOUNT.fetch(new Request("https://account.internal/account/api/auth", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "ocx-account", origin: "https://account.internal" }, body: JSON.stringify({ acc, nonce, signature }) }));
        const result = await response.json().catch(() => ({}));
        return response.ok && result.ok ? result : null;
    }
    async accountBearerChallenge(token, acc) {
        const profileResponse = await this.env.ACCOUNT.fetch("https://account.internal/oauth/userinfo", { headers: { authorization: "Bearer " + token } });
        if (!profileResponse.ok) return null;
        const profile = await profileResponse.json().catch(() => null);
        if (!profile || profile.preferred_username !== acc) return null;
        const challenge = await this.accountChallenge(acc);
        if (!challenge || challenge.uid !== profile.sub) return null;
        return { profile, challenge };
    }

    async checkCard(card, rec, acc) {
        if (!card || card.type !== "oleander-contact" || card.version !== 3 || card.account !== acc || !ACC_RE.test(card.account) ||
            card.uid !== rec?.uid || card.ed25519 !== rec?.edpk || decodedLen(card.ed25519) !== 32 ||
            typeof card.nickname !== "string" || card.nickname.length > 32 || typeof card.bio !== "string" || card.bio.length > 200 ||
            typeof card.sig !== "string" || decodedLen(card.x25519) !== 32) return false;
        const body = Object.fromEntries(["account", "bio", "ed25519", "nickname", "type", "uid", "version", "x25519"].map(k => [k, card[k]]));
        const canonical = "{" + Object.keys(body).sort().map(k => JSON.stringify(k) + ":" + JSON.stringify(body[k])).join(",") + "}";
        try {
            const key = await crypto.subtle.importKey("raw", un64(rec.edpk), { name: "Ed25519" }, false, ["verify"]);
            return crypto.subtle.verify("Ed25519", key, un64(card.sig), enc.encode("ocx-card-v3|" + canonical));
        } catch { return false; }
    }

    // ---------- HTTP：网页注册与管理 ----------
    async http(req) {
        const url = new URL(req.url), p = url.pathname.replace(/\/+$/, "") || "/", ip = req.headers.get("CF-Connecting-IP") || "?";
        const readJson = async () => {
            const t = await req.text();
            if (t.length > 8192) throw new Error("too big");
            return JSON.parse(t);
        };
        if (req.method === "GET" && (p === "/" || p === "/portal")) return page(portalPage(), CSP_ADMIN);
        if (req.method === "GET" && p === "/login") return this.oauthStart(url, url.searchParams.get("activate") === "1");
        if (req.method === "GET" && p === "/auth/callback") return this.oauthCallback(url);
        if (p.startsWith("/portal/api/")) return this.portalApi(req, p, readJson);
        if (req.method === "GET" && (p === "/register" || p === "/account" || p.startsWith("/account/api/"))) {
            const origin = String(this.env.ACCOUNT_PUBLIC_ORIGIN || "").replace(/\/+$/, "");
            return origin ? Response.redirect(new URL(p, origin).toString(), 302) : json({ error: "account_not_configured" }, 503);
        }
        if (p === "/oauth/authorize" && req.method === "GET") return this.portalAuthorize(req);
        if (p === "/oauth/consent" && req.method === "POST") return this.portalConsent(req);
        if (req.method === "GET" && p === "/api/config") return json(this.publicCfg());
        if (req.method === "POST" && p === "/api/register") return json({ ok: false, msg: "账号由 Account 管理；请先注册主账号，再开通聊天功能" }, 410);
        if (p === "/admin" && req.method === "GET") return page(adminPage(), CSP_ADMIN);
        if (p.startsWith("/admin/api/")) return this.admin(req, p, ip, readJson);
        return new Response("not found", { status: 404, headers: SEC_HEADERS });
    }

    async oauthStart(url, activate = false) {
        const clientId = String(this.env.ACCOUNT_OAUTH_CLIENT_ID || "");
        const accountOrigin = String(this.env.ACCOUNT_PUBLIC_ORIGIN || "").replace(/\/+$/, "");
        const publicOrigin = String(this.env.PUBLIC_ORIGIN || "").replace(/\/+$/, "");
        if (!/^[0-9a-f]{32}$/.test(clientId) || !accountOrigin || !publicOrigin)
            return page(portalErrorPage("OAuth 未配置", "管理员尚未配置 ACCOUNT_OAUTH_CLIENT_ID、ACCOUNT_PUBLIC_ORIGIN 或 PUBLIC_ORIGIN。"), CSP_ADMIN, 503);
        const state = [...crypto.getRandomValues(new Uint8Array(32))].map(x => x.toString(16).padStart(2, "0")).join("");
        const verifier = [...crypto.getRandomValues(new Uint8Array(48))].map(x => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"[x % 66]).join("");
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(verifier)));
        const challenge = btoa(String.fromCharCode(...digest)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        await this.st.put("portal_oauth:" + state, { verifier, activate, exp: Date.now() + 600000 });
        if (!(await this.st.getAlarm())) await this.st.setAlarm(Date.now() + HOUR);
        const redirectUri = new URL("/auth/callback", publicOrigin).toString();
        const authorize = new URL("/oauth/authorize", accountOrigin);
        authorize.search = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirectUri, scope: "profile", state, code_challenge: challenge, code_challenge_method: "S256", ...(activate ? { activate: "1" } : {}) });
        return Response.redirect(authorize.toString(), 302);
    }
    async oauthCallback(url) {
        const state = url.searchParams.get("state") || "", code = url.searchParams.get("code") || "";
        if (!/^[0-9a-f]{64}$/.test(state) || !code) return page(portalErrorPage("授权响应无效", "OAuth 授权响应无效或缺少授权码，请重新登录。"), CSP_ADMIN, 400);
        const txKey = "portal_oauth:" + state, tx = await this.st.get(txKey);
        if (tx) await this.st.delete(txKey);
        if (!tx || tx.exp < Date.now()) return page(portalErrorPage("授权已过期", "OAuth 授权会话已过期，请返回重新登录。"), CSP_ADMIN, 400);
        const clientId = String(this.env.ACCOUNT_OAUTH_CLIENT_ID || "");
        const publicOrigin = String(this.env.PUBLIC_ORIGIN || url.origin).replace(/\/+$/, "");
        const form = new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, redirect_uri: new URL("/auth/callback", publicOrigin).toString(), code, code_verifier: tx.verifier });
        const tokenRes = await this.env.ACCOUNT.fetch("https://account.internal/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form });
        const token = await tokenRes.json().catch(() => ({}));
        if (!tokenRes.ok || !/^[a-f0-9]{64}$/.test(token.access_token || "")) return page(portalErrorPage("登录失败", "授权码兑换失败，请返回重试。"), CSP_ADMIN, 502);
        const identityResponse = await this.env.ACCOUNT.fetch("https://account.internal/oauth/userinfo", { headers: { authorization: "Bearer " + token.access_token } });
        if (!identityResponse.ok) return page(portalErrorPage("登录失败", "无法读取 Account 账号资料，请返回重试。"), CSP_ADMIN, 502);
        await identityResponse.json();
        const maxAge = Math.max(60, Math.min(3600, Number(token.expires_in) || 3600));
        const destination = tx.activate ? "/oauth/authorize" : "/portal";
        return new Response(null, { status: 302, headers: { location: destination, "cache-control": "no-store", "set-cookie": `ocx_portal_token=${token.access_token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}` } });
    }
    async portalIdentity(req) {
        const token = /(?:^|;\s*)ocx_portal_token=([a-f0-9]{64})(?:;|$)/.exec(req.headers.get("cookie") || "")?.[1];
        if (!token) return null;
        const response = await this.env.ACCOUNT.fetch("https://account.internal/oauth/userinfo", { headers: { authorization: "Bearer " + token, accept: "application/json" } });
        if (!response.ok) return null;
        const identity = await response.json().catch(() => null);
        if (!identity || !/^[0-9a-f]{16}$/.test(identity.sub || "") || !ACC_RE.test(identity.preferred_username || "")) return null;
        return { token, uid: identity.sub, acc: identity.preferred_username, nick: identity.name || identity.preferred_username, bio: identity.bio || "" };
    }
    async portalAuthorize(req) {
        const identity = await this.portalIdentity(req);
        if (!identity) return Response.redirect(new URL("/login?activate=1", req.url).toString(), 302);
        const active = await this.getChatProfile(identity.uid);
        if (active?.acc === identity.acc) return Response.redirect(new URL("/portal", req.url).toString(), 303);
        const nonce = b64(crypto.getRandomValues(new Uint8Array(32)));
        await this.st.put("portal_activation:" + nonce, { uid: identity.uid, acc: identity.acc, exp: Date.now() + 300000 });
        return new Response(portalAuthorizePage(identity.acc, nonce), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'", "x-frame-options": "DENY" } });
    }
    async portalConsent(req) {
        const identity = await this.portalIdentity(req);
        if (!identity) return Response.redirect(new URL("/login", req.url).toString(), 302);
        const form = await req.formData(), nonce = String(form.get("nonce") || ""), decision = String(form.get("decision") || "");
        const key = "portal_activation:" + nonce, tx = await this.st.get(key);
        if (tx) await this.st.delete(key);
        if (!tx || tx.exp < Date.now() || tx.uid !== identity.uid) return page(portalErrorPage("授权已过期", "开通确认已过期，请返回重新操作。"), CSP_ADMIN, 400);
        if (decision !== "approve") return Response.redirect(new URL("/portal", req.url).toString(), 303);
        const result = await this.accountBearerChallenge(identity.token, identity.acc);
        if (!result) return page(portalErrorPage("服务暂不可用", "无法从 Account 验证身份，请稍后重试。"), CSP_ADMIN, 503);
        if (!await this.activateChatAccount({ ...identity, edpk: result.challenge.edpk })) return page(portalErrorPage("开通失败", "当前账号无法开通 OleanderChatX 功能。"), CSP_ADMIN, 409);
        return Response.redirect(new URL("/portal", req.url).toString(), 303);
    }
    async portalApi(req, path, readJson) {
        if (path === "/portal/api/logout" && req.method === "POST") return json({ ok: true }, 200, { "set-cookie": "ocx_portal_token=; Path=/portal; HttpOnly; Secure; SameSite=Lax; Max-Age=0" });
        const identity = await this.portalIdentity(req);
        if (!identity) return json({ error: "unauthorized" }, 401);
        const rec = await this.getChatProfile(identity.uid);
        if (path === "/portal/api/me" && req.method === "GET") return json({ acc: identity.acc, uid: identity.uid, service_enabled: !!rec, nick: rec?.nick || identity.nick, bio: rec?.bio || identity.bio });
        if (path === "/portal/api/deactivate" && req.method === "POST") {
            let body; try { body = await readJson(); } catch { return json({ error: "bad_request" }, 400); }
            if (body.confirm !== identity.uid) return json({ error: "confirmation_mismatch" }, 400);
            const removed = await this.removeChatProfile(identity.uid);
            return json({ ok: true, service_enabled: false, removed });
        }
        if (path === "/portal/api/profile" && req.method === "POST") {
            let body; try { body = await readJson(); } catch { return json({ error: "bad_request" }, 400); }
            const profile = await this.getChatProfile(identity.uid);
            if (!profile) return json({ error: "service_not_enabled" }, 403);
            const prior = profile.acc;
            profile.nick = String(body.nick ?? profile.nick).trim().slice(0, 32);
            profile.bio = String(body.bio ?? profile.bio).trim().slice(0, 200);
            await this.saveChatProfile(profile, prior);
            return json({ ok: true, nick: profile.nick, bio: profile.bio });
        }
        return json({ error: "not_found" }, 404);
    }

    // 管理员认证：密码来自 Worker secret ADMIN_PASSWORD；登录后发一个 8 小时有效、HMAC 签名的 HttpOnly Cookie。
    async hmac(data) {
        const key = await crypto.subtle.importKey("raw", enc.encode("ocx-admin-v1|" + this.env.ADMIN_PASSWORD),
            { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
        return { key, sign: async (s) => new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(s))) };
    }
    async adminOk(req) {
        const m = /(?:^|;\s*)ocx_admin=(\d+)\.([0-9a-f]{64})/.exec(req.headers.get("cookie") || "");
        if (!m || Number(m[1]) < Date.now()) return false;
        const h = await this.hmac(), sig = Uint8Array.from(m[2].match(/../g), x => parseInt(x, 16));
        return crypto.subtle.verify("HMAC", h.key, sig, enc.encode(m[1]));
    }
    async admin(req, p, ip, readJson) {
        const pw = this.env.ADMIN_PASSWORD;
        if (!pw || String(pw).length < 12) return json({ ok: false, msg: "管理页未启用：未设置 ADMIN_PASSWORD（至少 12 个字符）" }, 503);
        if (req.method === "POST") {
            // 只接受自家页面发出的请求：自定义头 + JSON，浏览器跨站表单提交做不到
            if (req.headers.get("x-requested-with") !== "ocx" || !(req.headers.get("content-type") || "").includes("application/json"))
                return json({ ok: false, msg: "bad request" }, 400);
        }
        if (p === "/admin/api/login" && req.method === "POST") {
            const wait = await this.hit("adm:" + ip, 5, 900);
            if (wait) return json({ ok: false, msg: `尝试次数过多，请 ${wait} 秒后再试` }, 429);
            let m; try { m = await readJson(); } catch { return json({ ok: false, msg: "bad request" }, 400); }
            const h = await this.hmac(), a = await h.sign("pw|" + String(m?.password ?? "")), b = await h.sign("pw|" + pw);
            let diff = 0; for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
            if (diff) return json({ ok: false, msg: "密码错误" }, 401);
            const exp = Date.now() + 8 * HOUR, sig = [...await h.sign(String(exp))].map(x => x.toString(16).padStart(2, "0")).join("");
            return json({ ok: true }, 200, { "set-cookie": `ocx_admin=${exp}.${sig}; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=28800` });
        }
        if (p === "/admin/api/logout" && req.method === "POST")
            return json({ ok: true }, 200, { "set-cookie": "ocx_admin=; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=0" });
        if (!(await this.adminOk(req))) return json({ ok: false, msg: "未登录" }, 401);
        if (p === "/admin/api/config" && req.method === "GET") return json(await this.cfg());
        if (p === "/admin/api/migrate" && req.method === "POST") {
            const r = await this.migrateAll();
            if (!r) return json({ ok: false, msg: "没有 KV 绑定：无需迁移（或已移除）" }, 400);
            return json({ ok: true, ...r });
        }
        if (p === "/admin/api/config" && req.method === "POST") {
            let m; try { m = await readJson(); } catch { return json({ ok: false, msg: "bad request" }, 400); }
            const r = cleanCfg(m || {});
            if (r.err) return json({ ok: false, msg: r.err }, 400);
            await this.st.put("cfg", r.cfg);
            if (!r.cfg.allow_client_login) {
                // 客户端仅通过 WebSocket 使用服务；关闭开关后立即断开已登录客户端。
                for (const ws of this.state.getWebSockets()) {
                    try { ws.close(1008, "客户端登录已关闭"); } catch {}
                }
            }
            return json(await this.cfg());
        }
        return json({ ok: false, msg: "not found" }, 404);
    }

    // ---------- WebSocket ----------
    peers(uid) { return this.state.getWebSockets().filter(w => w.deserializeAttachment()?.uid === uid); }
    async webSocketMessage(ws, raw) {
        const send = o => ws.send(JSON.stringify(o));
        if (typeof raw !== "string" || raw.length > 24000) return send({ t: "err", msg: "too big" });
        let m;
        try { m = JSON.parse(raw); } catch { return send({ t: "err", msg: "bad json" }); }
        try { await this.handle(ws, m, send); } catch (e) { send({ t: "err", msg: "server error" }); }
    }
    webSocketClose(ws) { try { ws.close(1000, "bye"); } catch {} }
    webSocketError(ws) { try { ws.close(1011, "error"); } catch {} }

    async handle(ws, m, send) {
        const a = ws.deserializeAttachment();
        // 客户端在显示注册表单之前先问服务器能不能注册
        if (m.t === "config") return send({ t: "config", ...this.publicCfg(await this.cfg()) });

        // First registration: only public keys and the already-encrypted private vault reach the server.
        if (m.t === "register") {
            if (a?.uid) return send({ t: "err", msg: "already authenticated" });
            return send({ t: "err", code: "account_registration_disabled", web: true, msg: "账号由 Account 管理，请先注册主账号，再开通 OleanderChatX", register_url: "/register" });
        }

        if (m.t === "session_resume") {
            if (!(await this.cfg()).allow_client_login) return send({ t: "err", code: "client_login_disabled", msg: "本服务器已关闭客户端登录" });
            const token = String(m.session ?? ""), session = /^[0-9a-f]{64}$/.test(token) ? await this.st.get("session:" + token) : null;
            if (!session || session.exp < Date.now()) return send({ t: "err", code: "session_expired", msg: "登录会话已过期" });
            let rec = await this.getChatProfile(session.uid);
            if (!rec && this.env.KV) {
                const oldAcc = await this.env.KV.get("id:" + session.uid), legacy = oldAcc ? await this.env.KV.get("acc:" + oldAcc, "json") : null;
                if (legacy?.uid === session.uid) rec = await this.ensureLegacyProfile(legacy);
            }
            if (!rec || rec.acc !== session.acc) return send({ t: "err", code: "session_expired", msg: "OleanderChatX 功能未开通或会话已失效，请重新登录开通" });
            const challenge = await this.accountChallenge(session.acc);
            if (!challenge || challenge.uid !== session.uid || !challenge.vault) return send({ t: "err", code: "session_expired", msg: "Account 登录会话已失效，请重新登录" });
            const vault = challenge.vault, ackMode = Array.isArray(m.caps) && m.caps.includes("ack");
            ws.serializeAttachment({ ip: a?.ip, acc: session.acc, uid: rec.uid, ack: ackMode, session: token });
            send({ t: "ok", id: rec.uid, acc: session.acc, nick: rec.nick || session.acc, bio: rec.bio || "", ack: ackMode, session: token, edpk: challenge.edpk, vault });
            const q = await this.st.list({ prefix: `q:${rec.uid}:` });
            for (const [key, v] of q) if (v.exp > Date.now()) send({ t: "msg", from: v.from, data: v.data, ts: v.ts, mid: v.mid || key.split(":").pop() });
            if (!ackMode) for (let i = 0, keys = [...q.keys()]; i < keys.length; i += 128) await this.st.delete(keys.slice(i, i + 128));
            const requests = await this.st.list({ prefix: "friend:" });
            for (const [key, row] of requests) if (row.to === rec.uid && row.exp > Date.now()) {
                if (row.reply) send({ t: "friend_reply", request_id: key.slice(7), from: row.from, ...row.reply });
                else send({ t: "friend_request", request_id: key.slice(7), from: row.from, card: row.card, data: row.data });
            }
            return;
        }

        // Challenge-response login. The PIN is never sent to the server.
        if (m.t === "auth_start") {
            if (a?.uid) return send({ t: "err", msg: "already authenticated" });
            if (!(await this.cfg()).allow_client_login) return send({ t: "err", code: "client_login_disabled", msg: "本服务器已关闭客户端登录" });
            const cfg = await this.cfg(), wait = await this.hit("login:" + (a?.ip || "?"), cfg.login_max, cfg.login_window);
            if (wait) return send({ t: "err", code: "rate_limited", msg: `尝试登录过于频繁，请 ${wait} 秒后再试` });
            const acc = norm(m.acc);
            if (!ACC_RE.test(acc) || !this.env.ACCOUNT?.fetch) return send({ t: "err", msg: "账号服务暂不可用" });
            try {
                let challenge = await this.accountChallenge(acc);
                if (!challenge?.nonce || !challenge.edpk || !challenge.vault) return send({ t: "err", msg: "无法获取账号验证挑战" });
                let profile = await this.getChatProfile(challenge.uid);
                if (!profile && this.env.KV) {
                    const legacy = await this.env.KV.get("acc:" + acc, "json");
                    if (legacy?.uid === challenge.uid) profile = await this.ensureLegacyProfile(legacy);
                }
                if (!profile || profile.acc !== acc) return send({ t: "err", code: "service_not_enabled", web: true, msg: "请先登录网页并开通 OleanderChatX 功能" });
                ws.serializeAttachment({ ip: a?.ip, pending: true, acc, nonce: challenge.nonce, record: challenge, expires: Date.now() + 60000 });
                send({ t: "challenge", acc, uid: challenge.uid, nonce: challenge.nonce, edpk: challenge.edpk, vault: challenge.vault });
            } catch { send({ t: "err", msg: "账号服务暂不可用" }); }
            return;
        }
        if (m.t === "auth_finish") {
            if (!(await this.cfg()).allow_client_login) return send({ t: "err", code: "client_login_disabled", msg: "本服务器已关闭客户端登录" });
            if (!a?.pending || a.expires < Date.now()) return send({ t: "err", msg: "challenge expired" });
            ws.serializeAttachment({ ip: a.ip });
            const accountAuth = await this.confirmAccountProof(a.acc, a.nonce, m.signature);
            if (!accountAuth || accountAuth.uid !== a.record.uid) return send({ t: "err", msg: "身份验证失败" });
            const identity = { uid: accountAuth.uid, acc: a.acc, edpk: a.record.edpk, nick: a.acc, bio: "" };
            let rec = await this.getChatProfile(identity.uid);
            if (!rec && this.env.KV) {
                const legacy = await this.env.KV.get("acc:" + a.acc, "json");
                if (legacy?.uid === identity.uid) rec = await this.ensureLegacyProfile(legacy);
            }
            if (!rec || rec.acc !== identity.acc) return send({ t: "err", code: "service_not_enabled", web: true, msg: "请先登录网页并开通 OleanderChatX 功能" });
            const ackMode = Array.isArray(m.caps) && m.caps.includes("ack");
            const session = [...crypto.getRandomValues(new Uint8Array(32))].map(x => x.toString(16).padStart(2, "0")).join("");
            await this.st.put("session:" + session, { uid: rec.uid, acc: a.acc, exp: Date.now() + 30 * DAY });
            if (!(await this.state.storage.getAlarm())) await this.state.storage.setAlarm(Date.now() + HOUR);
            ws.serializeAttachment({ ip: a.ip, acc: a.acc, uid: rec.uid, ack: ackMode, session });
            send({ t: "ok", id: rec.uid, acc: a.acc, nick: rec.nick || a.acc, bio: rec.bio || "", ack: ackMode, session });
            const q = await this.st.list({ prefix: `q:${rec.uid}:` });
            for (const [key, v] of q) {
                if (v.exp <= Date.now()) continue;
                send({ t: "msg", from: v.from, data: v.data, ts: v.ts, mid: v.mid || key.split(":").pop() });
            }
            if (!ackMode) {
                const keys = [...q.keys()];
                for (let i = 0; i < keys.length; i += 128) await this.st.delete(keys.slice(i, i + 128));
            }
            const requests = await this.st.list({ prefix: "friend:" });
            for (const [key, row] of requests) if (row.to === rec.uid && row.exp > Date.now()) {
                if (row.reply) send({ t: "friend_reply", request_id: key.slice(7), from: row.from, ...row.reply });
                else send({ t: "friend_request", request_id: key.slice(7), from: row.from, card: row.card, data: row.data });
            }
            return;
        }

        if (m.t === "session_revoke" && a?.session) {
            await this.st.delete("session:" + a.session);
            ws.serializeAttachment({ ip: a.ip });
            return send({ t: "session_revoked" });
        }
        if (!a?.uid) return send({ t: "err", msg: "authenticate first" });

        if (m.t === "vault_update") return send({ t: "err", msg: "加密口令与密钥保险库由 Account 主账号管理，请在 Account 账号页修改" });
        if (m.t === "account_delete") {
            const removed = await this.removeChatProfile(a.uid);
            ws.serializeAttachment({ ip: a.ip });
            send({ t: removed ? "deleted" : "service_not_enabled", scope: "oleander-chat-x" });
            return;
        }
        if (m.t === "contacts_get") {
            return send({ t: "contacts", data: (await this.st.get(`contacts:${a.uid}`)) ?? null, revision: (await this.st.get(`contacts_rev:${a.uid}`)) || 0 });
        }
        if (m.t === "contacts_put") {
            if (m.data == null || JSON.stringify(m.data).length > 64000 || !Number.isSafeInteger(m.revision) || m.revision < 0) return send({ t: "err", msg: "bad contacts payload" });
            const rk = `contacts_rev:${a.uid}`, current = (await this.st.get(rk)) || 0;
            if (m.revision !== current) return send({ t: "contacts", data: (await this.st.get(`contacts:${a.uid}`)) ?? null, revision: current });
            const revision = current + 1; await this.st.put({ [`contacts:${a.uid}`]: m.data, [rk]: revision });
            return send({ t: "contacts", data: m.data, revision });
        }
        if (m.t === "friend_request") {
            const target = String(m.to ?? ""), sender = await this.getAcc(a.acc), recipientAcc = await this.getAccById(target);
            if (!recipientAcc || target === a.uid || !await this.checkCard(m.card, sender, a.acc) || m.data == null || JSON.stringify(m.data).length > 12000)
                return send({ t: "err", msg: "bad friend request" });
            const wait = await this.hit("friend:" + a.uid, 20, 3600);
            if (wait) return send({ t: "err", msg: `好友申请过于频繁，请 ${wait} 秒后再试` });
            const request_id = crypto.randomUUID(), row = { from: a.uid, to: target, card: m.card, data: m.data, exp: Date.now() + 30 * DAY };
            await this.st.put(`friend:${request_id}`, row);
            if (!(await this.st.getAlarm())) await this.st.setAlarm(Date.now() + HOUR);
            const out = { t: "friend_request", request_id, from: a.uid, card: m.card, data: m.data };
            this.peers(target).forEach(p => p.send(JSON.stringify(out)));
            return send({ t: "friend_requested", request_id });
        }
        if (m.t === "friend_reply") {
            const request_id = String(m.request_id ?? ""), row = await this.st.get(`friend:${request_id}`);
            const sender = await this.getAcc(a.acc), accept = m.accept === true;
            if (!row || row.to !== a.uid || typeof m.accept !== "boolean" || !await this.checkCard(m.card, sender, a.acc) ||
                (accept && (m.data == null || JSON.stringify(m.data).length > 12000))) return send({ t: "err", msg: "bad friend reply" });
            row.to = row.from;
            row.from = a.uid;
            row.reply = { accept, card: m.card, data: accept ? m.data : null };
            await this.st.put(`friend:${request_id}`, row);
            const out = { t: "friend_reply", request_id, from: a.uid, ...row.reply };
            this.peers(row.to).forEach(p => p.send(JSON.stringify(out)));
            return send({ t: "friend_replied", request_id });
        }
        if (m.t === "friend_ack") {
            const request_id = String(m.request_id ?? ""), row = await this.st.get(`friend:${request_id}`);
            if (row?.reply && row.to === a.uid) await this.st.delete(`friend:${request_id}`);
            return;
        }

        // Public profile only. No friend list and no contact public-key directory.
        if (m.t === "prof") {
            // 只能读写自己的资料：服务器不提供按账号 / UID 查询别人的目录（也就不能被用来枚举账号）
            if (m.acc !== undefined || m.id !== undefined) return send({ t: "err", msg: "服务器不提供账号查询" });
            const rec = await this.getChatProfile(a.uid);
            if (!rec || rec.acc !== a.acc) return send({ t: "err", msg: "OleanderChatX 功能未开通" });
            const prior = rec.acc;
            if (m.nick !== undefined) rec.nick = String(m.nick).trim().slice(0, 32);
            if (m.bio !== undefined) rec.bio = String(m.bio).trim().slice(0, 200);
            await this.saveChatProfile(rec, prior);
            return send({ t: "prof", acc: a.acc, id: a.uid, nick: rec.nick || a.acc, bio: rec.bio || "" });
        }

        if (m.t === "msg") {
            const to = String(m.to ?? "");
            if (!(await this.getChatProfile(to))) return send({ t: "err", msg: "unknown id" });
            if (m.data == null || JSON.stringify(m.data).length > 8000) return send({ t: "err", msg: "bad data" });
            const ts = Date.now(), mid = crypto.randomUUID().replaceAll("-", "").slice(0, 16);
            const out = JSON.stringify({ t: "msg", from: a.uid, data: m.data, ts, mid });
            const ps = this.peers(to), ackPs = ps.filter(p => p.deserializeAttachment()?.ack);
            // 收件人只有不支持回执的旧客户端在线：和以前一样直接转发，不落盘
            if (ps.length && !ackPs.length) { ps.forEach(p => p.send(out)); return send({ t: "delivered" }); }
            // 其余情况（离线，或在线的客户端支持回执）：先入队，客户端确认收到后才删除，连接恰好断开也不会丢
            const pre = `q:${to}:`;
            const queued = await this.st.list({ prefix: pre, limit: 500 });
            let mine = 0;
            for (const [, v] of queued) if (v.from === a.uid) mine++;
            if (queued.size >= 500 || mine >= 100) {
                if (ps.length) { ps.forEach(p => p.send(out)); return send({ t: "delivered" }); }  // 队列满：在线时尽力直发
                return send({ t: "err", msg: queued.size >= 500 ? "对方离线消息已满" : "你给对方的离线消息已达上限，请等对方上线" });
            }
            await this.st.put(`${pre}${String(ts).padStart(13, "0")}:${mid}`, { from: a.uid, data: m.data, ts, exp: ts + TTL, mid });
            if (!(await this.st.getAlarm())) await this.st.setAlarm(ts + HOUR);
            if (ps.length) { ps.forEach(p => p.send(out)); return send({ t: "delivered" }); }
            return send({ t: "queued" });
        }

        // 客户端确认收到：把这些消息从自己的队列里删掉
        if (m.t === "ack") {
            const ids = new Set((Array.isArray(m.ids) ? m.ids : []).slice(0, 200).map(String));
            if (!ids.size) return;
            const q = await this.st.list({ prefix: `q:${a.uid}:` });
            const dead = [...q.keys()].filter(k => ids.has(k.split(":").pop()));
            for (let i = 0; i < dead.length; i += 128) await this.st.delete(dead.slice(i, i + 128));
            return;
        }

        // Encrypted file relay: online only, no file persistence.
        if (m.t === "file") {
            const to = String(m.to ?? ""), fid = String(m.id ?? ""), k = String(m.k ?? ""), rid = m.rid;
            const kinds = ["hello", "chunk", "end", "cancel", "ack", "nack"];
            if (!to || !/^[0-9a-f]{16}$/.test(fid) || !kinds.includes(k)) return send({ t: "ferr", rid, msg: "bad file frame" });
            if (typeof m.data === "string" && m.data.length > 20000 || JSON.stringify(m).length > 22000)
                return send({ t: "ferr", rid, msg: "file frame too big" });
            if (!(await this.getChatProfile(to))) return send({ t: "ferr", rid, msg: "unknown id" });
            const ps = this.peers(to);
            if (!ps.length) {
                if (k === "hello" || k === "end") return send({ t: "ferr", rid, msg: "对方不在线，文件直传需要双方在线" });
                return;
            }
            const out = JSON.stringify({ t: "file", from: a.uid, id: fid, k,
                name: String(m.name ?? "").slice(0, 200), size: Number(m.size) || 0,
                n: Number(m.n) || 0, digest: String(m.digest ?? "").slice(0, 64),
                kind: ["image", "video", "doc", "file"].includes(m.kind) ? m.kind : "file",
                seq: Number(m.seq) || 0, sum: String(m.sum ?? "").slice(0, 32),
                why: String(m.why ?? "").slice(0, 80), data: typeof m.data === "string" ? m.data : "", ts: Date.now() });
            ps.forEach(p => p.send(out));
            if (k === "hello" || k === "end") send({ t: "fok", rid, id: fid });
            return;
        }
    }

    // 定时清理：过期的离线消息和过期的限速计数
    async alarm() {
        const now = Date.now();
        const [q, rl, friends, challenges, sessions, oauth] = await Promise.all([
            this.st.list({ prefix: "q:" }), this.st.list({ prefix: "rl:" }),
            this.st.list({ prefix: "friend:" }), this.st.list({ prefix: "http_challenge:" }),
            this.st.list({ prefix: "session:" }), this.st.list({ prefix: "portal_oauth:" }),
        ]);
        const dead = [...q].filter(([, v]) => v.exp <= now).map(([k]) => k);
        const deadRl = [...rl].filter(([, v]) => v.exp <= now).map(([k]) => k);
        const deadFriends = [...friends].filter(([, v]) => v.exp <= now).map(([k]) => k);
        const deadChallenges = [...challenges].filter(([, v]) => v.exp <= now).map(([k]) => k);
        const deadSessions = [...sessions].filter(([, v]) => v.exp <= now).map(([k]) => k);
        const deadOauth = [...oauth].filter(([, v]) => v.exp <= now).map(([k]) => k);
        for (const ks of [dead, deadRl, deadFriends, deadChallenges, deadSessions, deadOauth])
            for (let i = 0; i < ks.length; i += 128) await this.st.delete(ks.slice(i, i + 128));
        if (q.size > dead.length || rl.size > deadRl.length || friends.size > deadFriends.length ||
            challenges.size > deadChallenges.length || sessions.size > deadSessions.length || oauth.size > deadOauth.length) await this.st.setAlarm(now + HOUR);
    }
}
