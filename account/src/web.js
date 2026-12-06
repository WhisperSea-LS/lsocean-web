// 服务端自带的网页：注册页（/register）和管理页（/admin）。
// 注册页在浏览器里本地生成密钥并加密私钥保险库，PIN 和私钥都不会发给服务器，
// 保险库格式与客户端（e2ee.py）完全一致：Argon2id → ChaCha20-Poly1305，AAD = "lsocean-vault:2"。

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
  const aad = new TextEncoder().encode("lsocean-vault:2");
  const plain = lib.chacha20poly1305(key, b64d(vault.nonce), aad).decrypt(b64d(vault.ciphertext));
  return JSON.parse(new TextDecoder().decode(plain));
}
async function lockVault(bundle, pin, lib) {
  const kdf = { ...ARGON }, salt = lib.randomBytes(16), nonce = lib.randomBytes(12);
  const key = await lib.argon2id({ password: pin, salt, parallelism: kdf.parallelism,
    iterations: kdf.time_cost, memorySize: kdf.memory_cost, hashLength: kdf.hash_len, outputType: "binary" });
  const aad = new TextEncoder().encode("lsocean-vault:2");
  const ciphertext = lib.chacha20poly1305(key, nonce, aad).encrypt(new TextEncoder().encode(JSON.stringify(bundle)));
  return { version: 2, salt: b64e(salt), nonce: b64e(nonce), ciphertext: b64e(ciphertext), kdf };
}
async function buildRegistration(pin, lib) {
  const xsk = lib.randomBytes(32), esk = lib.randomBytes(32);
  const bundle = JSON.stringify({ x_sk: b64e(xsk), ed_sk: b64e(esk) });
  const salt = lib.randomBytes(16), nonce = lib.randomBytes(12);
  const key = await lib.argon2id({ password: pin, salt, parallelism: ARGON.parallelism,
    iterations: ARGON.time_cost, memorySize: ARGON.memory_cost, hashLength: ARGON.hash_len, outputType: "binary" });
  const aad = new TextEncoder().encode("lsocean-vault:2");
  const ct = lib.chacha20poly1305(key, nonce, aad).encrypt(new TextEncoder().encode(bundle));
  return { edpk: b64e(lib.ed25519.getPublicKey(esk)),
    vault: { version: 2, salt: b64e(salt), nonce: b64e(nonce), ciphertext: b64e(ct), kdf: { ...ARGON } } };
}
`;

export const CSS = `
:root{color-scheme:light;--bg:#eef3fb;--surface:rgba(255,255,255,.68);--surface-solid:rgba(255,255,255,.82);--fg:#1b2740;--mute:#687892;--line:rgba(255,255,255,.72);--input-line:rgba(27,39,64,.14);--pri:#4f6bed;--pri-dark:#435fd8;--pri-soft:rgba(79,107,237,.12);--teal:#12a89a;--teal-soft:rgba(18,168,154,.13);--on:#fff;--bad:#dc5a68;--bad-soft:rgba(220,90,104,.11);--ok:#159a68;--ok-soft:rgba(21,154,104,.12);--shadow:0 18px 52px rgba(28,48,92,.12);--aurora-1:radial-gradient(circle,#9db4ff,#c7d8ff 60%,transparent 72%);--aurora-2:radial-gradient(circle,#8fe3d5,#c9f3ec 60%,transparent 72%);--page-grad:linear-gradient(135deg,#eaf0ff 0%,#f5f9ff 42%,#eaf8f6 100%)}
:root[data-theme="dark"]{color-scheme:dark;--bg:#0a1020;--surface:rgba(22,31,52,.72);--surface-solid:rgba(255,255,255,.06);--fg:#e9effc;--mute:#97a9c9;--line:rgba(255,255,255,.12);--input-line:rgba(255,255,255,.14);--pri:#8fa3ff;--pri-dark:#7188f0;--pri-soft:rgba(143,163,255,.18);--teal:#4fdac2;--teal-soft:rgba(79,218,194,.16);--on:#0d1424;--bad:#f07c8a;--bad-soft:rgba(240,124,138,.14);--ok:#3fc48d;--ok-soft:rgba(63,196,141,.14);--shadow:0 18px 52px rgba(0,0,0,.38);--aurora-1:radial-gradient(circle,#3c4a9c,#25316e 60%,transparent 72%);--aurora-2:radial-gradient(circle,#1d7d7c,#124a55 60%,transparent 72%);--page-grad:linear-gradient(135deg,#0a1226 0%,#101b31 44%,#0a2229 100%)}
*{box-sizing:border-box}html{min-height:100%;background:var(--bg)}body{position:relative;min-height:100vh;margin:0;overflow-x:hidden;background:var(--page-grad);color:var(--fg);font:15px/1.65 system-ui,-apple-system,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
.aurora{position:fixed;inset:0;overflow:hidden;pointer-events:none;z-index:0}
.aurora span{position:absolute;display:block;border-radius:50%;filter:blur(90px);opacity:.55}
.aurora span:first-child{width:520px;height:520px;top:-160px;left:-120px;background:var(--aurora-1)}
.aurora span:last-child{width:480px;height:480px;bottom:-180px;right:-120px;background:var(--aurora-2)}
:root[data-theme="dark"] .aurora span{opacity:.42}
main{position:relative;z-index:1;width:min(100%,520px);margin:0 auto;padding:clamp(34px,8vh,76px) 20px 44px}main:has(#cfg){width:min(100%,860px)}
.brand{display:inline-flex;align-items:center;gap:9px;margin:0 0 18px;color:var(--mute);font-size:11.5px;font-weight:750;letter-spacing:.15em;text-transform:uppercase}
.brand .dot{width:8px;height:8px;border-radius:50%;background:linear-gradient(135deg,var(--pri),var(--teal));box-shadow:0 0 0 4px var(--pri-soft)}
h1{font-size:clamp(28px,5vw,34px);line-height:1.2;letter-spacing:-.035em;margin:0 0 8px;font-weight:760}h2{font-size:17px;line-height:1.35;letter-spacing:-.02em;margin:28px 0 10px}
p{margin:10px 0}.sub{color:var(--mute);margin:0 0 22px;max-width:64ch;font-size:14.5px}
.card{background:var(--surface);-webkit-backdrop-filter:blur(20px) saturate(165%);backdrop-filter:blur(20px) saturate(165%);border:1px solid var(--line);border-radius:22px;padding:clamp(22px,5vw,30px);box-shadow:var(--shadow)}
label{display:block;font-size:13px;font-weight:650;color:var(--fg);margin:16px 0 6px}
input[type=text],input[type=password],input[type=number],textarea{width:100%;min-height:46px;padding:10px 14px;border:1px solid var(--input-line);border-radius:12px;background:var(--surface-solid);color:var(--fg);font:inherit;transition:border-color .18s,box-shadow .18s,background .18s}
input::placeholder,textarea::placeholder{color:var(--mute);opacity:.7}input:focus,textarea:focus{outline:0;border-color:var(--pri);box-shadow:0 0 0 4px var(--pri-soft)}
.row{display:flex;gap:14px;align-items:flex-start}.row>*{flex:1;min-width:0}
.chk{display:flex;gap:11px;align-items:flex-start;margin:18px 0 4px;color:var(--mute);font-size:13px;cursor:pointer}.chk input{width:18px;height:18px;flex:none;margin:3px 0 0;accent-color:var(--pri)}
button{min-height:46px;margin-top:18px;padding:11px 18px;border:1px solid transparent;border-radius:12px;background:linear-gradient(135deg,var(--pri),var(--teal));color:var(--on);font:inherit;font-weight:700;letter-spacing:.01em;cursor:pointer;box-shadow:0 8px 20px var(--pri-soft);transition:transform .16s,box-shadow .16s,filter .16s}
form button[type=submit]{width:100%}button:hover:not(:disabled){transform:translateY(-1px);filter:brightness(1.04);box-shadow:0 12px 24px var(--pri-soft)}button:active:not(:disabled){transform:translateY(0)}button.ghost{background:transparent;color:var(--fg);border-color:var(--input-line);box-shadow:none;font-weight:600}button.ghost:hover:not(:disabled){background:var(--pri-soft);border-color:var(--pri);box-shadow:none}button.danger{background:linear-gradient(135deg,var(--bad),#c44555);color:var(--on)}button:disabled{opacity:.55;cursor:wait;transform:none}
.msg{margin-top:14px;font-size:13.5px;min-height:1.4em;border-radius:11px;transition:all .18s}.msg:not(:empty){padding:10px 13px;background:var(--pri-soft);border:1px solid color-mix(in srgb,var(--pri) 20%,transparent)}.msg.bad:not(:empty){color:var(--bad);background:var(--bad-soft);border-color:color-mix(in srgb,var(--bad) 26%,transparent)}.msg.ok:not(:empty){color:var(--ok);background:var(--ok-soft);border-color:color-mix(in srgb,var(--ok) 26%,transparent)}
.sw{display:flex;justify-content:space-between;align-items:center;gap:16px;padding:14px 0;border-bottom:1px solid var(--input-line)}.sw small{display:block;color:var(--mute);font-size:12.5px;margin-top:2px}.sw input[type=checkbox]{width:19px;height:19px;flex:none;accent-color:var(--pri);cursor:pointer}
.pill{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;font-size:11.5px;font-weight:700;background:var(--teal-soft);color:var(--teal);border:1px solid color-mix(in srgb,var(--teal) 24%,transparent)}
code{display:inline-block;max-width:100%;background:var(--pri-soft);color:var(--pri);border:1px solid color-mix(in srgb,var(--pri) 18%,transparent);border-radius:7px;padding:2px 7px;font-size:.88em;overflow-wrap:anywhere}footer{margin-top:22px;text-align:center;font-size:12.5px;color:var(--mute)}footer a{color:var(--pri);text-decoration:none;font-weight:650}footer a:hover{text-decoration:underline}
#account>p:first-child{padding:13px 15px;background:var(--pri-soft);border:1px solid color-mix(in srgb,var(--pri) 16%,transparent);border-radius:13px;line-height:2}#profile,#password,#delete{padding-top:4px}#password,#delete{margin-top:26px;padding-top:6px;border-top:1px solid var(--input-line)}#logout{width:100%;margin-top:22px}
#done{padding-top:8px}#done .ok{font-size:17px}#clients{margin-top:12px}#clients .sw{align-items:flex-start;overflow-wrap:anywhere}#clients .sw span{min-width:0}#clients .sw button{width:auto;min-width:72px;min-height:38px;margin:0;padding:7px 12px;flex:none}
#clientForm textarea{min-height:100px;resize:vertical}#cfg>button[type=submit]{width:100%}#login{max-width:440px}#cfg>.row{margin-bottom:4px}
.theme-toggle{position:fixed;top:16px;right:16px;z-index:20;width:40px;height:40px;min-height:40px;margin:0;padding:0;display:flex;align-items:center;justify-content:center;border:1px solid var(--line);border-radius:12px;background:var(--surface);color:var(--fg);box-shadow:var(--shadow);-webkit-backdrop-filter:blur(16px);backdrop-filter:blur(16px);cursor:pointer;font-size:16px}.theme-toggle:hover{transform:translateY(-1px)}
:focus-visible{outline:2px solid var(--pri);outline-offset:3px}
@media(max-width:560px){main{padding:30px 16px 32px}.card{border-radius:19px;padding:20px 18px}.row{gap:10px;flex-direction:column}#clients .sw{flex-direction:column}#clients .sw button{width:100%}}
@media(prefers-reduced-motion:reduce){*,*:before,*:after{scroll-behavior:auto!important;transition:none!important}}
`;

export const THEME_SCRIPT = `<script>(function(){var d=document.documentElement,k='ui-theme',m=matchMedia('(prefers-color-scheme: dark)'),saved=null;try{saved=localStorage.getItem(k)}catch(e){}d.setAttribute('data-theme',saved||(m.matches?'dark':'light'));document.addEventListener('DOMContentLoaded',function(){var b=document.createElement('button');b.type='button';b.className='theme-toggle';b.setAttribute('aria-label','切换深浅色');function sync(){var dark=d.getAttribute('data-theme')==='dark';b.textContent=dark?'☀':'☾';b.title=dark?'切换浅色':'切换深色'}b.onclick=function(){var v=d.getAttribute('data-theme')==='dark'?'light':'dark';d.setAttribute('data-theme',v);try{localStorage.setItem(k,v)}catch(e){}sync()};document.body.appendChild(b);sync();m.addEventListener('change',function(e){var s=null;try{s=localStorage.getItem(k)}catch(x){}if(!s){d.setAttribute('data-theme',e.matches?'dark':'light');sync()}})})})();</script>`;
const shell = (title, body) => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><link rel="icon" type="image/png" href="/icon.png">
<title>${title}</title><style>${CSS}</style>${THEME_SCRIPT}</head><body><div class="aurora" aria-hidden="true"><span></span><span></span></div><main><div class="brand"><span class="dot"></span>LSOCEAN · ACCOUNT</div>${body}</main></body></html>`;

export function registerPage() {
    return shell("注册 · LsOceanAccount", `
<h1>LsOceanAccount</h1><p class="sub">在网页上注册账号。</p>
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
    <p class="sub">注册已完成。你可以在本页的账号管理入口登录并维护资料。</p>
  </div>
</div>
<footer>私钥在你的浏览器里生成并加密，明文口令和私钥不会发送到服务器。</footer>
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
    return shell("账号管理 · LsOceanAccount", `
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
      <input id="confirm" type="text" autocomplete="off" required><button type="submit" class="danger">永久删除账号</button></form>
    <button id="logout" class="ghost" type="button">退出登录</button>
  </section><div id="msg" class="msg" role="status"></div>
</div><footer><a href="/register">注册新账号</a></footer>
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
  const next = new URLSearchParams(location.search).get("continue");
  if (next && next.startsWith("/oauth/authorize?") && !next.startsWith("//")) { location.replace(next); return true; }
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

export function adminPage() {
    return shell("管理 · LsOceanAccount", `
<h1>服务器管理</h1><p class="sub">账号注册、登录限速，以及平台级 OAuth 客户端登记。</p>
<div class="card">
  <form id="login">
    <label for="pw">管理员密码</label>
    <input id="pw" type="password" autocomplete="current-password" required>
    <button type="submit">登录</button>
  </form>
  <div id="off" class="msg bad" hidden>管理页未启用：请先用 <code>wrangler secret put ADMIN_PASSWORD</code> 设置管理员密码（至少 12 个字符）。</div>
  <form id="cfg" hidden>
    <div class="sw"><span>允许注册新账号</span><input id="allow_web_register" type="checkbox"></div>
    <h2>登录尝试限速（按来源 IP）</h2>
    <div class="row"><div><label for="login_max">最多尝试次数</label><input id="login_max" type="number" min="1" max="1000"></div>
    <div><label for="login_window">时间窗口（秒）</label><input id="login_window" type="number" min="10" max="86400"></div></div>
    <h2>注册限速（按来源 IP）</h2>
    <div class="row"><div><label for="register_max">最多注册次数</label><input id="register_max" type="number" min="1" max="1000"></div>
    <div><label for="register_window">时间窗口（秒）</label><input id="register_window" type="number" min="10" max="86400"></div></div>
    <button type="submit">保存设置</button>
    <h2>平台 OAuth 客户端</h2>
    <p class="sub">在此登记 development 控制台等平台级客户端。普通用户创建的应用仍由 development 子域管理。</p>
    <div id="clientForm"><label for="clientName">应用名称</label><input id="clientName" type="text" maxlength="80" required>
      <label for="redirects">回调地址（每行一个，必须精确匹配）</label><textarea id="redirects" rows="3" required></textarea>
      <label class="chk"><input id="scopeVault" type="checkbox"><span>允许申请 vault scope（可读取加密保险库密文）</span></label>
      <button id="clientSubmit" type="button">登记平台客户端</button></div><div id="clients"></div>
    <button type="button" class="ghost" id="out">退出管理</button>
  </form>
  <div id="msg" class="msg" role="status"></div>
</div>
<footer><a href="/register">返回注册页</a></footer>
<script>
const $ = (id) => document.getElementById(id);
const NUM = ["login_max", "login_window", "register_max", "register_window"], BOOL = ["allow_web_register"];
const say = (t, cls = "") => { $("msg").textContent = t; $("msg").className = "msg " + cls; };
const api = (path, body) => fetch(path, body === undefined ? {} : { method: body.method || "POST",
  headers: { "content-type": "application/json", "x-requested-with": "ocx" }, body: JSON.stringify(Object.fromEntries(Object.entries(body).filter(([k]) => k !== "method"))) });
function show(c) {
  $("login").hidden = true; $("off").hidden = true; $("cfg").hidden = false;
  for (const k of BOOL) $(k).checked = !!c[k];
  for (const k of NUM) $(k).value = c[k];
}
async function load() {
  const r = await api("/admin/api/config");
  if (r.status === 503) { $("off").hidden = false; return; }
  if (r.status === 401) { $("login").hidden = false; return; }
  show(await r.json()); await loadClients();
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
async function loadClients() {
  const r = await api("/admin/api/clients"), list = await r.json().catch(() => []), box = $("clients"); box.replaceChildren();
  for (const c of list) { const row = document.createElement("div"); row.className = "sw"; const info = document.createElement("span"); info.textContent = c.name + " · " + c.client_id + " · " + c.redirect_uris.join(", ") + " · " + c.allowed_scopes.join(" "); const del = document.createElement("button"); del.type = "button"; del.className = "ghost"; del.textContent = "删除"; del.onclick = async () => { const result = await api("/admin/api/clients", { method: "DELETE", client_id: c.client_id }), data = await result.json().catch(() => ({})); if (!result.ok) return say(data.msg || "删除失败", "bad"); say("平台客户端已删除，相关 OAuth 凭据已撤销。", "ok"); await loadClients(); }; row.append(info, del); box.append(row); }
}
$("clientSubmit").addEventListener("click", async () => {
  const name=$("clientName").value.trim(),redirect_uris=$("redirects").value.split("\\n").map(x=>x.trim()).filter(Boolean),allowed_scopes=$("scopeVault").checked?["profile","vault"]:["profile"];
  const r=await api("/admin/api/clients",{name,redirect_uris,allowed_scopes}),j=await r.json().catch(()=>({}));if(!r.ok)return say(j.msg||"登记失败","bad");
  $("clientName").value="";$("redirects").value="";$("scopeVault").checked=false;say("已登记平台 OAuth 客户端，client_id："+j.client_id,"ok");await loadClients();
});
$("out").addEventListener("click", async () => { await api("/admin/api/logout", {}); location.reload(); });
load().catch(() => { $("login").hidden = false; say("无法连接管理接口，请确认 Worker 已部署且 ADMIN_PASSWORD 已配置。", "bad"); });
</script>`);
}
