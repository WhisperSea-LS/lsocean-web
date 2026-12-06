# OleanderChatX Worker

这是 OleanderChatX Worker 的独立部署版本。聊天账号直接复用当前 Account Worker 的账号记录和登录密钥，聊天状态仍由本项目自己的 Durable Object 管理。

## 兼容范围

`src/index.js`、`src/web.js` 以原 OleanderChatX Worker 文件为兼容基线。WebSocket 消息格式、Ed25519 challenge-response、客户端会话恢复、联系人、好友、离线消息和文件中继继续兼容。客户端仍用原来的账号名和口令解锁同一份密钥保险库；注册、登录挑战和身份校验由 Account Worker 执行。Worker 只在聊天 DO 缓存公开资料和 UID 映射；资料修改、保险库更新和账号删除都会回写 Account。保险库从 Account 读取后交给兼容客户端，不持久化在聊天 DO。

`/register` 和 `/account` 会跳转到 Account 的注册、账号管理页面。根路径 `/`、`/portal` 及 `/login`、`/auth/callback` 另提供 Account OAuth 网页登录状态页。

## Account 连接配置

1. `wrangler.toml` 的 `ACCOUNT` Service Binding 指向 Account Worker，默认名称为 `account`。
2. 把 `PUBLIC_ORIGIN`、`ACCOUNT_PUBLIC_ORIGIN` 和 OAuth 网页入口使用的 `ACCOUNT_OAUTH_CLIENT_ID` 配成实际值；OAuth 回调地址需在 Account 管理页登记为 `{PUBLIC_ORIGIN}/auth/callback`，scope 为 `profile`。
3. 在 `account/` 和 `oleander-chat-x/` 两个项目中分别设置同一个专用高熵密钥：`npx wrangler secret put OLEANDER_INTERNAL_API_SECRET`。至少 32 字符，不要复用 `INTERNAL_API_SECRET`。Account 用它签名校验聊天 Worker 的注册、登录挑战、账号查询、资料/保险库更新和删除请求。
4. Account Worker 新增了签名保护的 `/internal/oleander/v1/...` 接口；注册、挑战与资料变更都会检查 HMAC，未带有效签名的请求会被拒绝。部署 Account 与聊天 Worker 时，这个 Secret 必须保持一致。

## 部署

```sh
npx wrangler deploy
```

首次部署时 Wrangler 会提示创建 SQLite Durable Object `Hub` 的 `v1` migration。它只保存聊天状态、会话和公开账号资料缓存，不是另一套账号注册库。旧版仍放在 KV 的账号可继续由 `KV` binding 懒迁移；新注册账号写入当前 Account。管理员页面需要设置强密码：

```sh
npx wrangler secret put ADMIN_PASSWORD
```

## 路由

- `/`、`/portal`：当前 Account OAuth 登录入口。
- `/login`、`/auth/callback`：OAuth 授权流程。
- `/register`：跳转至 Account 注册页。
- `/account`：跳转至 Account 账号管理页。
- `/admin`：兼容旧 Worker 的服务端设置。
- WebSocket：兼容旧客户端聊天协议。

## 迁移提示

如需沿用现有 OleanderChatX 部署的数据，必须将 Durable Object 状态迁移到此项目对应的 DO 命名空间，或通过旧有 `KV` binding 读取仍在 KV 中的账号记录。新 Worker 的 DO 实例与旧 Worker 独立；同名 class 不会自动共享 Durable Object 数据。不要在未备份数据前把旧 Worker 的 DO 命名空间直接改绑或删除。
