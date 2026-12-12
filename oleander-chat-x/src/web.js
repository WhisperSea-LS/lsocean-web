// 服务端自带的网页：注册页（/register）和管理页（/admin）。
// 注册页在浏览器里本地生成密钥并加密私钥保险库，PIN 和私钥都不会发给服务器，
// 保险库格式与客户端（e2ee.py）完全一致：Argon2id → ChaCha20-Poly1305，AAD = "oleander-vault:2"。

// 浏览器端的密码学库。固定版本；想去掉对第三方 CDN 的依赖，可以把这三个包 npm 安装后随 Worker 一起托管，
// 再把下面的 URL 改成同源路径。
export const LIBS = {
    hashWasm: "https://esm.sh/hash-wasm@4.11.0",
    chacha: "https://esm.sh/@noble/ciphers@1.2.1/chacha",
    ed25519: "https://esm.sh/@noble/curves@1.8.1/ed25519",
};

// 纯函数，依赖通过 lib 注入，所以同一份代码既在浏览器里跑，也能在 Node 里做格式自测。
export const CRYPTO_JS = `
const ARGON = { time_cost: 3, memory_cost: 65536, parallelism: 1, hash_len: 32 };
const b64e = (u8) => { let s = ""; for (const x of u8) s += String.fromCharCode(x); return btoa(s); };
const b64d = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function unlockVault(vault, pin, lib) {
  const kdf = vault.kdf;
  const key = await lib.argon2id({ password: pin, salt: b64d(vault.salt), parallelism: kdf.parallelism,
    iterations: kdf.time_cost, memorySize: kdf.memory_cost, hashLength: kdf.hash_len, outputType: "binary" });
  const aad = new TextEncoder().encode("oleander-vault:2");
  const plain = lib.chacha20poly1305(key, b64d(vault.nonce), aad).decrypt(b64d(vault.ciphertext));
  return JSON.parse(new TextDecoder().decode(plain));
}
async function lockVault(bundle, pin, lib) {
  const kdf = { ...ARGON }, salt = lib.randomBytes(16), nonce = lib.randomBytes(12);
  const key = await lib.argon2id({ password: pin, salt, parallelism: kdf.parallelism,
    iterations: kdf.time_cost, memorySize: kdf.memory_cost, hashLength: kdf.hash_len, outputType: "binary" });
  const aad = new TextEncoder().encode("oleander-vault:2");
  const ciphertext = lib.chacha20poly1305(key, nonce, aad).encrypt(new TextEncoder().encode(JSON.stringify(bundle)));
  return { version: 2, salt: b64e(salt), nonce: b64e(nonce), ciphertext: b64e(ciphertext), kdf };
}
async function buildRegistration(pin, lib) {
  const xsk = lib.randomBytes(32), esk = lib.randomBytes(32);
  const bundle = JSON.stringify({ x_sk: b64e(xsk), ed_sk: b64e(esk) });
  const salt = lib.randomBytes(16), nonce = lib.randomBytes(12);
  const key = await lib.argon2id({ password: pin, salt, parallelism: ARGON.parallelism,
    iterations: ARGON.time_cost, memorySize: ARGON.memory_cost, hashLength: ARGON.hash_len, outputType: "binary" });
  const aad = new TextEncoder().encode("oleander-vault:2");
  const ct = lib.chacha20poly1305(key, nonce, aad).encrypt(new TextEncoder().encode(bundle));
  return { edpk: b64e(lib.ed25519.getPublicKey(esk)),
    vault: { version: 2, salt: b64e(salt), nonce: b64e(nonce), ciphertext: b64e(ct), kdf: { ...ARGON } } };
}
`;

