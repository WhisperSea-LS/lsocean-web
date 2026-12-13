# LsOcean Web 套件

一套以 **Cloudflare Workers** 为主的 Web 项目组合：账号通行证（OAuth 2.0 身份中心）、OAuth 客户端注册表（开发者控制台）、作业提交系统、OleanderChatX 聊天 Worker 及 Flutter Web 客户端，以及独立的静态有声书页面。业务 Worker 通过 Service Binding 和 OAuth 授权码流程（PKCE `S256`）连接账号服务，数据分别保存在 Durable Objects（SQLite）与 KV 中。

## 目录组成

| 目录 | 角色 | 技术栈 | 建议域名（示例） |
| --- | --- | --- | --- |
| [`account/`](account/) | **账号通行证**：网页注册、登录、资料管理、OAuth 2.0 授权服务器 | Worker + Durable Object `Hub`（SQLite） | `https://account.lsocean.us.ci` |
| [`development/`](development/) | **OAuth 应用管理控制台**：用户登录后创建、修改、禁用/删除自己的 OAuth 客户端 | Worker + Durable Object `OAuthRegistry`（SQLite） | `https://development.lsocean.us.ci` |
| [`homework/`](homework/) | **作业提交系统**：学生绑定班级/姓名/学号后提交作业，支持小组、截止时间、补交凭证与多种对象存储 | Worker + KV `GROUP_KV` + Durable Object `GroupDO` | `https://homework.lsocean.us.ci` |
| [`oleander-chat-x/`](oleander-chat-x/) | **OleanderChatX Worker**：兼容旧聊天协议；Account 主账号下单独开通聊天功能 | Worker + Durable Object `Hub`（SQLite） | 自行配置 |
| [`chat/`](chat/) | **OleanderChatX Flutter Web 客户端**：纯静态资源，Flutter Web 构建产物 | Cloudflare Workers Static Assets | 与 oleander-chat-x Worker 配合使用，或单独绑定子域 |
| [`audio-novel/`](audio-novel/) | 静态有声书页面与 MP3 章节 | Cloudflare Workers Static Assets | `https://audio.novel.lsocean.us.ci` |
| [`www/`](www/) | LsOcean 品牌首页：根域名永久跳转，www 提供首页 | Worker + Workers Static Assets | `https://www.lsocean.us.ci`（`https://lsocean.us.ci` 跳转至此） |

接入 Account 的业务 Worker 共享一套身份体系：

- **account** 是唯一签发登录身份的地方。它保存账号、Ed25519 身份公钥、加密保险库（vault）和 OAuth token。
- **development** 是普通用户登记 OAuth 应用的地方；它通过 Service Binding `ACCOUNT` 调用 account 的 `/internal/session` 校验会话。
- **account** 反过来通过 Service Binding `DEVELOPMENT` 查询普通用户 OAuth 客户端的配置（回调地址、scope、启用状态），查询请求使用共享密钥 `INTERNAL_API_SECRET` 做 HMAC-SHA256 签名。
- **homework** 作为 OAuth 客户端接入 account：后台配置 Issuer URL 与 Client ID，学生在浏览器完成授权后，Worker 在服务端兑换 token 并读取 `profile`。
- **oleander-chat-x** 通过 Account Service Binding 使用现有的 Ed25519 challenge-response 校验主账号；用户明确开通后，聊天资料与聊天状态单独保存在它自己的 Durable Object。停用聊天功能不会注销 Account 主账号。

## 整体架构

```text
                          ┌──────────────────────────────────────────┐
                          │                account                   │
                          │  账号通行证 / OAuth 2.0 授权服务器        │
                          │  DO: Hub（账号、token、OAuth 事务）       │
                          │  入口: /  /register  /admin  /oauth/*    │
                          └───────┬───────────────────────┬──────────┘
                                  │                       │
               Service Binding    │                       │  OAuth 2.0 授权码
               DEVELOPMENT        │                       │  + PKCE S256（HTTPS）
               (HMAC-SHA256)      │                       │
                                  ▼                       ▼
        ┌─────────────────────────────────┐    ┌───────────────────────┐
        │           development           │    │       homework        │
        │  OAuth 客户端注册表 / 控制台     │    │      作业提交系统      │
        │  DO: OAuthRegistry              │    │  KV: GROUP_KV         │
        │  入口: /  /login  /api/oauth/*  │    │  DO: GroupDO          │
        └─────────────────────────────────┘    │  入口: /  /admin/*    │
                  ▲                            └───────────────────────┘
                  │ Service Binding ACCOUNT
                  └──── 校验会话（GET /internal/session）
```

