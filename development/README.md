# LsOcean Development OAuth 客户端注册表

`GET /` 提供用户管理界面。用户通过 Account 的 OAuth 授权码流程（PKCE S256）登录，然后创建并管理自己的 OAuth 客户端。

本项目是一个 Cloudflare Worker API，用于管理用户自有的 OAuth 公开客户端。客户端元数据保存在 `OAuthRegistry` 的 SQLite Durable Object 中。`client_id` 为 32 位小写十六进制字符串，由 Web Crypto 安全随机数生成，创建后不可修改，删除后也不会复用。系统不发放 `client_secret`，通行证必须强制使用授权码流程 + PKCE `S256`。

## 部署与绑定

`wrangler.toml` 声明了 SQLite Durable Object 和 `ACCOUNT` Service Binding。账号项目当前的 `wrangler.toml` 中 Worker 名为 `account`；请先部署该 Worker，再部署本 Worker 及其 `v1` 迁移。如果之后重命名了账号 Worker，需要同步修改 `ACCOUNT` Service Binding。使用 `wrangler secret put INTERNAL_API_SECRET` 配置一个至少 32 字符的随机密钥。

账号 Worker 必须提供 `GET /internal/session`。该接口接收调用方的 `Authorization: Bearer <account-token>`，仅在 token 有效时返回 `200 {"uid":"account-uid"}`，否则返回 `401`。此接口通过 `ACCOUNT` Service Binding 调用；token 校验必须在服务端完成。Development 只保存返回的 UID，作为 `owner_uid`。

### 配置网页控制台登录

将 `PUBLIC_ORIGIN` 设为本 Worker 的精确 HTTPS origin，`ACCOUNT_PUBLIC_ORIGIN` 设为 Account 站点的 HTTPS origin，`ACCOUNT_OAUTH_CLIENT_ID` 设为唯一的随机 32 位小写十六进制 ID。`wrangler.toml` 中已包含当前部署的 origin 和一个生成的 ID；请确认 Account 的主机名与实际部署一致。控制台的回调地址为 `{PUBLIC_ORIGIN}/auth/callback`。

首先打开 Account 站点的 `ACCOUNT_PUBLIC_ORIGIN/admin`，用 Account 的 `ADMIN_PASSWORD` 登录。注册一个平台级 OAuth 客户端，名称为 `Development Console`，回调地址只填一个：`{PUBLIC_ORIGIN}/auth/callback`，scope 选择 `profile`。把返回的 `client_id` 填入 Development 的 `wrangler.toml` 中的 `ACCOUNT_OAUTH_CLIENT_ID`，然后部署 Development。这个控制台客户端由 Account 使用自己的本地管理注册表校验；用户创建的应用则使用 Development 的注册表。Account 还需要在自己的 `wrangler.toml` 中加入以下 Service Binding，用于查询用户客户端：

```toml
[[services]]
binding = "DEVELOPMENT"
service = "lsocean-development"
```

同时用 `wrangler secret put INTERNAL_API_SECRET` 在两个 Worker 上设置相同的 `INTERNAL_API_SECRET`，然后部署 Account。回调地址必须精确匹配，且只授予 `profile`。该系统客户端专用于控制台登录，不能通过用户 API 管理或删除。

浏览器会被重定向到 Account 完成登录和同意。Development 在服务端使用保存的 PKCE verifier 兑换授权码，然后把短效的 Account access token 存入 `Secure`、`HttpOnly`、`SameSite=Lax` 的 Cookie。每次用户 API 请求都会通过 `GET /internal/session` 验证该 token。Development 页面上不会输入 Account 密码。

内部 OAuth 查询接口面向通行证的 Worker 到 Worker 调用，并且也要校验 HMAC，因为仅仅把路径放在 `/internal` 下并不代表它是私有的。请在通行证中将 Development Worker 绑定为名为 `DEVELOPMENT` 的 Service Binding，并使用相同的 `INTERNAL_API_SECRET` 为每个请求签名：