const CSS = `
:root{color-scheme:light;--bg:#f4faf9;--card:#ecf3f2;--surface-high:#dfe8e7;--input-bg:#ffffff;--fg:#161d1e;--mute:#445355;--line:#c4d2d1;--input-line:#708082;--pri:#006a61;--pri-soft:#cde8e4;--on:#ffffff;--on-soft:#00201d;--bad:#ba1a1a;--bad-soft:#ffdad6;--ok:#006a61;--ok-soft:#9cf2e6;--spring:cubic-bezier(.2,.9,.25,1);--std:cubic-bezier(.2,0,0,1)}
:root[data-theme="dark"]{color-scheme:dark;--bg:#0e1415;--card:#161d1e;--surface-high:#252d2f;--input-bg:#1b2324;--fg:#dee4e4;--mute:#9eb0b3;--line:#374547;--input-line:#6c7d80;--pri:#72dbd0;--pri-soft:#2c4340;--on:#003732;--on-soft:#b0f2ea;--bad:#ffb4ab;--bad-soft:#93000a;--ok:#72dbd0;--ok-soft:#144f49}
*{box-sizing:border-box}html{min-height:100%;background:var(--bg)}body{position:relative;min-height:100vh;margin:0;overflow-x:hidden;background:var(--bg);color:var(--fg);font:15px/1.65 "HarmonyOS Sans SC","PingFang SC","Noto Sans SC",system-ui,-apple-system,sans-serif;-webkit-font-smoothing:antialiased}
.aurora{display:none}
main{position:relative;z-index:1;width:min(100%,540px);margin:0 auto;padding:clamp(34px,8vh,72px) 20px 44px}
.brand{display:inline-flex;align-items:center;gap:10px;margin:0 0 18px;padding:6px 14px 6px 10px;border-radius:9999px;background:var(--card);color:var(--mute);font-size:12px;font-weight:700;letter-spacing:.1em;text-transform:uppercase}
.brand .dot{width:8px;height:8px;border-radius:50%;background:var(--pri)}
h1{font-size:clamp(26px,5vw,34px);line-height:1.18;letter-spacing:-.025em;margin:0 0 8px;font-weight:800}h2{font-size:17px;margin:26px 0 10px;font-weight:700}
p.sub{color:var(--mute);margin:0 0 22px;font-size:14.5px}
.card{background:var(--card);border-radius:28px;padding:clamp(24px,5vw,32px)}
label{display:block;font-size:13px;font-weight:600;color:var(--fg);margin:15px 0 6px}
input[type=text],input[type=password],input[type=number]{width:100%;min-height:48px;padding:10px 14px;border:1px solid var(--input-line);border-radius:14px;background:var(--input-bg);color:var(--fg);font:inherit;transition:border-color .16s var(--std),box-shadow .16s var(--std)}
input:focus{outline:0;border-color:var(--pri);box-shadow:0 0 0 3px var(--pri-soft)}
.row{display:flex;gap:12px;align-items:center}.row>*{flex:1;min-width:0}
.chk{display:flex;gap:10px;align-items:flex-start;margin:16px 0 4px;font-size:13.5px;color:var(--mute);cursor:pointer}.chk input{width:17px;height:17px;margin-top:3px;accent-color:var(--pri)}
button{min-height:48px;margin-top:18px;width:100%;padding:12px 20px;border:0;border-radius:9999px;background:var(--pri);color:var(--on);font:inherit;font-weight:650;cursor:pointer;transition:transform .18s var(--spring),border-radius .18s var(--spring),filter .16s var(--std)}
button:hover:not(:disabled){transform:translateY(-1px);filter:brightness(1.06)}
button:active:not(:disabled){transform:translateY(0);border-radius:16px}
button.ghost{background:var(--surface-high);color:var(--fg);font-weight:600}
button.ghost:hover:not(:disabled){background:var(--pri-soft);color:var(--on-soft);filter:none}
button:disabled{opacity:.55;cursor:wait;transform:none}
.msg{margin-top:14px;font-size:13.5px;min-height:1.4em;border-radius:14px}.msg:not(:empty){padding:11px 14px;background:var(--pri-soft);color:var(--on-soft)}.bad:not(:empty){color:var(--bad);background:var(--bad-soft)}.ok:not(:empty){color:var(--on-soft);background:var(--ok-soft)}
.sw{display:flex;justify-content:space-between;align-items:center;gap:14px;padding:14px 0;border-bottom:1px solid var(--line)}
.sw small{display:block;color:var(--mute);font-size:12.5px;margin-top:2px}
.sw input{width:19px;height:19px;flex:none;accent-color:var(--pri);cursor:pointer}
code{background:var(--pri-soft);color:var(--on-soft);border-radius:8px;padding:2px 8px;font-size:.88em;word-break:break-all}
.profile-box{padding:14px 16px;border-radius:16px;background:var(--surface-high);margin-bottom:6px}
.profile-box p{margin:6px 0}
footer{margin-top:22px;text-align:center;font-size:12.5px;color:var(--mute)}footer a{color:var(--pri);text-decoration:none;font-weight:650}footer a:hover{text-decoration:underline}
.theme-toggle{position:fixed;top:16px;right:16px;z-index:20;width:42px;height:42px;min-height:42px;margin:0;padding:0;display:flex;align-items:center;justify-content:center;border:0;border-radius:9999px;background:var(--surface-high);color:var(--fg);cursor:pointer;font-size:16px}
.theme-toggle:hover{transform:translateY(-1px)}
:focus-visible{outline:2px solid var(--pri);outline-offset:3px}
@media(max-width:560px){main{padding:28px 16px 32px}.card{border-radius:24px;padding:20px 18px}.row{flex-direction:column;align-items:stretch}}
@media(prefers-reduced-motion:reduce){*,*:before,*:after{transition:none!important}}
`;

