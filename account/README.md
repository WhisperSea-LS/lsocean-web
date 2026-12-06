# LsOcean Account & Passport

基于 Cloudflare Worker + Durable Object 的账号与 OAuth 2.0 通行证服务。提供网页注册、账号登录和资料管理；第三方应用可以通过 OAuth 授权登录，并在用户同意后读取公开资料。

## 功能

- 网页注册、账号登录、资料修改、加密口令更新和账号删除。
- OAuth 2.0 授权码流程，强制使用 PKCE `S256`。
- 用户登录并明确同意后，客户端可以获取短效 Bearer token。
- `profile` scope 提供 UID、账号名、昵称和简介；经 Development 审核并允许的 `vault` scope 还会返回加密保险库。
- 普通用户 OAuth 应用由独立的 Development Worker 管理；账号后台另行登记平台级客户端（例如 Development 控制台本身）。通行证通过 HMAC-SHA256 查询普通用户应用，并在授权、换码、刷新和 userinfo 时检查其状态。
- `profile` scope 由客户端注册配置决定；`vault` 只有 development 部署显式开放并给客户端授权后才可申请。
- 账号数据保存在 Durable Object SQLite 存储中，不依赖 KV。
- OleanderChatX 通过独立 HMAC Secret 调用账号查询、保险库更新和删除接口，复用相同的 UID、Ed25519 公钥与 vault。

> 此服务实现 OAuth 2.0，不签发 OIDC `id_token`，也不支持 `openid` scope。若应用要求完整 OpenID Connect，请勿把本服务当作 OIDC Provider。

## 部署

项目需要 Cloudflare Workers、Durable Objects（SQLite 后端）和 Wrangler。

```sh
npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put INTERNAL_API_SECRET
npx wrangler secret put OLEANDER_INTERNAL_API_SECRET
npx wrangler deploy
```

`ADMIN_PASSWORD` 至少 12 个字符。`INTERNAL_API_SECRET` 必须是至少 32 字符的随机共享密钥，并与 Development Worker 的 Secret 完全相同。`OLEANDER_INTERNAL_API_SECRET` 使用另一条至少 32 字符的高熵密钥，必须与 `oleander-chat-x` Worker 的同名 Secret 一致，不要与 `INTERNAL_API_SECRET` 复用。`wrangler.toml` 中的 `DEVELOPMENT` Service Binding 指向 `lsocean-development`；若实际 Worker 服务名不同，需同步修改该绑定。部署后访问：

- `/` 或 `/account`：账号登录和管理
- `/register`：注册
- `/admin`：服务器管理和平台级 OAuth 客户端登记；普通用户应用在 Development 子域登记

项目的 Durable Object 绑定和 `v1` SQLite 类迁移已在 `wrangler.toml` 中声明。首次部署时按 Wrangler 提示执行迁移。

## OAuth 客户端注册表连接

普通用户在 Development 子域创建和管理自己的 OAuth 应用；账号 `/admin` 仍负责登记平台级客户端（例如 Development 控制台自身的登录客户端）。Development 控制台登录回调必须登记为 `PUBLIC_ORIGIN` 对应域名下的 `/auth/callback`；将 `/admin` 返回的 `client_id` 配置到 Development 的 `ACCOUNT_OAUTH_CLIENT_ID` 后即可完成接入。两类客户端使用同一 OAuth 流程，并通过来源标记分别检查。通行证通过 `DEVELOPMENT` Service Binding 调用 `GET /internal/oauth/v1/clients/{client_id}`，每次请求都使用 `INTERNAL_API_SECRET` 生成 HMAC-SHA256 签名：

```text
GET\n + exact_pathname + \n + unix_timestamp_ms
```

请求头为 `X-OAuth-Timestamp` 和小写十六进制 `X-OAuth-Signature`。最多允许 30 秒时钟误差，不缓存查询结果。必须通过 `wrangler secret put INTERNAL_API_SECRET` 配置与 Development Worker 相同、至少 32 字符的随机密钥。API 不可用时通行证失败关闭。