```text
GET /internal/oauth/v1/clients/{client_id}
X-OAuth-Timestamp: <Unix 毫秒时间戳>
X-OAuth-Signature: <小写十六进制 HMAC-SHA256>

签名内容 = "GET\\n" + 精确路径 + "\\n" + 时间戳
```

时间戳允许 30 秒误差。使用共享密钥对 UTF-8 字节计算 HMAC-SHA256。密钥只能保存在两侧的 Worker Secret 中。查询结果不缓存，也不提供 CORS 响应头。

## 普通用户 API

所有路由都需要 `Authorization: Bearer <account-token>`。token 由上面的 Account Service Binding 校验。

| 方法 | 路径 | 操作 |
| --- | --- | --- |
| `GET` | `/api/oauth/apps` | 列出当前调用者的应用 |
| `POST` | `/api/oauth/apps` | 创建应用 |
| `PATCH` | `/api/oauth/apps/{client_id}` | 修改名称、回调地址、scope 或状态 |
| `DELETE` | `/api/oauth/apps/{client_id}` | 永久删除自己拥有的应用 |

创建示例：

```http
POST /api/oauth/apps
Authorization: Bearer ACCOUNT_TOKEN
Content-Type: application/json
```

```json
{
  "name": "Homework",
  "redirect_uris": ["https://homework.example.com/oauth/callback"],
  "allowed_scopes": ["profile"]
}
```

创建成功返回 `201`，包含客户端公开字段以及时间戳。PATCH 可以只传 `name`、`redirect_uris`、`allowed_scopes`、`status` 中的任意子集；`status` 取值为 `active` 或 `disabled`。未传的字段保持原值。回调地址会经过 URL 解析规范化，且必须已经等于其规范形式 `URL.href`；正式环境要求 HTTPS。HTTP 仅允许 `localhost`、`127.0.0.1` 或 `[::1]`。包含用户名、密码或 fragment 的地址会被拒绝。每个应用最多 10 个回调地址。

`profile` 默认启用。`vault` 默认允许申请（变量未设置或设为 `true` 时开启）；将 `OAUTH_VAULT_SCOPE_ENABLED=false` 可全局关闭。该 scope 会暴露加密保险库密文，获授权应用可以复制密文并离线尝试口令，因此只应授权给可信应用，并在开放前完成策略审核。

所有者只能看到自己的记录。查询其他所有者的 ID 会返回 `404`。创建响应包含 `client_id`、`name`、`redirect_uris`、`allowed_scopes`、`status`、`created_at` 和 `updated_at`；管理接口的响应永远不会暴露 `owner_uid`。

## 通行证查询 API

```http
GET /internal/oauth/v1/clients/0123456789abcdef0123456789abcdef
X-OAuth-Timestamp: 1796464065000
X-OAuth-Signature: <HMAC-SHA256 十六进制>
```

成功响应（`200`，`Cache-Control: no-store`）：

```json
{
  "client_id": "0123456789abcdef0123456789abcdef",
  "name": "Homework",
  "redirect_uris": ["https://homework.example.com/oauth/callback"],
  "allowed_scopes": ["profile"],
  "status": "active"
}
```

ID 不存在或已删除时返回 `404 {"error":"not_found"}`。签名无效或时间戳过期时返回 `401 {"error":"unauthorized"}`。绑定或存储故障返回 `5xx`；通行证必须失败关闭。客户端被禁用时返回 `200`，其中 `"status":"disabled"`；通行证应立即拒绝新的授权、consent、授权码兑换、refresh 和 userinfo 请求。客户端被删除时返回 `404`，具有同样的立即撤销效果。每次查询都会对 Durable Object 存储做一次新的强一致读取。

所有 JSON API 错误都使用 `error` 错误码，并附带 `Cache-Control: no-store`。该 API 不启用浏览器 CORS。
