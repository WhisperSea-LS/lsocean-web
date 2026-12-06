# 静态有声书

一个由 Cloudflare Workers Static Assets 托管的轻量有声书页面。它没有后端 API、账号或构建步骤，音频文件直接作为静态资源提供。

## 文件结构

```text
audio-novel/
├── README.md
├── wrangler.jsonc
└── public/
    ├── index.html
    ├── icon.png
    └── audio/
        ├── 0.mp3
        ├── 1.mp3
        └── ...
```

## 添加或调整章节

1. 将 MP3 文件放到 `public/audio/`。
2. 编辑 `public/index.html` 中的 `chapters` 数组，为每章设置标题和相对路径，例如：

   ```js
   { title: "第五章", src: "audio/5.mp3" }
   ```

3. 页面会根据数组生成章节列表。播放结束后不会自动切换到下一章。

封面、书名、作者与页面文案也在 `public/index.html` 中直接编辑。MP3 文件名和 `src` 路径需要大小写完全一致。

## 深浅色

页面提供右上角主题按钮。首次打开时跟随浏览器的系统深浅色设置；手动选择后保存到该站点的 `localStorage`，并跟随后续系统主题变化前保留用户选择。主题仅影响显示，不会修改音频资源。

## 部署

需要已登录 Cloudflare 的 Wrangler 环境。在此目录运行：

```sh
npx wrangler deploy
```

`wrangler.jsonc` 将 `public/` 指定为静态资源目录。首次部署后可使用 Wrangler 返回的 `workers.dev` 地址，并在 Cloudflare 控制台将 `audio-novel` Worker 绑定到 `audio.novel.lsocean.us.ci`。

本地预览可运行：

```sh
npx wrangler dev
```

部署前请确认你拥有页面文案、封面和音频内容的发布权，并自行评估音频文件大小与流量成本。