const THEME_SCRIPT = `<script>(function(){var d=document.documentElement,k='ui-theme',m=matchMedia('(prefers-color-scheme: dark)'),saved=null;try{saved=localStorage.getItem(k)}catch(e){}d.setAttribute('data-theme',saved||(m.matches?'dark':'light'));document.addEventListener('DOMContentLoaded',function(){var b=document.createElement('button');b.type='button';b.className='theme-toggle';b.setAttribute('aria-label','切换深浅色');function sync(){var dark=d.getAttribute('data-theme')==='dark';b.textContent=dark?'☀':'☾';b.title=dark?'切换浅色':'切换深色'}b.onclick=function(){var v=d.getAttribute('data-theme')==='dark'?'light':'dark';d.setAttribute('data-theme',v);try{localStorage.setItem(k,v)}catch(e){}sync()};document.body.appendChild(b);sync();m.addEventListener('change',function(e){var s=null;try{s=localStorage.getItem(k)}catch(x){}if(!s){d.setAttribute('data-theme',e.matches?'dark':'light');sync()}})})})();</script>`;

const shell = (title, body) => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${title}</title><style>${CSS}</style>${THEME_SCRIPT}</head><body><div class="aurora" aria-hidden="true"><span></span><span></span></div><main><div class="brand"><span class="dot"></span>LSOCEAN · OLEANDERCHATX</div>${body}</main></body></html>`;

export function registerPage() {
    return shell("注册 · OleanderChatX", `
<h1>OleanderChatX</h1><p class="sub">在网页上注册账号，注册完成后到客户端用同一个账号和口令登录。</p>
<div class="card" id="card">
  <div id="closed" class="msg bad" hidden>本服务器已关闭注册。</div>
  <form id="f" autocomplete="off">
    <label for="acc">账号（3–64 位：字母、数字、点、下划线、短横线）</label>
    <input id="acc" type="text" autocapitalize="none" spellcheck="false" required>
    <label for="pin">加密口令</label>
    <input id="pin" type="password" autocomplete="new-password" required>
    <label for="pin2">再输入一次口令</label>
    <input id="pin2" type="password" autocomplete="new-password" required>
    <label class="chk"><input id="ack" type="checkbox"><span>我明白：口令只在这个浏览器里用来加密私钥，服务器不保存也无法重置，忘记后账号无法找回。</span></label>
    <button id="go" type="submit">注册</button>
    <div id="msg" class="msg" role="status"></div>
  </form>
  <div id="done" hidden>
    <p class="ok"><b>注册成功。</b></p>
    <p>账号：<code id="r-acc"></code><br>UID：<code id="r-uid"></code></p>
    <p class="sub">现在打开 OleanderChatX 客户端，选择「登录」，填入服务器地址、这个账号和刚才的口令。</p>
  </div>
