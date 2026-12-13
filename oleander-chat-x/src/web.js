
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

const LANGUAGE_SCRIPT = `<script>(function(){
var key='lsocean-language', supported=['zh-CN','zh-TW','en']; /*legacy map retained for register/admin screens*/
var dict={
'注册 · LsOceanAccount':['註冊 · LsOceanAccount','Register · LsOceanAccount'],'账号管理 · LsOceanAccount':['帳號管理 · LsOceanAccount','Account management · LsOceanAccount'],'管理 · LsOceanAccount':['管理 · LsOceanAccount','Administration · LsOceanAccount'],
'在网页上注册账号。':['在網頁上註冊帳號。','Register an account on this web page.'],'在网页上注册账号，注册完成后到客户端用同一个账号和口令登录。':['在網頁上註冊帳號，完成後請在用戶端使用相同帳號和口令登入。','Register here, then sign in to the client with the same account and passphrase.'],
'本服务器已关闭注册。':['本伺服器已關閉註冊。','Registration is disabled on this server.'],'账号（3–64 位：字母、数字、点、下划线、短横线）':['帳號（3–64 位：字母、數字、點、底線、連字號）','Account (3–64 characters: letters, numbers, dots, underscores, hyphens)'],'账号':['帳號','Account'],'加密口令':['加密口令','Encryption passphrase'],'再输入一次口令':['再次輸入口令','Enter the passphrase again'],'我明白：口令只在这个浏览器里用来加密私钥，服务器不保存也无法重置，忘记后账号无法找回。':['我了解：口令只在此瀏覽器中用於加密私鑰，伺服器不會保存也無法重設；忘記後帳號將無法找回。','I understand: this passphrase encrypts the private key in this browser only. The server does not store or reset it; losing it means the account cannot be recovered.'],'注册':['註冊','Register'],'注册成功。':['註冊成功。','Registration successful.'],'账号：':['帳號：','Account:'],'注册已完成。你可以在本页的账号管理入口登录并维护资料。':['註冊完成。你可以在本頁的帳號管理入口登入並管理資料。','Registration is complete. Sign in through account management on this page to manage your profile.'],'私钥在你的浏览器里生成并加密，明文口令和私钥不会发送到服务器。':['私鑰會在你的瀏覽器中產生並加密，明文口令和私鑰不會傳送到伺服器。','Your private key is generated and encrypted in this browser. The plaintext passphrase and private key are never sent to the server.'],'账号管理':['帳號管理','Account management'],'登录后可修改资料、口令，或删除账号。':['登入後可修改資料、口令或刪除帳號。','Sign in to update your profile or passphrase, or delete your account.'],'登录':['登入','Sign in'],'昵称':['暱稱','Nickname'],'简介':['簡介','Bio'],'保存资料':['儲存資料','Save profile'],'更改加密口令':['更改加密口令','Change encryption passphrase'],'当前口令':['目前口令','Current passphrase'],'新口令':['新口令','New passphrase'],'再次输入新口令':['再次輸入新口令','Enter the new passphrase again'],'更改口令':['更改口令','Change passphrase'],'删除账号':['刪除帳號','Delete account'],'输入账号确认删除':['輸入帳號以確認刪除','Type the account name to confirm deletion'],'永久删除账号':['永久刪除帳號','Delete account permanently'],'退出登录':['登出','Sign out'],'注册新账号':['註冊新帳號','Register an account'],'服务器管理':['伺服器管理','Server administration'],'账号注册、登录限速，以及平台级 OAuth 客户端登记。':['帳號註冊、登入速率限制，以及平台級 OAuth 用戶端登記。','Account registration, sign-in rate limits, and platform OAuth client registration.'],'管理员密码':['管理員密碼','Administrator password'],'管理页未启用：请先用':['管理頁尚未啟用：請先使用','Admin page is disabled. Set an administrator password with'],'设置管理员密码（至少 12 个字符）。':['設定管理員密碼（至少 12 個字元）。','(at least 12 characters).'],'允许注册新账号':['允許註冊新帳號','Allow new account registration'],'登录尝试限速（按来源 IP）':['登入嘗試速率限制（依來源 IP）','Sign-in rate limit (by source IP)'],'最多尝试次数':['最多嘗試次數','Maximum attempts'],'时间窗口（秒）':['時間範圍（秒）','Time window (seconds)'],'注册限速（按来源 IP）':['註冊速率限制（依來源 IP）','Registration rate limit (by source IP)'],'最多注册次数':['最多註冊次數','Maximum registrations'],'保存设置':['儲存設定','Save settings'],'平台 OAuth 客户端':['平台 OAuth 用戶端','Platform OAuth clients'],'在此登记 development 控制台等平台级客户端。普通用户创建的应用仍由 development 子域管理。':['在此登記 development 控制台等平台級用戶端。一般使用者建立的應用仍由 development 子網域管理。','Register platform clients such as the development console here. Apps created by regular users remain managed on the development subdomain.'],'应用名称':['應用程式名稱','Application name'],'回调地址（每行一个，必须精确匹配）':['回呼網址（每行一個，必須完全相符）','Redirect URI (one per line; must match exactly)'],'允许申请 vault scope（可读取加密保险库密文）':['允許申請 vault scope（可讀取加密保險庫密文）','Allow the vault scope (grants access to encrypted vault ciphertext)'],'登记平台客户端':['登記平台用戶端','Register platform client'],'退出管理':['退出管理','Sign out of administration'],'返回注册页':['返回註冊頁','Back to registration'],'切换深浅色':['切換明暗色','Toggle light/dark theme'],'切换浅色':['切換淺色','Switch to light theme'],'切换深色':['切換深色','Switch to dark theme'],
'账号须为 3–64 位字母、数字、点、下划线或短横线':['帳號須為 3–64 位字母、數字、點、底線或連字號','Account must be 3–64 letters, numbers, dots, underscores, or hyphens'],'口令不能为空':['口令不可為空','Passphrase cannot be empty'],'两次输入的口令不一致':['兩次輸入的口令不一致','Passphrases do not match'],'请先勾选确认项':['請先勾選確認項','Please check the confirmation box first'],'正在本地生成密钥并加密（Argon2id，可能要几秒）…':['正在本機產生金鑰並加密（Argon2id，可能需要幾秒）…','Generating keys and encrypting locally (Argon2id; this may take a few seconds)…'],'注册失败':['註冊失敗','Registration failed'],'请求失败':['請求失敗','Request failed'],'正在验证身份并解锁保险库…':['正在驗證身分並解鎖保險庫…','Verifying identity and unlocking vault…'],'登录成功。':['登入成功。','Signed in successfully.'],'登录失败':['登入失敗','Sign-in failed'],'资料已保存。':['資料已儲存。','Profile saved.'],'两次输入的新口令不一致':['兩次輸入的新口令不一致','The new passphrases do not match'],'正在本地解锁并重新加密…':['正在本機解鎖並重新加密…','Unlocking and re-encrypting locally…'],'口令已更改，身份密钥保持不变。':['口令已更改，身分金鑰維持不變。','Passphrase changed. Identity keys remain unchanged.'],'更改口令失败':['更改口令失敗','Failed to change passphrase'],'输入的账号不匹配':['輸入的帳號不相符','The account name does not match'],'删除后账号及关联数据无法恢复，确定继续？':['刪除後帳號及相關資料將無法復原，確定繼續嗎？','The account and associated data cannot be recovered after deletion. Continue?'],'账号已删除。':['帳號已刪除。','Account deleted.'],'删除失败':['刪除失敗','Deletion failed'],'删除':['刪除','Delete'],'平台客户端已删除，相关 OAuth 凭据已撤销。':['平台用戶端已刪除，相關 OAuth 憑證已撤銷。','Platform client deleted and related OAuth credentials revoked.'],'登记失败':['登記失敗','Registration failed'],'已登记平台 OAuth 客户端，client_id：':['已登記平台 OAuth 用戶端，client_id：','Platform OAuth client registered, client_id:'],'保存失败':['儲存失敗','Save failed'],'已保存，立即生效。':['已儲存並立即生效。','Saved and effective immediately.'],'无法连接管理接口，请确认 Worker 已部署且 ADMIN_PASSWORD 已配置。':['無法連線至管理介面，請確認 Worker 已部署且已設定 ADMIN_PASSWORD。','Could not connect to the admin API. Check that the Worker is deployed and ADMIN_PASSWORD is configured.'],
'开通 OleanderChatX':['啟用 OleanderChatX','Enable OleanderChatX'],'将为 Account 账号':['將為 Account 帳號','Enable features for Account account'],'开通功能':['啟用功能','Enable features'],'取消':['取消','Cancel'],'返回功能管理':['返回功能管理','Back to feature management'],'操作失败':['操作失敗','Operation failed'],'请返回重试。':['請返回重試。','Please go back and try again.'],'OleanderChatX 网页门户':['OleanderChatX 網頁入口','OleanderChatX web portal'],'返回功能管理':['返回功能管理','Back to feature management'],'OleanderChatX 功能管理':['OleanderChatX 功能管理','OleanderChatX feature management'],'使用 Account 主账号登录后，可单独开通或停用聊天功能。':['使用 Account 主帳號登入後，可單獨啟用或停用聊天功能。','Sign in with your Account primary account to enable or disable chat separately.'],'正在检查登录状态…':['正在檢查登入狀態…','Checking sign-in status…'],'使用 Account 登录':['使用 Account 登入','Sign in with Account'],'Account 账号：':['Account 帳號：','Account account:'],'OleanderChatX：':['OleanderChatX：','OleanderChatX:'],'已开通':['已啟用','Enabled'],'未开通':['未啟用','Not enabled'],'聊天昵称':['聊天暱稱','Chat nickname'],'聊天简介':['聊天簡介','Chat bio'],'保存聊天资料':['儲存聊天資料','Save chat profile'],'删除 OleanderChatX 功能':['刪除 OleanderChatX 功能','Remove OleanderChatX features'],'退出网页登录':['登出網頁','Sign out of web portal'],'Account 账号注册':['Account 帳號註冊','Register an Account'],'请使用 Account 登录。':['請使用 Account 登入。','Please sign in with Account.'],'Account 主账号与 OleanderChatX 功能分别管理。':['Account 主帳號與 OleanderChatX 功能分別管理。','The Account primary account and OleanderChatX features are managed separately.'],'暂时无法读取登录状态。':['暫時無法讀取登入狀態。','Unable to load sign-in status right now.'],'将删除 OleanderChatX 的聊天资料、联系人、好友关系、离线消息和会话。Account 主账号不会被删除。继续？':['將刪除 OleanderChatX 的聊天資料、聯絡人、好友關係、離線訊息及會話。Account 主帳號不會被刪除。要繼續嗎？','This will delete OleanderChatX chat profile, contacts, friendships, offline messages, and conversations. Your Account primary account will remain. Continue?'],'删除功能失败，请重试。':['刪除功能失敗，請重試。','Failed to remove features. Please try again.'],'聊天资料已保存。':['聊天資料已儲存。','Chat profile saved.'],'客户端访问与登录限速。':['用戶端存取與登入速率限制。','Client access and sign-in rate limits.'],'允许客户端登录':['允許用戶端登入','Allow client sign-in'],'关闭后，客户端聊天连接和注册均不可用；已有客户端连接立即断开。网页账号页仍可登录管理账号，但当前不提供网页聊天':['關閉後，用戶端聊天連線與註冊都將停用；現有用戶端連線會立即中斷。網頁帳號頁仍可登入管理帳號，但目前不提供網頁聊天','When disabled, client chat connections and registration stop, and existing client connections are dropped. Admin account sign-in remains available on the web account page; web chat is not currently provided.'],'保存':['儲存','Save'],'返回注册页':['返回註冊頁','Back to registration'],'Account 账号':['Account 帳號','Account account'],'平台级 OAuth 客户端登记。':['平台級 OAuth 用戶端登記。','Platform OAuth client registration.']
};
var lang;try{lang=localStorage.getItem(key)}catch(e){}if(!supported.includes(lang)){var nav=(navigator.languages||[navigator.language||''])[0].toLowerCase();lang=nav.startsWith('zh-tw')||nav==='zh-hk'||nav==='zh-mo'?'zh-TW':nav.startsWith('en')?'en':'zh-CN'}
function translate(s){var v=dict[s];return v?(lang==='zh-CN'?s:(v[lang==='zh-TW'?0:1]||s)):s}
function apply(root){if(root.nodeType===3){var n=root;if(!n.__i18nOriginal)n.__i18nOriginal=n.nodeValue;var t=translate(n.__i18nOriginal);if(n.nodeValue!==t)n.nodeValue=t;return}if(root.nodeType!==1&&root.nodeType!==9)return;if(root.nodeType===1&&/^(SCRIPT|STYLE|TEXTAREA|INPUT)$/.test(root.tagName))return;var w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);while(w.nextNode())apply(w.currentNode);if(root.nodeType===1){['placeholder','title','aria-label'].forEach(function(a){var val=root.getAttribute(a);if(val&&!root.hasAttribute('data-i18n-'+a))root.setAttribute('data-i18n-'+a,val);var original=root.getAttribute('data-i18n-'+a);if(original)root.setAttribute(a,translate(original))})}}
document.addEventListener('DOMContentLoaded',function(){var box=document.createElement('label');box.className='language-select';box.style.cssText='position:fixed;top:16px;right:68px;z-index:20;margin:0;background:var(--surface-high);border-radius:9999px;padding:7px 12px;font:13px system-ui';box.innerHTML='<span style="position:absolute;left:-9999px">Language</span><select aria-label="Language" style="border:0;background:transparent;color:var(--fg);font:inherit"><option value="zh-CN">简体中文</option><option value="zh-TW">繁體中文</option><option value="en">English</option></select>';var select=box.querySelector('select');select.value=lang;select.onchange=function(){lang=supported.includes(this.value)?this.value:'zh-CN';try{localStorage.setItem(key,lang)}catch(e){}document.documentElement.lang=lang;apply(document.body)};document.body.appendChild(box);document.documentElement.lang=lang;apply(document.body);new MutationObserver(function(ms){ms.forEach(function(m){if(m.type==='characterData'){if(!m.target.__i18nOriginal)m.target.__i18nOriginal=m.oldValue||m.target.nodeValue;apply(m.target)}else m.addedNodes.forEach(apply)})}).observe(document.body,{subtree:true,childList:true,characterData:true})});
})();</script>`;

const shell = (title, body) => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${title}</title><style>${CSS}</style>${THEME_SCRIPT}${LANGUAGE_SCRIPT}</head><body><div class="aurora" aria-hidden="true"><span></span><span></span></div><main><div class="brand"><span class="dot"></span>LSOCEAN · OLEANDERCHATX</div>${body}</main></body></html>`;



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