客户端必须为 `active`，回调 URI 必须与已登记值精确匹配，scope 必须同时被客户端 `allowed_scopes` 允许。Development 负责校验归属、重定向地址规范化及 `vault` scope 审核。禁用或删除客户端后，通行证在授权、consent、授权码兑换、refresh 和 userinfo 阶段都会重新查询并拒绝该客户端。

## OAuth 接入流程

### 1. 生成并保存 state 与 PKCE 参数

客户端生成高熵随机 `state` 和 `code_verifier`，然后计算：

```text
code_challenge = BASE64URL_NO_PADDING(SHA256(UTF8(code_verifier)))
```

`code_verifier` 长度为 43–128 个字符，只能包含 `A-Z a-z 0-9 . _ ~ -`。`state` 和 verifier 必须保存在客户端自己的会话中，不能依赖回调 URL 传回 verifier。每次授权都要新建二者，并在回调时验证返回的 `state`，防止 CSRF。

### 2. 把浏览器导航到授权地址

将浏览器重定向至通行证站点的 `/oauth/authorize`，携带以下查询参数：

| 参数 | 值 |
| --- | --- |
| `response_type` | 固定为 `code` |
| `client_id` | Development 客户端登记页创建后返回的 ID |
| `redirect_uri` | 已登记的回调地址，必须精确匹配 |
| `scope` | `profile`，或客户端获准的 scope 组合（例如 `profile vault`） |
| `state` | 本次生成的随机 state |
| `code_challenge` | 上一步计算出的 Base64URL SHA-256 摘要 |
| `code_challenge_method` | 固定为 `S256` |

示例（请替换域名、client ID 和回调地址，并对参数做 URL 编码）：

```text
https://account.example.com/oauth/authorize?response_type=code&client_id=YOUR_CLIENT_ID&redirect_uri=https%3A%2F%2Fapp.example.com%2Foauth%2Fcallback&scope=profile&state=RANDOM_STATE&code_challenge=BASE64URL_SHA256_CHALLENGE&code_challenge_method=S256
```

如果用户尚未登录，通行证会引导用户登录，完成后返回授权页面。页面会显示应用名称及将共享的公开资料，只有用户点击“允许”才会返回授权码。

成功回调会收到 `code` 和原始 `state`：

```text
https://app.example.com/oauth/callback?code=...&state=...
```

用户拒绝时会收到 `error=access_denied` 和 `state`。先比较回调中的 `state` 与会话中保存的值；不匹配就终止流程。

### 3. 在服务器端用授权码换 token

授权码只能使用一次，有效期 60 秒。Token endpoint 不开放跨域 CORS；请由应用后端调用它，并从该用户的服务端会话读取 `code_verifier`：

```sh
curl -X POST 'https://account.example.com/oauth/token' \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  --data-urlencode 'grant_type=authorization_code' \
  --data-urlencode 'client_id=YOUR_CLIENT_ID' \
  --data-urlencode 'redirect_uri=https://app.example.com/oauth/callback' \
  --data-urlencode 'code=CALLBACK_CODE' \
  --data-urlencode 'code_verifier=ORIGINAL_CODE_VERIFIER'
```

成功响应：

```json
{
  "access_token": "OPAQUE_BEARER_TOKEN",
  "refresh_token": "OPAQUE_REFRESH_TOKEN",
  "token_type": "Bearer",
  "expires_in": 3600,
  "refresh_token_expires_in": 2592000,
  "scope": "profile"
}
```

验证服务端回调中的 `state` 后再交换 code。不要将 `code_verifier`、access token 或管理密码写进日志或 URL。

Access token 有效期 1 小时；refresh token 有效期 30 天。刷新时也必须由应用后端发起，客户端绑定仍需处于 active：

```sh
curl -X POST 'https://account.example.com/oauth/token' \
  -H 'Content-Type: application/x-www-form-urlencoded' \\
  --data-urlencode 'grant_type=refresh_token' \\
  --data-urlencode 'client_id=YOUR_CLIENT_ID' \\
  --data-urlencode 'refresh_token=OPAQUE_REFRESH_TOKEN'
```