关键约定：

1. **所有登录都是 OAuth**：homework 不保存密码，只通过 token 换取稳定的账号 UID，再用 UID 关联自己这边的班级、姓名、学号。
2. **客户端不含 client_secret**：全部使用公开客户端 + 授权码 + PKCE `S256`。
3. **scope 由客户端注册配置决定**：`profile` 返回 UID、账号名、昵称、简介；Development 当前配置 `OAUTH_VAULT_SCOPE_ENABLED=true`，因此 `vault` 默认允许客户端申请。该 scope 会返回加密保险库密文，只应在充分审核后授予可信应用；设置为 `false` 可全局关闭。
4. **失败关闭**：Development 不可用时，account 拒绝涉及普通用户 OAuth 客户端的请求；homework 在 OAuth 配置缺失时拒绝登录，而不是降级放行。

## 通用国际化（i18n）约定

适用于当前可修改的网页页面。语言代码统一使用 `zh-CN`（简体中文）、`zh-TW`（繁体中文）和 `en`（英语）。

- 首次访问且尚无用户语言选择时，可检测浏览器语言：繁体中文（`zh-TW`）选择 `zh-TW`，英语选择 `en`，其他语言均选择 `zh-CN`。
- 缺少、非法或不支持的 locale，以及当前语言资源中缺失的文案 key，都回退到 `zh-CN` 对应内容。
- 用户主动选择的语言保存在当前站点的 `localStorage`，键名为 `lsocean-language`。各站点独立域名，因此各自的 `localStorage` 相互隔离，不跨域同步语言选择。
- 此约定的可实施范围是可修改的网页页面。`chat/` 的 chat/public 当前只有 Flutter 编译产物；若要改其界面文案或国际化行为，须在上游 Flutter 源码维护 ARB 资源并重新构建。不要直接修改编译文件。

## 目录结构

```text
new_web/
├── README.md                # 本文件：总览与部署
├── icon.png                 # 各站点使用的统一 PNG 图标源文件
├── account/
│   ├── README.md            # 通行证完整文档（OAuth 流程、端点、管理）
│   ├── wrangler.toml        # Worker 名 account；DO 绑定 DO / Hub；DEVELOPMENT Service Binding
│   └── src/
│       ├── index.js         # 路由、账号/Durable Object 逻辑、OAuth 服务器
│       └── web.js           # 注册页 / 账号页 / 管理页 HTML 与前端脚本
├── development/
│   ├── README.md            # 客户端控制台完整文档
│   ├── wrangler.toml        # Worker 名 lsocean-development；DO 绑定 OAUTH_REGISTRY；ACCOUNT Service Binding
│   └── src/
│       ├── index.js         # 控制台 API、OAuth 登录流、内部查询 API
│       └── web.js           # 控制台前端
├── homework/
│   ├── README.md            # 作业系统完整文档（学生/管理员/存储/FAQ）
│   ├── wrangler.toml        # Worker 名 lsocean-homework；KV + DO 绑定
│   └── worker.js            # 单文件 Worker：页面、OAuth、上传、对象存储、后台
├── oleander-chat-x/
│   ├── README.md            # 聊天 Worker 部署与 Account OAuth 接入说明
│   ├── wrangler.toml        # Worker、Hub DO 与 Account Service Binding
│   └── src/                 # 兼容 Worker、OAuth 网页入口
├── chat/
│   ├── wrangler.jsonc       # 纯静态资源托管，无 Worker 逻辑
│   └── public/              # Flutter Web 构建产物（main.dart.js、manifest.json、icons/、splash/ 等）
├── audio-novel/
│   ├── README.md            # 有声书页面配置与部署说明
│   ├── wrangler.jsonc       # Workers Static Assets 配置
│   └── public/              # 播放页面与 MP3 章节
└── www/                     # LsOcean 总入口
    ├── wrangler.jsonc       # 根域名跳转与 www 自定义域
    ├── worker.js            # lsocean.us.ci → www.lsocean.us.ci
    └── public/              # 首页与统一图标
```

## 前置条件