</div>
<footer>私钥在你的浏览器里生成并加密，明文口令和私钥不会发送到服务器。<br>该系统全量开源：<a href="https://github.com/WhisperSea-LS/lsocean-web" target="_blank" rel="noopener noreferrer">github.com/WhisperSea-LS/lsocean-web</a></footer>
<script type="module">
import { argon2id } from "${LIBS.hashWasm}";
import { chacha20poly1305 } from "${LIBS.chacha}";
import { ed25519 } from "${LIBS.ed25519}";
${CRYPTO_JS}
const $ = (id) => document.getElementById(id);
const say = (t, cls = "") => { $("msg").textContent = t; $("msg").className = "msg " + cls; };
fetch("/api/config").then(r => r.json()).then(c => {
  if (!c.allow_web_register) { $("f").hidden = true; $("closed").hidden = false; }
}).catch(() => {});
$("f").addEventListener("submit", async (e) => {
  e.preventDefault();
  const acc = $("acc").value.trim().toLowerCase(), pin = $("pin").value;
  if (!/^[a-z0-9_.-]{3,64}$/.test(acc)) return say("账号须为 3–64 位字母、数字、点、下划线或短横线", "bad");
  if (!pin) return say("口令不能为空", "bad");
  if (pin !== $("pin2").value) return say("两次输入的口令不一致", "bad");
  if (!$("ack").checked) return say("请先勾选确认项", "bad");
  $("go").disabled = true; say("正在本地生成密钥并加密（Argon2id，可能要几秒）…");
  try {
    const lib = { argon2id, chacha20poly1305, ed25519, randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)) };
    const reg = await buildRegistration(pin, lib);
    const r = await fetch("/api/register", { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ acc, ...reg }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.msg || ("注册失败（" + r.status + "）"));
    $("r-acc").textContent = j.acc; $("r-uid").textContent = j.uid;
    $("f").hidden = true; $("done").hidden = false;
  } catch (err) { say(err.message || String(err), "bad"); $("go").disabled = false; }
});
</script>`);
}

export function accountPage() {
    return shell("账号管理 · OleanderChatX", `
<h1>账号管理</h1><p class="sub">登录后可修改资料、口令，或删除账号。</p>
<div class="card">
  <form id="login" autocomplete="off">
    <label for="acc">账号</label><input id="acc" type="text" autocapitalize="none" spellcheck="false" required>
    <label for="pw">加密口令</label><input id="pw" type="password" autocomplete="current-password" required>
    <button id="loginBtn" type="submit">登录</button>
  </form>
  <section id="account" hidden>
    <p>账号：<code id="who"></code>　UID：<code id="uid"></code></p>
    <form id="profile"><label for="nick">昵称</label><input id="nick" type="text" maxlength="64" required>
      <label for="bio">简介</label><input id="bio" type="text" maxlength="280"><button type="submit">保存资料</button></form>
    <form id="password"><h2>更改加密口令</h2>
      <label for="oldpw">当前口令</label><input id="oldpw" type="password" autocomplete="current-password" required>
      <label for="newpw">新口令</label><input id="newpw" type="password" autocomplete="new-password" required>
      <label for="newpw2">再次输入新口令</label><input id="newpw2" type="password" autocomplete="new-password" required>
      <button type="submit">更改口令</button></form>
    <form id="delete"><h2>删除账号</h2><label for="confirm">输入账号确认删除</label>
      <input id="confirm" type="text" autocomplete="off" required><button type="submit">永久删除账号</button></form>
    <button id="logout" class="ghost" type="button">退出登录</button>
  </section><div id="msg" class="msg" role="status"></div>
</div><footer><a href="/register">注册新账号</a><br>该系统全量开源：<a href="https://github.com/WhisperSea-LS/lsocean-web" target="_blank" rel="noopener noreferrer">github.com/WhisperSea-LS/lsocean-web</a></footer>
<script type="module">
import { argon2id } from "${LIBS.hashWasm}";
import { chacha20poly1305 } from "${LIBS.chacha}";
import { ed25519 } from "${LIBS.ed25519}";
${CRYPTO_JS}
const $ = (id) => document.getElementById(id);
const lib = { argon2id, chacha20poly1305, ed25519, randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)) };
const say = (t, cls = "") => { $("msg").textContent = t; $("msg").className = "msg " + cls; };
const api = (path, body) => fetch(path, body === undefined ? { credentials: "same-origin" } : {
  method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "x-requested-with": "ocx-account" }, body: JSON.stringify(body) });
