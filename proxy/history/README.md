# 私人云备份与考公日报

[打开网页版](https://918822019.github.io/deepseek-chat/) · [获取日报收件编号](https://deepseek-history.cipherchat1.dpdns.org/deepseek-history/v1/reports/account)

## 使用

- 在「设置 → 数据管理 → 私人云备份」填入管理员签发的个人密钥，选择聊天或任务，再保存或下载。每位用户的两类记录各留一份最新备份。覆盖已有备份需要确认。聊天 ZIP 可以在「导入历史对话」恢复，任务 ZIP 内有任务详情、Markdown 和引用的插件来源文本。
- 收件人用自己的个人密钥登录上方的收件编号页面，把显示的 32 位编号交给学习者。在「学习模式 → 考公备考 → 考公学习日报」选择日期和记录，填入收件编号，用学习者自己的密钥发布。学习者把生成的链接交给收件人即可。
- 个人密钥只在当前设置或发布窗口中使用。模型服务商的 API Key 用于 AI 对话，两种密钥应分开保管。日报登录会话有效期为 8 小时，链接本身不能读取日报。发布后的内容是快照，同样的内容重复提交会得到同一链接。

## 正式服务

客户端的 `CHAT_HISTORY_BASE_URL` 为 `https://deepseek-history.cipherchat1.dpdns.org/deepseek-history/v1`。GitHub Pages 的构建读取同名 Actions 变量。Windows 本机版与 Cloudflare 网页版也可以在构建时设置该地址。

默认的 [Wrangler 配置](wrangler.toml) 使用独立 Worker、专属域名和 SQLite Durable Objects。聊天和任务按用户分别存储，日报按快照分别存储。上传分块写入，整份上传完成且版本仍匹配才会替换旧版。在读的下载可以读完原版本。服务端校验签名、收件人和条件写入，数据不放在公开的静态站点。

现有账号的 Workers 方案即可运行 SQLite Durable Objects。容量和操作额度遵循 [Cloudflare 的 Durable Objects 限制](https://developers.cloudflare.com/durable-objects/platform/limits/) 和[计费说明](https://developers.cloudflare.com/durable-objects/platform/pricing/)。这里没有开通 R2。

## 管理密钥与部署

在此目录运行 `npm ci`，使用 Node.js 22.12+。首次部署运行 `npx wrangler deploy`，再用 `npx wrangler secret put HISTORY_SIGNING_KEY` 设置至少 32 字节的随机签名密钥。以后的常规部署保留该密钥，轮换会使已签发的个人密钥失效。不要把签名密钥写进前端、Actions 变量或 Git。

这台 Windows 部署机使用当前系统用户的 DPAPI 保存正式签名密钥。在同一 Windows 用户下运行以下命令，即可给新用户签发个人密钥和收件编号。文件写在当前用户的 `%LOCALAPPDATA%\DeepSeekChat\PrivateHistory\access` 中，命令不会打印密钥，也不会覆盖同名用户。

```powershell
.\new-personal-key.ps1 -Name reader02
```

其他部署环境可设置同一个服务端 `HISTORY_SIGNING_KEY`，再用 `node issue-key.mjs` 离线签发。只把个人密钥交给对应的人。

## 本机验证

```powershell
npm ci
npm run key:local
npm run dev
```

本地密钥使用独立的 `.dev.vars`。在应用根目录设置 `$env:CHAT_HISTORY_BASE_URL = 'http://127.0.0.1:8787/deepseek-history/v1'` 后运行 `pnpm dev`。在此目录运行 `npm test` 将分别验证 SQLite 和 R2 模拟器的备份、覆盖冲突和日报访问权限。

## 可选的 R2 部署

[独立的 R2 配置](wrangler.r2.toml) 使用另一个 Worker 名称和域名。需要已有私有 R2 桶与相应权限，若选择这种部署，另行配置该 Worker 的签名密钥和客户端地址。已有 SQLite 数据不会自动迁移。使用 `npx wrangler dev --local -c wrangler.r2.toml` 可以在本机使用 R2 模拟器。