每次成功刷新都会返回新的 access token 和 refresh token，旧 refresh token 立即作废。并发刷新时只应让一个请求使用同一个 refresh token。

### 4. 请求用户资料

```sh
curl 'https://account.example.com/oauth/userinfo' \
  -H 'Authorization: Bearer OPAQUE_BEARER_TOKEN'
```

响应示例：

```json
{
  "sub": "0123456789abcdef",
  "preferred_username": "example_account",
  "name": "显示昵称",
  "bio": "账号简介"
}
```

字段说明：

- `sub`：稳定的账号 UID。
- `preferred_username`：仅持有 `profile` scope 时返回账号名。
- `name`：仅持有 `profile` scope 时返回；未设置昵称则回退为账号名。
- `bio`：仅持有 `profile` scope 时返回；未设置时为空字符串。
- `vault`：仅持有 `vault` scope 时返回加密保险库。它仍是口令加密密文，但获授权应用可复制后离线尝试口令；只对可信应用授权。

Access token 有效期为 1 小时；refresh token 有效期为 30 天并在每次刷新时轮换，旧 refresh token 立即失效。无效或过期的 access token 返回 HTTP `401`。Development 禁用或删除客户端会即时拒绝其 token；用户删除账号后也会清理该账号的 OAuth token 记录。

## 服务发现与端点

服务元数据可从以下地址读取：

```text
GET /.well-known/oauth-authorization-server
```

主要端点：

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/oauth/authorize` | 开始授权并显示用户确认页 |
| `POST` | `/oauth/token` | 使用授权码换 token 或轮换 refresh token |
| `GET` | `/oauth/userinfo` | 按已授权 scope 读取资料，可含 vault 密文 |
| `GET` | `/internal/session` | 验证 Bearer access token 并返回 UID，供 Development Service Binding 调用 |
| `POST` | `/internal/oleander/v1/register` | OleanderChatX 通过 Account 创建账号 |
| `POST` | `/internal/oleander/v1/challenge` | OleanderChatX 为兼容客户端创建账号登录挑战 |
| `GET` | `/internal/oleander/v1/accounts/name/{account}` | OleanderChatX 查询账号公开身份资料 |
| `GET` | `/internal/oleander/v1/accounts/id/{uid}` | OleanderChatX 按 UID 查询账号公开身份资料 |
| `POST` | `/internal/oleander/v1/accounts/id/{uid}/profile` | OleanderChatX 更新账号昵称和简介 |
| `POST` | `/internal/oleander/v1/accounts/id/{uid}/vault` | OleanderChatX 更新已登录账号的加密 vault |
| `DELETE` | `/internal/oleander/v1/accounts/id/{uid}` | OleanderChatX 删除账号及其 OAuth token |
| `GET` | `/.well-known/oauth-authorization-server` | OAuth 服务发现元数据 |

Token 请求使用 `application/x-www-form-urlencoded`。当前支持授权码和 refresh token grant，强制 PKCE `S256`；不支持 client secret、token introspection 或 OIDC ID token。`/internal/session` 接受 `Authorization: Bearer <access_token>`，仅对有效且未过期的 token 返回 `{"uid":"..."}`，无效时返回 `401`，响应不缓存。

OleanderChatX 内部接口使用独立的 `OLEANDER_INTERNAL_API_SECRET`，请求头为 `X-Oleander-Timestamp` 和小写十六进制 `X-Oleander-Signature`，时钟偏差最多 30 秒。GET/DELETE 签名消息为 `METHOD\\nPATH\\nTIMESTAMP`；POST 末尾再附加 `\\nSHA256_HEX(raw_body)`。聊天注册和 challenge 由 Account 内部接口创建；Ed25519 proof 最终仍交给 Account 的账号验证逻辑，因此相同账号名、口令、UID 和密钥可直接用于聊天客户端。账号查询接口只返回公开身份字段；vault 只通过账号 challenge 流程下发。

## 管理设置

`/admin` 可配置是否允许新账号注册，以及登录和注册的 IP 限速。OAuth 客户端由 Development 子域登记和管理。管理页需要通过 Wrangler Secret 配置 `ADMIN_PASSWORD`。