let identity = null;
async function json(r) { const j = await r.json().catch(() => ({})); if (!r.ok || j.ok === false) throw new Error(j.msg || "请求失败"); return j; }
async function showAccount() {
  const r = await api("/account/api/profile"); if (r.status === 401) return false;
  const p = await json(r); identity = { acc: p.acc }; $("login").hidden = true; $("account").hidden = false;
  $("who").textContent = p.acc; $("uid").textContent = p.uid; $("nick").value = p.nick || ""; $("bio").value = p.bio || "";
  return true;
}
$("login").addEventListener("submit", async (e) => {
  e.preventDefault(); const acc = $("acc").value.trim().toLowerCase(), pin = $("pw").value;
  if (!pin) return say("口令不能为空", "bad"); $("loginBtn").disabled = true; say("正在验证身份并解锁保险库…");
  try {
    const c = await json(await fetch("/account/api/challenge?acc=" + encodeURIComponent(acc), { credentials: "same-origin" }));
    const bundle = await unlockVault(c.vault, pin, lib);
    const signature = b64e(ed25519.sign(new TextEncoder().encode("ocx-auth-v1|" + c.acc + "|" + c.nonce), b64d(bundle.ed_sk)));
    await json(await api("/account/api/auth", { acc: c.acc, nonce: c.nonce, signature }));
    identity = { acc: c.acc }; $("pw").value = "";
    if (await showAccount()) say("登录成功。", "ok");
  } catch (err) { say(err.message || "登录失败", "bad"); } finally { $("loginBtn").disabled = false; }
});
$("profile").addEventListener("submit", async (e) => {
  e.preventDefault(); try { const j = await json(await api("/account/api/profile", { nick: $("nick").value, bio: $("bio").value }));
    $("nick").value = j.nick || $("nick").value; $("bio").value = j.bio || $("bio").value; say("资料已保存。", "ok");
  } catch (err) { say(err.message, "bad"); }
});
$("password").addEventListener("submit", async (e) => {
  e.preventDefault(); const oldpw = $("oldpw").value, next = $("newpw").value;
  if (!oldpw || !next) return say("口令不能为空", "bad"); if (next !== $("newpw2").value) return say("两次输入的新口令不一致", "bad");
  try {
    say("正在本地解锁并重新加密…");
    const c = await json(await fetch("/account/api/challenge?acc=" + encodeURIComponent(identity.acc), { credentials: "same-origin" }));
    const bundle = await unlockVault(c.vault, oldpw, lib), vault = await lockVault(bundle, next, lib);
    const edsk = b64d(bundle.ed_sk);
    const signature = b64e(ed25519.sign(new TextEncoder().encode("ocx-vault-update-v1|" + c.acc + "|" + JSON.stringify(vault)), edsk));
    await json(await api("/account/api/vault", { vault, signature }));
    $("oldpw").value = $("newpw").value = $("newpw2").value = ""; say("口令已更改，身份密钥保持不变。", "ok");
  } catch (err) { say(err.message || "更改口令失败", "bad"); }
});
$("delete").addEventListener("submit", async (e) => {
  e.preventDefault(); if ($("confirm").value.trim().toLowerCase() !== identity?.acc) return say("输入的账号不匹配", "bad");
  if (!window.confirm("删除后账号及关联数据无法恢复，确定继续？")) return;
  try { await json(await api("/account/api/delete", { confirm: identity.acc })); identity = null; $("account").hidden = true; $("login").hidden = false; $("login").reset(); say("账号已删除。", "ok"); }
  catch (err) { say(err.message || "删除失败", "bad"); }
});
$("logout").addEventListener("click", async () => { try { await api("/account/api/logout", {}); } finally { identity = null; location.reload(); } });
showAccount().catch(err => say(err.message, "bad"));
</script>`);
}

export function portalAuthorizePage(acc, nonce) {
    const safeAcc = String(acc || "").replace(/[&<>"']/g, "");
    return shell("开通 OleanderChatX", `