- 一个 **Cloudflare 账号**，Worker 需要启用 **Durable Objects（SQLite 后端）**。account 与 development 各需要一个 SQLite Durable Object 类；homework 也需要一个 SQLite Durable Object。
- 本地安装 **Node.js 20 LTS 或更新版本**（含 npm / npx）。
- 三个可用的 **HTTPS 域名**（推荐在 Cloudflare 控制台为每个 Worker 绑定 Custom Domain）。若使用 `*.workers.dev` 子域，请把后文的 origin 变量改成实际地址。
- 所有命令都在对应子目录执行，使用 `npx wrangler`，不需要预装 wrangler，也不存在 `package.json`。

示例中使用的域名是：

| 服务 | 域名 |
| --- | --- |
| account | `https://account.lsocean.us.ci` |
| development | `https://development.lsocean.us.ci` |
| homework | `https://homework.lsocean.us.ci` |
| www 首页 | `https://www.lsocean.us.ci`（根域名永久跳转至此） |
| 小说站 | `https://novel.lsocean.us.ci` |
| 有声书 | `https://audio.novel.lsocean.us.ci` |

如果换成自己的域名，务必**同时修改** development 的 `[vars]` 与 account、Development 控制台里登记的回调地址，三处必须逐字一致。

---

## 部署（按顺序执行）

> 三个服务存在**循环 Service Binding**：account 的 `wrangler.toml` 指向 `lsocean-development`，development 的 `wrangler.toml` 指向 `account`。Cloudflare 在上传时会校验 Service Binding 的目标 Worker 是否存在，所以首次部署需要先临时去掉其中一条绑定，最后再补回。

### 步骤 0：登录 Cloudflare

```sh
npx wrangler login
```

浏览器会打开授权页，确认后本地凭据即可使用。

### 步骤 1：部署 account（账号通行证）

```sh
cd account

# 首次部署：先临时注释 wrangler.toml 末尾的
#   [[services]]
#   binding = "DEVELOPMENT"
#   service = "lsocean-development"
# 这一段，否则此时目标 Worker 还不存在，部署会被拒绝。
npx wrangler deploy
```

首次部署会提示创建 `v1` SQLite 迁移（`Hub`），按提示确认。然后设置两个 Secret：

```sh
npx wrangler secret put ADMIN_PASSWORD     # 至少 12 个字符；用于 /admin 登录
npx wrangler secret put INTERNAL_API_SECRET  # 至少 32 个字符的高熵随机串；与 development 的 Secret 必须相同
```

Secret 上传后立即生效，不需要重新部署。随后：

1. 在 Cloudflare 控制台给 `account` Worker 绑定域名（示例 `account.lsocean.us.ci`）。
2. 打开 `https://account.lsocean.us.ci/admin`，用 `ADMIN_PASSWORD` 登录。
3. 确认「网页注册」开关允许学生注册；按需设置登录/注册限速。
4. 登记**平台级 OAuth 客户端** `Development Console`：
   - 回调地址：`https://development.lsocean.us.ci/auth/callback`（必须是 development 的最终域名 + `/auth/callback`）
   - scope：`profile`
   - 保存后复制返回的 `client_id`（32 位小写十六进制）。

### 步骤 2：部署 development（OAuth 控制台）

打开 `development/wrangler.toml`，确认以下变量：

```toml
[vars]
OAUTH_VAULT_SCOPE_ENABLED = "true"                    # 默认开启；需要 vault scope
PUBLIC_ORIGIN = "https://development.lsocean.us.ci"    # 本 Worker 的最终 HTTPS origin
ACCOUNT_PUBLIC_ORIGIN = "https://account.lsocean.us.ci" # Account 的最终 HTTPS origin
ACCOUNT_OAUTH_CLIENT_ID = "2acff6a389f94df79f9341af38902d10"  # 填步骤 1 拿到的 client_id
```

其中 `ACCOUNT_OAUTH_CLIENT_ID` 必须与 Account `/admin` 里 `Development Console` 客户端的 ID 一致；如果重新登记过，请替换为新值。然后：

```sh
cd development
npx wrangler deploy
npx wrangler secret put INTERNAL_API_SECRET   # 与 account 上的值完全相同
```

首次部署同样会提示创建 `v1` SQLite 迁移（`OAuthRegistry`）。部署后将域名绑定到 `development` Worker。

