# Web、Windows 和 Android 构建

各版本使用同一套聊天界面。每端首次运行时在设置中选择模型后端并填写自己的 API Key。Windows 和 macOS 的 NVIDIA NIM 默认由本机应用连接官方 API。网页版和 Android 版可以在 **设置 → 模型连接** 中选择 **连接方式 → 使用转发**。自定义服务地址可以填在 Base URL 中。设置和对话保存在各端自己的本地空间，可通过设置中的历史 ZIP 导入和导出迁移对话。导入会替换目标端的本地历史，API Key 需要在目标端重新填写。

在线 Web、本地 Web、Windows 桌面版和 Android APK 的内置聊天后端统一以 DeepSeek 系列作为默认模型。各后端填写自己接口实际支持的 DeepSeek 模型 ID，配置教程也沿用这一选择。

在项目目录使用 Node.js 22.12+ 和 pnpm 安装依赖。项目的 Pages 工作流使用 Node.js 24。

```sh
pnpm install --frozen-lockfile
```

## Web

在 Windows x64 上解压完整的 `DeepSeek-Chat-版本-web.zip`，双击 `Open DeepSeek Chat.exe`。它会在后台启动仅供本机访问的服务并用默认浏览器打开 `http://localhost:8080`，同时提供 NVIDIA 转发。关闭网页后服务继续运行，需要停止时双击 `Stop DeepSeek Chat.exe`。两个 EXE 都不会创建命令窗口，压缩包已内置运行环境。

从源码重新生成这个 ZIP 需要 Go 工具链：

```sh
pnpm web:build
```

ZIP 位于 `release/`。首次打包会下载并校验 Windows x64 的 Node.js 运行环境。

### 静态部署与自托管

```sh
pnpm build
pnpm start
```

`dist/` 是可部署的静态站点。可以沿用仓库里的 GitHub Pages 工作流，或部署到自己的 HTTPS 静态站点。`pnpm start` 在本地通过 `http://localhost:8080` 提供站点和 NVIDIA 转发。自托管时保留 `dist/` 与 `proxy/server.mjs` 的相对位置，并通过支持流式响应的 HTTPS 反向代理对外提供服务。

纯静态托管可以直连允许跨域请求的 API 服务。NVIDIA NIM 官方接口在浏览器直连遇到跨域限制时，可以在设置中选择 **使用转发**，也可在 Base URL 中填写自定义的 NVIDIA 转发地址。

### GitHub Pages 与 Releases

在自己的发布仓库中，将 **Settings → Pages → Source** 设为 **GitHub Actions**。现有工作流会构建并部署 `dist/`，发布结果和网址可在 **Actions → Deploy GitHub Pages** 中查看。

NVIDIA NIM 默认使用 **自动识别**。应用先检查当前环境能否直连官方聊天接口，再按需检查构建时配置的项目转发。检测请求使用空请求体对象，不含 API Key、模型名或聊天消息。设置会显示实际选中的路径，使用项目转发时也会显示地址。桌面版和通过 `http://localhost:8080` 打开的本机网页版优先从这台电脑直连 NVIDIA。GitHub Pages 受跨域限制且转发也不可用时，仍可查看随应用提供的模型目录。

如需固定路径，可选 **官方直连**、**使用转发**，或填写自己的 Base URL。升级前在默认直连下已保存 Key 的配置会继续使用官方直连，可在连接方式中切换到 **自动识别**。ModelScope 的自定义服务地址仍在 Base URL 中设置。

项目的公网转发为 `https://deepseek-nim.cipherchat1.dpdns.org/v1`。GitHub Pages 在自动识别或手动选择项目转发时使用该地址。模型目录可以公开读取，发消息仍由 NVIDIA 校验用户自己的 API Key。旧版本手动保存过 workers.dev 转发地址时，可在设置中确认切换到新地址，其他自定义连接保持原样。点击「测试对话」会向当前模型发送一条简短的测试消息并使用少量模型额度。

公网备份与日报默认使用 `https://deepseek-history.cipherchat1.dpdns.org/deepseek-history/v1`，所有端构建时默认开启备份和分享入口；如需覆盖默认地址，可在构建时设置环境变量 `CHAT_HISTORY_BASE_URL`。[存储、密钥与部署说明](../proxy/history/README.md)。

自行部署时，将 [NVIDIA 转发模块](../proxy/nvidia-worker.mjs)部署到 Cloudflare Workers。将 Worker 的 `PAGES_ORIGIN` 设为网页的来源（如 `https://918822019.github.io`），启用 `enable_request_signal` 以在客户端断开时取消请求。若用现有域名下的独立路径，把该前缀设为 Worker 的 `PATH_PREFIX`（如 `/deepseek-nim`），并为前缀下的 `/v1/models` 和 `/v1/chat/completions` 建立对应路由。在发布仓库中把 Actions 变量 `CHAT_NVIDIA_BASE_URL` 设为转发地址加 `/v1`，然后重新部署 Pages。这个变量配置的是 **使用转发** 选项的地址。转发只接受指定网页来源的模型列表和聊天请求，聊天请求使用用户自己的 `nvapi-` Key，转发端无需配置共用 Key。便携 Web 包通过本机服务转发浏览器请求。