<h1>开通 OleanderChatX</h1>
<p class="sub">将为 Account 账号 <code>${safeAcc}</code> 开通独立的聊天资料与好友/消息功能。此操作不会创建、修改或删除 Account 主账号。</p>
<div class="card">
  <form method="post" action="/oauth/consent">
    <input type="hidden" name="nonce" value="${nonce}">
    <button type="submit" name="decision" value="approve">开通功能</button>
    <button type="submit" name="decision" value="deny" class="ghost">取消</button>
  </form>
</div>
<footer><a href="/portal">返回功能管理</a><br>该系统全量开源：<a href="https://github.com/WhisperSea-LS/lsocean-web" target="_blank" rel="noopener noreferrer">github.com/WhisperSea-LS/lsocean-web</a></footer>`);
}

export function portalErrorPage(title, msg) {
    const safeTitle = String(title || "操作失败").replace(/[&<>"']/g, "");
    const safeMsg = String(msg || "请返回重试。").replace(/[&<>"']/g, "");
    return shell(`${safeTitle} · OleanderChatX`, `
<h1>${safeTitle}</h1>
<p class="sub">OleanderChatX 网页门户</p>
<div class="card">
  <div class="msg bad">${safeMsg}</div>
  <a href="/portal" style="display:block;text-decoration:none"><button type="button">返回功能管理</button></a>
</div>
<footer>该系统全量开源：<a href="https://github.com/WhisperSea-LS/lsocean-web" target="_blank" rel="noopener noreferrer">github.com/WhisperSea-LS/lsocean-web</a></footer>`);
}

export function portalPage() {
    return shell("OleanderChatX 功能管理", `
<h1>OleanderChatX</h1><p class="sub">使用 Account 主账号登录后，可单独开通或停用聊天功能。</p>
<div class="card"><p id="status" class="msg">正在检查登录状态…</p><section id="signedOut" hidden><a href="/login">使用 Account 登录</a></section><section id="signedIn" hidden><p>Account 账号：<code id="account"></code></p><p>UID：<code id="uid"></code></p><p>OleanderChatX：<strong id="serviceState"></strong></p><button id="activate" type="button" hidden>开通 OleanderChatX</button><section id="profile" hidden><form id="profileForm"><label for="nick">聊天昵称</label><input id="nick" maxlength="32"><label for="bio">聊天简介</label><input id="bio" maxlength="200"><button type="submit">保存聊天资料</button></form><button id="deactivate" class="ghost" type="button">删除 OleanderChatX 功能</button></section><button id="logout" class="ghost" type="button">退出网页登录</button></section></div>
<footer><a href="/register">Account 账号注册</a><br>该系统全量开源：<a href="https://github.com/WhisperSea-LS/lsocean-web" target="_blank" rel="noopener noreferrer">github.com/WhisperSea-LS/lsocean-web</a></footer>
<script>
const $=id=>document.getElementById(id),say=t=>{$('status').textContent=t};
let currentUid='';
async function load(){try{const r=await fetch('/portal/api/me',{credentials:'same-origin'});if(r.status===401){$('signedOut').hidden=false;$('signedIn').hidden=true;say('请使用 Account 登录。');return}const p=await r.json();currentUid=p.uid;$('signedOut').hidden=true;$('signedIn').hidden=false;$('account').textContent=p.acc;$('uid').textContent=p.uid;$('serviceState').textContent=p.service_enabled?'已开通':'未开通';$('activate').hidden=p.service_enabled;$('activate').onclick=()=>location.href='/login?activate=1';$('profile').hidden=!p.service_enabled;if(p.service_enabled){$('nick').value=p.nick||'';$('bio').value=p.bio||''}say('Account 主账号与 OleanderChatX 功能分别管理。')}catch{say('暂时无法读取登录状态。')}}