**现在回到 account，恢复 `DEVELOPMENT` Service Binding 并重新部署**，让普通用户 OAuth 客户端的查询生效：

```sh
cd account
# 取消注释 [[services]] 段
npx wrangler deploy
```

### 步骤 3：部署 homework（作业提交系统）

1. 创建作业系统自己的 KV Namespace：

   ```sh
   cd homework
   npx wrangler kv namespace create GROUP_KV
   ```

   把命令返回的 `id` 填入 `wrangler.toml` 的 `[[kv_namespaces]]`（当前已有 `09d937de31db42cf9a3fee35a0104c00`，若该 Namespace 属于当前账号可直接沿用，否则替换）。**不要跨项目复用 KV ID。**

2. 部署：

   ```sh
   npx wrangler deploy
   npx wrangler secret put ADMIN_PASS      # /admin 的 Basic Auth 密码，务必使用强密码
   npx wrangler secret put UPLOAD_SECRET   # 签署 OAuth 会话与上传凭证的独立高熵随机值
   ```

   `UPLOAD_SECRET` 未设置时会回退使用 `ADMIN_PASS`，生产环境建议分设。部署会创建 `GroupDO` 的 `v1` 迁移。

3. 给 `lsocean-homework` 绑定域名（示例 `homework.lsocean.us.ci`）。

4. 在 Account `/admin` 登记作业系统的 OAuth 客户端：

   - 名称：例如「班级作业提交系统」
   - 回调地址：`https://homework.lsocean.us.ci/oauth/callback`（与部署域名**逐字精确匹配**）
   - scope：`profile`
   - 复制 `client_id`。

5. 打开 `https://homework.lsocean.us.ci/admin`（Basic Auth 用户名默认 `admin`，密码为 `ADMIN_PASS`），进入 **提交设置 / `/admin/config`**，填写：

   - **OAuth 通行证 Issuer URL**：`https://account.lsocean.us.ci`（站点根地址，不要带 `/oauth/authorize`）
   - **OAuth Client ID**：步骤 4 复制的 ID
   - **班级名单**：每行一个班级名称，必须与学生绑定时填写的逐字一致
   - **提交方式 / 提交类型 / 组人数限制**：按课程要求设置。

6. 打开 **`/admin/storage`** 配置文件存储（S3 兼容、Backblaze B2 或 WebDAV），保存后点击「测试连接」。存储凭证保存在作业系统 KV 中。

### 步骤 4：端到端验证

按顺序走一遍，确认整条链路：

1. 打开 Account `/register`，注册一个测试账号并登录。
2. 打开 Development 控制台 `/`，点击「使用 Account 登录」→ 应跳转 Account 完成授权 → 回到控制台能看到自己的应用列表。
3. 在控制台创建一个测试 OAuth 应用（回调地址用本地或测试地址），确认能得到 `client_id`、能修改/禁用/删除。
4. 打开作业系统首页，点击「登录 / 注册并授权」→ 在 Account 授权 `profile` → 回到作业系统绑定班级、姓名、学号 → 进入提交页面。
5. 在后台设置截止时间、生成一张一次性补交凭证，验证截止后的提交限制。
6. 用 Account `/admin` 关闭注册，确认 `/register` 不再可用（验证管理配置生效）。

### Vault scope 开关

`vault` 默认允许 OAuth 客户端申请。该 scope 会向应用提供加密保险库密文；获授权应用可以复制密文并离线尝试口令，只应授权给可信应用。

- 在 Development 控制台创建或修改客户端时，按需选择 `vault`，并只向用户确认可信的应用开放。
- 若需全局关闭，在 `development/wrangler.toml` 将 `OAUTH_VAULT_SCOPE_ENABLED` 设为 `"false"` 并重新部署。
- account 会实时校验客户端登记的 scope 和状态；客户端被禁用或删除后，相关请求会被拒绝。

---

## 配置速查表

### Secrets（`wrangler secret put <NAME>`）

| 服务 | Secret | 要求 |
| --- | --- | --- |
| account | `ADMIN_PASSWORD` | ≥ 12 字符；`/admin` 登录密码 |
| account | `INTERNAL_API_SECRET` | ≥ 32 字符随机串；与 development 相同 |
| development | `INTERNAL_API_SECRET` | 同上，两边必须逐字节一致 |
| homework | `ADMIN_PASS` | `/admin` Basic Auth 密码 |
| homework | `UPLOAD_SECRET` | 独立高熵随机值（缺省回退 `ADMIN_PASS`） |

