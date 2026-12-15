# 网页账号登录

用户先输入邮箱验证码，首次登录需要扫描二维码或手动输入密钥，在验证器 App 中完成绑定。此后每次重新登录使用邮箱验证码和 App 生成的六位动态码。验证器 App 可以离线生成动态码。会话有效期为 7 天，可以在「设置 → 通用 → 退出登录」注销。

登录页和绑定页均有「下载验证器 App」链接和下载二维码。 [Microsoft Authenticator 中国区官方下载](https://support.microsoft.com/zh-cn/authenticator/download-microsoft-authenticator-in-china)

中文登录页也提供 Microsoft Authenticator 的安卓 APK 直达链接，安装包来自微软中国支持页所列的联想应用商店。

完成绑定后，页面会显示八条一次性恢复码。失去原验证器时，先验证邮箱，再用一条恢复码绑定新的验证器。完成新绑定后，旧动态码、剩余旧恢复码和已有会话会失效，页面会显示新的一组恢复码。绑定过程可以重新开始，但已提交用于恢复的恢复码无法再次使用。如果同时失去验证器和全部恢复码，当前版本无法自助找回。

登录由 Cloudflare 网页的 Worker 管理。一旦启用，同一 Worker 上的 NVIDIA 和 Z-Library 中转接口也要求网页会话。当前桌面端、安卓版及独立自托管版没有接入这个账号会话。如果这些客户端依赖同一 Cloudflare 中转，启用后它们将收到未登录错误。对话记录仍存于当前浏览器，网页账号不提供跨设备同步或同一浏览器内的账户级数据隔离。

## 配置

选择 QQ 邮箱 SMTP 或 Resend 发送邮箱验证码。两种方式沿用同一套验证码和发信次数限制。

### QQ 邮箱 SMTP

已有的个人 QQ 邮箱可直接作为发件人，收件人会看到该地址。登录 QQ 邮箱网页，在设置中开启 SMTP 服务，并按页面要求生成一个客户端授权码。向 Worker 绑定以下值，授权码存为 Worker Secret。

| 名称 | 值 |
| --- | --- |
| `APP_AUTH_MAIL_PROVIDER` | `qq-smtp` |
| `APP_AUTH_QQ_EMAIL` | 发件人的完整 `@qq.com` 地址 |
| `APP_AUTH_QQ_SMTP_CODE` | 该邮箱生成的客户端授权码 |
| `APP_AUTH_SECRET` | 至少 32 个字符的随机值，用于账号识别、验证码摘要和验证器种子加密 |

Worker 通过 TLS 连接 `smtp.qq.com:465`。该方式不需要设置发信域名。邮件发送受 QQ 邮箱的频率和风控规则约束，临时拒绝时页面提示稍后重试。 [QQ 邮箱授权码说明](https://consumer.huawei.com/cn/support/content/zh-cn16108643/) · [腾讯云 SMTP 配置参考](https://developer.cloud.tencent.com/article/2177098)

### Resend

在 Resend 的 Free 团队中验证发信域名，并创建仅有发信权限的 API 密钥。免费额度为每天最多 100 封、每月最多 3,000 封。同一团队的其他邮件也占用这份额度。应用达到任一发送上限时会直接拒绝新的验证码邮件请求。 [Resend 发信 API](https://resend.com/docs/api-reference/emails/send-email) · [Resend 定价](https://resend.com/pricing)

通过 `wrangler secret put <NAME> --config proxy/wrangler.web.toml` 配置以下密钥。发件人地址也可放在 Wrangler 的 `[vars]` 中。

| 名称 | 用途 |
| --- | --- |
| `APP_AUTH_SECRET` | 至少 32 个字符的随机值，用于验证码摘要、邮箱查找键和验证器种子加密。已注册用户依赖这把密钥，变更前需要迁移账号查找键、恢复码和加密种子。 |
| `RESEND_API_KEY` | Resend 发件密钥。 |
| `APP_AUTH_EMAIL_FROM` | 已验证域名的发件地址。 |

### 启用账号登录

配置完毕后，将 `APP_ACCOUNT_AUTH` 设为 `on`，用 `pnpm build` 构建网页，并使用 `proxy/wrangler.web.toml` 部署到 Cloudflare。首次部署会创建存储验证器、验证记录和会话的 SQLite Durable Object。邮箱验证码和每个验证阶段的会话 5 分钟有效，每个阶段最多尝试 5 次。

应用整站在滚动 24 小时内最多发起 80 次邮件发送，在滚动 31 天内最多发起 2,400 次。失败的发送请求也计入应用限额。若 Resend 提前报告团队日额度或月额度耗尽，应用暂停发信至下一个 UTC 日或月开始。超额时登录页会提示稍后重试，已有会话可以继续使用。

## 管理员权限与后台数据面板

开启账号登录后，可通过 Worker 环境变量或 Secret 配置初始管理员邮箱列表 `APP_ADMIN_EMAILS`（支持多个邮箱，以逗号、分号或空白分隔）：

```bash
wrangler secret put APP_ADMIN_EMAILS --config proxy/wrangler.web.toml
```

管理员登录后，左侧边栏会自动显示「后台数据面板」入口（普通用户不可见），所有 `/api/admin/*` 接口均在服务端强制校验管理员权限：

- **数据总览**：查看注册用户数与近 7 日新增、活跃会话数及 DAU/WAU/MAU 指标、邮件验证码日/月配额及暂停状态、远程发布总量/阅读量/体积分布、日报分享快照与投递统计、Z-Library 绑定数量，以及近 7/14/30 天互动趋势图。
- **用户与权限**：按短 ID、昵称或完整邮箱检索已注册用户，查看登录次数、在线会话数与剩余恢复码，支持动态授予/撤销管理员权限（`APP_ADMIN_EMAILS` 配置的环境变量管理员不可在面板中撤销）以及强制下线目标用户的活跃会话。
- **发布内容管理**：浏览与检索全站用户发布的内容，支持管理员直接撤回违规或过期分享链接。

本地流程测试可运行 `node --test proxy/app-auth.test.mjs`（Node.js 24）。测试使用模拟邮件发送。


## 错误日志上报

客户端把错误与警告上报到 `POST /api/logs`，管理员在「后台数据面板 → 错误日志」查看、筛选、清空。

- **范围**：未捕获异常、未处理的 Promise 拒绝、Z-Library / 发布 / 日报分享 / 模型接口的网络失败与 5xx，以及 Worker 自身的 Z-Library 异常。只上报 `error` 与 `warn`。
- **脱敏**：客户端上报前、Worker 入库前各执行一次（`proxy/log-redact.mjs`）——去掉 URL 查询串、Bearer/密钥/密码/Cookie、邮箱和本机用户名，上下文只保留浅层原始值。
- **关联用户**：仅在已登录时记录账号（后台显示为用户名或分享 ID），未登录的上报也会收下。
- **限流与保留**：每个 IP 每分钟最多 60 条；相同来源与错误合并并累计次数；保留 14 天、最多 3000 条。
- **关闭**：「设置 → 通用 → 错误日志上报」，关闭后不排队也不发送。
- **部署**：`wrangler.web.toml` 的 `run_worker_first` 已加入 `/api/logs`；日志存放在 `APP_AUTH_STORE` 的 `logs` 实例，无需新增绑定或迁移。