在 **Releases** 中为自己的版本建立发布草稿。标签应指向构建下载包的提交。上传 `release/` 中的 Web ZIP、Windows 安装包、Android APK 和对应的 `SHA256SUMS.txt`。macOS Apple Silicon 版（`Desktop-Workspace-<版本>-macos-arm64.dmg` 及 `.sha256`）可通过推送 `v*` 标签或手动运行 `Build macOS DMG (Apple silicon)` 工作流并填写 `release_tag` 自动构建并上传到对应 Release。使用调试签名 APK 或未做代码签名的 Windows 安装包时，将本次发布标记为预发布并在说明中写清楚。

## Windows 桌面应用

准备 Windows 10 或 11 x64、.NET SDK 8 或更新版本，以及 NSIS 3。安装 NSIS 后可将 `makensis.exe` 加入 PATH，或用 `MAKENSIS_PATH` 指定它。运行以下命令生成安装程序。

```sh
pnpm desktop:build
```

安装程序位于 `release/windows/`。Windows 版使用系统的 Microsoft Edge WebView2 Evergreen 运行时，安装包包含微软签名的在线引导程序。机器缺少 WebView2 时，安装过程会联网补装；已经有 WebView2 时可直接安装。应用需要 Windows 的 .NET Framework 4.8。`pnpm desktop:dev` 可以构建并直接打开应用，有 WebView2 即可运行。NVIDIA 的 Base URL 留空时，桌面应用直接请求官方 API 并流式返回结果。已有的本地连接设置会自动用这条路径和原来的 API Key。

WebView2 版和之前的 Electron 版各自保存数据，可以并存。切换时，在旧版的 **设置 → 数据管理** 导出历史 ZIP，在新版本导入，再重新填写自己的 API Key。

## Android APK

准备 JDK 21 和 Android SDK Platform 36，配置 `JAVA_HOME` 和 `ANDROID_HOME`。如果使用 Android Studio，请将 Gradle JDK 设置为 21。手机需要 Android 7 或更新版本，以及 Chromium 105 或更新版本的系统 WebView。

```sh
pnpm android:build
```

`release/android/` 下的 `*-debug.apk` 可侧载到手机或模拟器。申请麦克风权限后可使用语音输入。历史导出由 Android 系统文件选择器保存 ZIP。

Android 版的 **使用转发** 选项使用本项目的 HTTPS 转发，选中后填写自己的 NVIDIA API Catalog Key 即可。可以在 Base URL 中手填手机可访问的 HTTPS 转发地址，或在构建前设置 `CHAT_NVIDIA_BASE_URL` 来更换预置地址。自建 Worker 时，将 `ANDROID_ORIGIN` 设为应用来源 `https://chat-demo.localhost`，或在自托管时使用已允许该来源的 `proxy/server.mjs`。

正式分发前运行 `pnpm android:sync`，在 Android Studio 中打开 `android/`，使用 **Build → Generate Signed Bundle / APK** 和发布方的密钥生成签名包。正式发布时确定应用 ID 并在每次更新时递增 `android/app/build.gradle` 中的 `versionCode`。同一发布渠道上的升级包需要沿用签名密钥。

## 远程更新（热更新与安装包升级）

Windows、macOS、Android 与 Web 端共享同一套远程更新机制，默认使用 **Cloudflare 站点（`https://deepseek-chat.cipherchat1.dpdns.org`）+ GitHub Pages / GitHub Releases（`918822019/deepseek-chat`）双源容灾**：

- **前端资源免重装热更新（OTA）**：当仅修改 `src/` 前端功能并递增 `package.json` 中的 `version`（保持 `minNativeVersion` 不变）时，已安装的桌面端与 Android 客户端只需下载并校验 `ota-bundle.zip`（SHA-256 校验通过后原子切换本地静态目录），无需重装即可生效；若连续两次启动未完成前端挂载，客户端会自动回退至内置稳定版本。
- **原生安装包升级**：当修改了 `desktop/`、`macos/` 或 `android/` 原生层能力时，将 `package.json` 中的 `minNativeVersion` 一并提升到新版本号。外壳版本低于 `minNativeVersion` 的客户端会自动切换为下载对应平台的完整安装包（`.exe` / `.dmg` / `.apk`），校验通过后直接拉起安装。
- **网页端版本提示**：在线站点部署新版后，已打开的旧网页标签页检测到同源 `update.json` 版本变化时会在顶栏与设置提示刷新。

生成完整热更包、更新清单与 `release/SHA256SUMS.txt`：

```sh
pnpm cloudflare:build
```

该命令会在 `dist/` 下产出 `ota-bundle.zip` 与带 SHA-256 摘要的 `update.json`（GitHub Pages 工作流已自动集成此步骤；部署 Cloudflare Web Worker 时运行 `npx wrangler deploy -c proxy/wrangler.web.toml` 即可同步上线热更源与 GitHub Release 安装包加速转发）。