### 变量（写在各 `wrangler.toml` 的 `[vars]` 中，非敏感）

| 服务 | 变量 | 默认值 | 说明 |
| --- | --- | --- | --- |
| development | `PUBLIC_ORIGIN` | `https://development.lsocean.us.ci` | 本机 origin；控制台回调为 `{PUBLIC_ORIGIN}/auth/callback` |
| development | `ACCOUNT_PUBLIC_ORIGIN` | `https://account.lsocean.us.ci` | Account 站点 origin |
| development | `ACCOUNT_OAUTH_CLIENT_ID` | 已有示例值 | Account `/admin` 登记的 Development Console client_id |
| development | `OAUTH_VAULT_SCOPE_ENABLED` | `"true"`（未设置也默认允许） | 设为 `"false"` 可禁止应用申请 `vault` scope |
| homework | `ADMIN_USER` | `admin` | `/admin` Basic Auth 用户名 |

### 绑定关系（不要改错）

| Worker | 绑定 | 指向 | 用途 |
| --- | --- | --- | --- |
| account | `DO`（class `Hub`） | 自身 | 账号、token、OAuth 事务存储 |
| account | `DEVELOPMENT`（Service） | `lsocean-development` | 查询普通用户 OAuth 客户端 |
| development | `OAUTH_REGISTRY`（class `OAuthRegistry`） | 自身 | OAuth 客户端元数据 |
| development | `ACCOUNT`（Service） | `account` | `GET /internal/session` 校验会话 |
| homework | `GROUP_KV`（KV） | 已创建 Namespace | 配置、提交记录、身份绑定、凭证 |
| homework | `GROUP_DO`（class `GroupDO`） | 自身 | 小组操作与提交串行化 |

> 修改 Worker 名时，所有 Service Binding 中的 `service` 字段都要同步更新或删除，否则部署会因「目标不存在」失败。删除 Worker 前，先移除引用它的绑定。

## 安全注意事项

- **不要提交任何 Secret 到 Git**：本目录不是 Git 仓库；若纳入版本管理，请忽略 `.wrangler/`、`.dev.vars` 等本地凭据。
- **回调地址精确匹配**：协议、主机、端口、路径都必须与登记值一致；`account` 会对 `redirect_uri` 做严格校验，不匹配直接拒绝。
- **`INTERNAL_API_SECRET` 两边必须一致**：不一致时，account 查询注册表会失败关闭（503 / `temporarily_unavailable`），表现为 OAuth 不可用。
- **`ADMIN_PASSWORD` 至少 12 字符**，否则 `/admin` 直接返回 503（未启用）。
- **`/internal/*` 不是私有路径**：account 与 development 的 Worker 间接口依赖 HMAC 与时间戳（±30 秒）校验，不能只靠路径前缀保护。
- **作业系统的公开接口**：首页提交状态接口会公开显示班级名单与提交情况，部署前确认这符合班级的数据公开要求。
- **对象存储凭证**保存在 homework 的 KV 中，请限制 Cloudflare 账号与 KV 的访问权限。

## 本地开发

每个 Worker 都可以单独用 `wrangler dev` 启动：

```sh
cd account      && npx wrangler dev
cd development  && npx wrangler dev
cd homework     && npx wrangler dev
cd oleander-chat-x && npx wrangler dev
```

- 本地运行时 Durable Objects 使用 Miniflare 的本地 SQLite，无需远程资源。
- Secrets 可写在对应目录的 `.dev.vars` 文件中（**不要提交**），例如：

  ```dotenv
  # account/.dev.vars
  ADMIN_PASSWORD=local-admin-password-123
  INTERNAL_API_SECRET=local-shared-internal-secret-at-least-32-bytes

  # development/.dev.vars
  INTERNAL_API_SECRET=local-shared-internal-secret-at-least-32-bytes

  # homework/.dev.vars
  ADMIN_PASS=local-admin-pass
  UPLOAD_SECRET=local-upload-secret
  ```

- 本地测试 OAuth 时，需要在 Account 管理页另外登记 Wrangler 的本地回调地址（带端口，如 `http://localhost:8787/oauth/callback` / `http://localhost:8788/auth/callback`），并在作业系统后台配置同一个 Issuer 与 Client ID。
- `wrangler dev` 默认只监听本地；跨 Worker 的 Service Binding 在本地模拟下可用（Wrangler 会启动本地服务注册表），但跨设备访问需要 `--ip 0.0.0.0` 并自行处理回调注册。

