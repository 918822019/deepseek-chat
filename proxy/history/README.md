# 个人历史备份

每个用户的密钥对应一个私有的 R2 对象前缀，聊天与任务各保留一份最近确认保存的 ZIP。Worker 校验密钥签名后从中取出用户标识。首次保存按对象不存在的条件写入，覆盖时按原备份的 ETag 写入。两台设备同时保存时，较晚的写入会得到冲突提示。

## 考公日报分享

为学习者和收件人分别签发一把个人密钥。收件人先打开本服务的 `/deepseek-history/v1/reports/account`，用自己的密钥登录，把页面显示的 **32 位收件编号** 发给学习者。学习者从「学习模式 → 考公备考 → 考公学习日报」选择日期和记录，填入收件编号，并使用自己的密钥发布。

学习者把生成的网址发给收件人。打开网址后，服务端校验登录会话和该份日报的收件人，再返回 HTML。登录有效期为 8 小时，可从页面退出。日报包含「去刷题」里提交的题目、所选答案和题库判定，也包含考公对话当前分支上的练习和已有的 AI 模考评分。出卷和交卷分属两天时，交卷当天附上原题。学习记录在发布时确定，两次发布的内容或收件人不同时会生成不同链接。

日报与历史 ZIP 共用私有 R2 桶和 `HISTORY_SIGNING_KEY`，日报对象存放在 `reports/v1/` 下。部署本目录的 Worker 时需要同时启用 `wrangler.toml` 中的 `/reports` 和 `/reports/*` 路由。客户端构建时设置 `CHAT_HISTORY_BASE_URL` 为同一个 Worker 的 HTTPS `/deepseek-history/v1` 地址。GitHub Pages 和 macOS 工作流读取同名 Actions 变量。

## 本机运行

使用 Node.js 22.12 或更高版本。先在本目录运行以下命令。

```powershell
npm ci
npm run key:local
npm run dev
```

首次签发会生成本机专用的 `.dev.vars`。命令打印的是一个新用户的个人密钥，请保留以便下次访问同一份备份。再次签发会得到另一个独立用户。Wrangler 在回环地址的 8787 端口运行，将模拟的 R2 数据保存在本目录的 `.wrangler/state/`。

在另一个 PowerShell 窗口进入应用根目录，启动客户端。

```powershell
$env:CHAT_HISTORY_BASE_URL = 'http://127.0.0.1:8787/deepseek-history/v1'
pnpm dev
```

在本目录运行 `npm test` 可用临时的本地存储验证签名、备份冲突与取回，以及日报的发布、登录和收件权限。

## Cloudflare 资源

`wrangler.toml` 为独立 Worker `deepseek-chat-history` 绑定私有桶 `deepseek-chat-private-history`。聊天和任务备份分别使用 `/deepseek-history/v1/chats` 和 `/deepseek-history/v1/tasks`，其余两条路由用于日报。正式环境需要单独设置 `HISTORY_SIGNING_KEY`，应使用至少 32 字节的随机密钥。维护者用设置了相同环境变量的 `node issue-key.mjs` 为每位用户分别签发个人密钥。用户用同一把个人密钥可以在其他设备取回自己的备份。
