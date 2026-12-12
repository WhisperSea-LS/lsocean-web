# OleanderChatX Worker

这是 OleanderChatX Worker 的独立部署版本。Account 是唯一主账号与身份密钥来源；OleanderChatX 只保存以 Account UID 绑定的聊天功能资料和聊天数据。

## 账号与功能边界

客户端继续使用同一 Account 账号名、口令、Ed25519 密钥和既有 WebSocket challenge-response 格式登录。Worker 将 challenge/proof 交给 Account 原有的 `/account/api/challenge`、`/account/api/auth` 接口校验，不在聊天项目创建 Account 主账号。

只有在网页登录门户明确选择“开通 OleanderChatX”后，才会在聊天 DO 创建 `chat_profile:{uid}`。昵称、简介、好友、联系人、会话、离线消息等都属于 OleanderChatX。客户端 `account_delete` 在此解释为删除 OleanderChatX 功能：清理本项目聊天数据与会话，不触碰 Account 主账号或 vault。加密口令和私钥 vault 仍由 Account 管理。网页端 `/portal/api/deactivate` 执行相同的功能停用。

`/register` 和 `/account` 跳转至 Account 主账号页面。根路径提供 OleanderChatX 功能管理；`/login` 仅建立 OAuth 网页身份，`/oauth/authorize` 用于明确确认开通。

## Account 连接配置

1. `wrangler.toml` 的 `ACCOUNT` Service Binding 指向 Account Worker，默认名称为 `account`。
2. 设置 `PUBLIC_ORIGIN`、`ACCOUNT_PUBLIC_ORIGIN` 和 `ACCOUNT_OAUTH_CLIENT_ID`。在 Account 管理页登记 OAuth 客户端，回调为 `{PUBLIC_ORIGIN}/auth/callback`，scope 为 `profile`；聊天 OAuth 客户端的回调 URI 必须精确匹配该 HTTPS 地址。
3. 不需要新增 Account 内部接口或 Oleander 专用 Secret。账号注册、proof 验证、profile/vault 修改与主账号删除继续使用 Account 现有功能。

## 部署

```sh
npx wrangler deploy
```

首次部署时 Wrangler 会提示创建 SQLite Durable Object `Hub` 的 `v1` migration。它保存独立聊天资料、聊天状态与会话；不是 Account 主账号库。旧版仍在 KV 的账号在用户使用同一 UID 登录后，可懒导入为本地聊天资料；不会把 vault 复制到聊天 DO，也不会更改 Account。管理员页面需要设置强密码：

```sh
npx wrangler secret put ADMIN_PASSWORD
```

## 路由

- `/`、`/portal`：OleanderChatX 功能管理与状态。
- `/login`、`/auth/callback`：Account OAuth 网页身份登录，不自动开通聊天。
- `/oauth/authorize`、`/oauth/consent`：确认开通 OleanderChatX 功能。
- `/register`、`/account`：跳转至 Account 主账号注册与管理。
- `/portal/api/deactivate`：删除 OleanderChatX 功能数据，不注销 Account。
- `/admin`：服务端设置。
- WebSocket：兼容旧客户端聊天协议和 challenge 格式。

## 迁移提示

功能停用会清除聊天资料、好友/联系人、离线消息和聊天会话；Account 主账号、口令与 vault 保留。若沿用旧部署的数据，需要迁移旧 Worker 的 DO/KV 数据；新 Worker 的 DO 命名空间不会自动共享旧状态。迁移前先备份，勿直接删除旧 DO 命名空间。