## 常见问题

**部署 account 时报 Service Binding 目标不存在**
首次部署 account 前，请先注释 `wrangler.toml` 里的 `DEVELOPMENT` 绑定（详见步骤 1），等 development 部署后再恢复并重新部署 account。

**development 的「使用 Account 登录」返回 `invalid_client`**
`ACCOUNT_OAUTH_CLIENT_ID` 与 Account `/admin` 里 `Development Console` 的 `client_id` 不一致，或回调地址不是 `{PUBLIC_ORIGIN}/auth/callback`。重新登记并同步 `wrangler.toml`。

**作业系统登录提示「管理员尚未配置 OAuth 通行证」**
`/admin/config` 中的 Issuer URL 与 Client ID 未保存，或保存后未刷新。检查两项都填写正确。

**通行证提示回调地址不匹配**
检查 Account `/admin` 里登记的回调，与浏览器地址栏中的作业域名是否逐字一致，包括协议、域名、端口与 `/oauth/callback`。

**OAuth 授权或 token 兑换返回 `temporarily_unavailable`**
account 无法通过 `DEVELOPMENT` Service Binding 查询到客户端：检查 account 的 `INTERNAL_API_SECRET` 是否 ≥ 32 字符、是否与 development 完全相同、development 是否已部署且绑定名正确。

**上传报错或服务器内部错误**
确认 homework 已设置 `UPLOAD_SECRET`（或 `ADMIN_PASS`），并在 `/admin/storage` 完成存储连接测试，查看 `wrangler` 部署日志。

**如何部署 LsOcean 首页？**
首页位于 `www/`，由 Worker + Workers Static Assets 提供。配置同时绑定 `lsocean.us.ci` 和 `www.lsocean.us.ci`：根域名会保留路径与查询参数并以 301 跳转至 www，www 提供首页。在 `www/` 目录运行 `npx wrangler deploy` 部署。

## 站点图标

根目录的 `icon.png` 是统一图标源文件；部署资源分别复制在 `account/public/`、`development/public/`、`homework/public/`、`oleander-chat-x/public/` 和 `audio-novel/public/`，页面均通过 `/icon.png` 设置 favicon。`chat/` 为 Flutter Web 构建产物，图标由 Flutter 生成。

## 静态有声书部署

`audio-novel/` 是与账号/作业 Worker 独立的静态站点，资源来自 `public/`。在该目录执行：

```sh
cd audio-novel
npx wrangler deploy
```

部署后按需绑定自有域名。章节标题与 MP3 路径在 `public/index.html` 的 `chapters` 数组配置；音频文件放在 `public/audio/`。页面支持手动切换深浅色，并跟随浏览器系统主题；用户选择保存在当前站点的浏览器本地存储中。

## OleanderChatX Flutter Web 客户端部署

`chat/` 是 OleanderChatX 的 Flutter Web 前端静态资源，与 `oleander-chat-x/` Worker 后端配合使用。它没有 Worker 逻辑，只托管 `public/` 下的 Flutter Web 构建产物。

在该目录执行：

```sh
cd chat
npx wrangler deploy
```

首次部署后可绑定自定义域名（例如 `chat.lsocean.us.ci`）。`wrangler.jsonc` 将 `public/` 指定为静态资源目录。本地预览：

```sh
npx wrangler dev
```

Flutter Web 构建时使用 `flutter build web`，产出文件放入 `public/` 后即可部署。客户端需要在 WebSocket 连接时指向 oleander-chat-x Worker 的 WebSocket 端点，以及 OAuth 授权端点使用 oleander-chat-x Worker 的 OAuth 流程。

## 延伸文档

- [`audio-novel/README.md`](audio-novel/README.md)：有声书章节维护、主题和部署方式。
- [`account/README.md`](account/README.md)：OAuth 2.0 完整流程、端点、scope 与保险库语义、HMAC 内部接口。
- [`development/README.md`](development/README.md)：客户端控制台 API、回调地址规范化规则、内部查询协议。
- [`homework/README.md`](homework/README.md)：学生与管理员使用指南、存储后端、截止/补交、FAQ。