$('deactivate').onclick=async()=>{if(!confirm('将删除 OleanderChatX 的聊天资料、联系人、好友关系、离线消息和会话。Account 主账号不会被删除。继续？'))return;const r=await fetch('/portal/api/deactivate',{method:'POST',headers:{'content-type':'application/json','x-requested-with':'ocx-portal'},body:JSON.stringify({confirm:currentUid})});if(!r.ok)return say('删除功能失败，请重试。');await load()};
$('profileForm').onsubmit=async e=>{e.preventDefault();const r=await fetch('/portal/api/profile',{method:'POST',headers:{'content-type':'application/json','x-requested-with':'ocx-portal'},body:JSON.stringify({nick:$('nick').value,bio:$('bio').value})});say(r.ok?'聊天资料已保存。':'保存失败，请重试。')};
$('logout').onclick=async()=>{await fetch('/portal/api/logout',{method:'POST',headers:{'content-type':'application/json','x-requested-with':'ocx-portal'},body:'{}'});location.reload()};load();
</script>`);
}

export function adminPage() {
    return shell("管理 · OleanderChatX", `
<h1>服务器管理</h1><p class="sub">客户端访问与登录限速。</p>
<div class="card">
  <form id="login" hidden>
    <label for="pw">管理员密码</label>
    <input id="pw" type="password" autocomplete="current-password" required>
    <button type="submit">登录</button>
  </form>
  <div id="off" class="msg bad" hidden>管理页未启用：请先用 <code>wrangler secret put ADMIN_PASSWORD</code> 设置管理员密码（至少 12 个字符）。</div>
  <form id="cfg" hidden>
    <div class="sw"><span>允许客户端登录<small>关闭后，客户端聊天连接和注册均不可用；已有客户端连接立即断开。网页账号页仍可登录管理账号，但当前不提供网页聊天</small></span><input id="allow_client_login" type="checkbox"></div>
    <h2>登录尝试限速（按来源 IP）</h2>
    <div class="row"><div><label for="login_max">最多尝试次数</label><input id="login_max" type="number" min="1" max="1000"></div>
    <div><label for="login_window">时间窗口（秒）</label><input id="login_window" type="number" min="10" max="86400"></div></div>
    <button type="submit">保存</button>
    <button type="button" class="ghost" id="out">退出管理</button>
  </form>
  <div id="msg" class="msg" role="status"></div>
</div>
<footer><a href="/register">返回注册页</a><br>该系统全量开源：<a href="https://github.com/WhisperSea-LS/lsocean-web" target="_blank" rel="noopener noreferrer">github.com/WhisperSea-LS/lsocean-web</a></footer>
<script>
const $ = (id) => document.getElementById(id);
const NUM = ["login_max", "login_window"], BOOL = ["allow_client_login"];
const say = (t, cls = "") => { $("msg").textContent = t; $("msg").className = "msg " + cls; };
const api = (path, body) => fetch(path, body === undefined ? {} : { method: "POST",
  headers: { "content-type": "application/json", "x-requested-with": "ocx" }, body: JSON.stringify(body) });
function show(c) {
  $("login").hidden = true; $("off").hidden = true; $("cfg").hidden = false;
  for (const k of BOOL) $(k).checked = !!c[k];
  for (const k of NUM) $(k).value = c[k];
}
async function load() {
  const r = await api("/admin/api/config");
  if (r.status === 503) { $("off").hidden = false; return; }
  if (r.status === 401) { $("login").hidden = false; return; }
  show(await r.json());
}
$("login").addEventListener("submit", async (e) => {
  e.preventDefault(); say("");
  const r = await api("/admin/api/login", { password: $("pw").value }), j = await r.json().catch(() => ({}));
  if (!r.ok) return say(j.msg || "登录失败", "bad");
  $("pw").value = ""; load();
});
$("cfg").addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = {}; for (const k of BOOL) body[k] = $(k).checked; for (const k of NUM) body[k] = Number($(k).value);
  const r = await api("/admin/api/config", body), j = await r.json().catch(() => ({}));
  if (!r.ok) return say(j.msg || "保存失败", "bad");
  show(j); say("已保存，立即生效。", "ok");
});
$("out").addEventListener("click", async () => { await api("/admin/api/logout", {}); location.reload(); });
load();
</script>`);
}