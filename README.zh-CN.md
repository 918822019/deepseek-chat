# DeepSeek 对话

[English](README.md) | 简体中文

支持 DeepSeek 和兼容模型服务的聊天客户端。网页版可直接连接配置的 API 服务。

本项目可从同一份前端构建 Web、Windows 桌面应用和 Android APK。自托管、打包和 API 设置见[三端构建与分发](docs/distribution.zh-CN.md)。

[打开在线版](https://918822019.github.io/deepseek-chat/) · [下载各平台版本](https://github.com/918822019/deepseek-chat/releases)

[Cloudflare 网页入口](https://deepseek-chat.cipherchat1.dpdns.org/)也提供同一应用。私人备份在「设置 → 数据管理」，考公日报的收件人可以[登录查看自己的收件编号](https://deepseek-history.cipherchat1.dpdns.org/deepseek-history/v1/reports/account)。

Cloudflare 网页可启用邮箱和验证器 App 双重验证。[账号登录配置](docs/account-login.zh-CN.md)

在聊天输入框下方点「推理」可调整所选模型的思考强度或 token 预算。[查看各模型支持的选项](docs/reasoning.zh-CN.md)。

首次使用时，可在聊天输入框下方添加 API Key，也可以打开「设置 → 模型连接」。DeepSeek 提供[上游网页版](https://deepseek-ai.github.io/chat-demo/)和[上游发布包](https://github.com/deepseek-ai/deepseek-chat-demo/releases)。

## 考公备考

在聊天输入框打开「学习模式 → 考公备考 → 去刷题」。初次打开即可做 10 道行测热身题，每题都有参考解析。下次打开会接着上次的位置练。

- **换题库**可以直接从平台取题。「公务员考试专项」从魔搭社区读取 CMMLU 公务员科目。「行测综合练习」「法学基础」「逻辑学基础」通过 Hugging Face 的分页接口获取 C-Eval 对应科目的题目与参考答案。「逻辑判断专项」使用 LogiQA 2.0 中文开发集。选好后点「下载并开练」，以后可以离线接着做。各题库来源可在面板底部查看。[魔搭题库](https://www.modelscope.cn/datasets/modelscope/cmmlu) · [CMMLU 作者与许可](https://github.com/haonan-li/CMMLU) · [C-Eval](https://huggingface.co/datasets/ceval/ceval-exam) · [LogiQA 2.0](https://github.com/csitfun/LogiQA2.0)
- **数据鱼 · 事业单位抽题**可以选职业能力测验或公共基础知识。填入自己的数据鱼密钥，每点一次「取一组题并开练」会向平台请求最多 10 道带答案的文字题，按平台规则计费。新题按科目追加，重复题按平台题号合并，之后做题和回看可离线使用。密钥仅在本次练习窗口中使用。桌面版、安卓版和自托管网页版支持这个入口。[数据鱼事业单位题库接口](https://www.shujuyu.cn/api/detail/218)
- **请教练讲讲**会结合这道题和你的选择给出讲解。它使用你在设置中选好的 AI 服务，已保存的讲解可以离线重看。「换题库 → 练习设置」中可以开启错题自动讲解。
- **限时训练**从当前题库抽取最多 10 题，优先选尚未作答的题，每题给整组增加 1 分钟。交卷后统一判分，可逐题查看参考答案和题库解析。到时自动交卷，答错的题进入错题复盘，作答计入学习日报。切换页面或刷新时，当前标签页内的进度可继续，计时持续进行。
- **我的错题**收录本题库最近一次答错的题。答案默认收起，可查看上次作答、单题重做或整组重练。答对的题移出列表，一轮结束后可只练仍答错的题。复习时保留逐题练习所在题目，也可以请教练一起分析错题。每组最多 6 题，长材料会分成更小的组。
- **换题库 → 导入新题库**可以选择本地 JSON、JSONL、CSV、TSV 或 Excel（.xlsx），也可以粘贴支持跨域下载的 HTTPS 文件链接。面板提供可直接用 Excel 编辑的 CSV 模板。首行用「题干、A、B、答案」，可增加选项至 H、题号和解析。Excel 读取第一个工作表。单选填 B，多选填 AC，判断题可设 A 为正确、B 为错误。JSON 可用题目数组或带有 `name` 和 `questions` 的对象，每题含 `stem`、`options` 和 `answer`。字母答案适用于所有格式，JSON 的数字索引从 0 开始。
- **换题库 → 管理当前题库**可以导出带题号、参考答案和来源的 JSON 备份，也可以更新在线题库或移除本地副本。导入前会显示题数和第一题。同名题库经确认才替换，修改名称可以保留两套。再次打开时会恢复上次使用的题库和练到的位置。
- **历年试卷**支持国考、联考及地方卷，涵盖行测、申论和公务员面试。随应用提供带日期的卷名、来源与原文链接。桌面版、Android 和自托管网页版可手动更新当前地区与科目的目录，静态网页版可打开出版方的最新目录。维护者安装 Python 的 requests 包后可运行 `python scripts/sync-exam-papers.py` 更新随附目录。[公开真题库接口](https://gwy.gkzhenti.cn/api)
- **备考方法**提供行测解题、申论批改、结构化面试和错题复盘方法，教练会按当前练习选用相应参考内容。桌面端在「更多辅助工具」中还可添加「申论复盘」与「国考岗位」两个本地 MCP。通过面板下载并解压所选版本，填入仓库根目录与 Python 解释器，然后在插件中心启动并选择工具。岗位插件默认读取 2025 年职位表，可指定表头兼容的其他年度 Excel 职位表。[技能来源（MIT）](https://github.com/KeWang0622/kaogong-skill) · [申论复盘 MCP](https://github.com/liuyuexi1987/shenlun-review-pro) · [国考岗位 MCP](https://github.com/Mouseminar/guokao_mcp)

## 运行

准备 Node.js 22.12+ 和 pnpm：

```sh
git clone https://github.com/918822019/deepseek-chat.git
cd deepseek-chat
pnpm install
pnpm dev
```

打开 http://localhost:8090 。

生成静态产物：

```sh
pnpm build
```

产物位于 `dist/`，可部署到静态服务器，也可直接打开 `dist/index.html`。直接打开时，浏览器和 API 服务需允许 `file://` 页面的存储与跨域请求。

## 功能

在「学习模式 → 考公备考」可做行测模拟卷，按题号交卷后由教练逐题批改。「考公学习日报」按本机日期汇集「去刷题」中的题目、作答和判题结果，以及各对话当前分支上的考公练习和模拟卷成绩。在「阅读授权」用对方的收件编号授予持续阅读权限，再到「我的日报」发布选中的记录。对方用自己的个人密钥登录后，可以在「收到的日报」直接阅读你发布的日报。云端服务的配置见[私人备份与日报](proxy/history/README.md)。

- 点击聊天输入框的「学习模式」，选择考公备考、英语学习或自由学习。点选专项练习后可修改要求再发送，也可以粘贴自己的题目。作答过程中可以要提示、看解析、练同类题或复盘本次对话。学习方向随对话保存。
- 从侧栏或学习输入框打开「学习笔记」，可手写笔记，或点学习回复下方的书本图标摘录题目与解析。「整理本次学习」使用当前模型，从当前分支和学习方向的问答中提取笔记草稿，支持修改、勾选和保存。笔记可按知识点、错题和词汇分类检索，并通过遮住答案的自测卡复习。笔记单独保存在本机，清理聊天历史后仍可用。支持将筛选结果导出为 Markdown，Android 和 Mac 桌面版可复制为 Markdown。
- **远程发布**：在任务工作台文档预览、聊天页顶部/导出弹窗、学习笔记（整组或单条）以及 PDF 伴读面板中均可点击「远程发布」，依托现有 Cloudflare Workers（`deepseek-chat-web` 的 `/api/publish` 与 `/p/<slug>`，或 `deepseek-chat-history` 的 `/deepseek-history/v1/publications` 与 `/deepseek-history/v1/p/<slug>`）将 Markdown 内容发布为独立的远程阅读网页，自动生成短链与扫码二维码。支持公开链接或口令访问保护、有效期设置、原地更新正文保持网址不变，以及在侧栏「远程发布」管理中心随时搜索、编辑与撤回。
- 多会话、自动标题、重命名与删除；编辑提问、重新生成和切换消息分支。
- 流式回答、深度思考、智能搜索、链接阅读与来源引用；支持停止和符合条件的继续生成。
- 附件上传、粘贴与拖拽，语音输入和回复朗读；移动端录音时输入框首行显示实时频谱。
- **模型管理**：在「设置 → 模型管理」可下载本地语音识别（Whisper Tiny/Base/Small）和朗读（Kokoro 中英双语、Meta MMS 英文）模型，支持试听、识别语言选择以及 HF 镜像 / 官方 / 自定义下载源，支持取消、失败后断点续传和删除。把「语音输入」或「回复朗读」切换为「本地模型」后可在 Web、Windows、macOS、Android 与 iOS（Safari / PWA）上离线运行，语音不再上传。Android 与 iOS 推荐优先选用 Whisper Tiny 与 Kokoro Q8 轻量版本，应用切入后台时会自动释放模型内存。模型保存在本地 IndexedDB 中，推理在 Web Worker 里用 ONNX Runtime（WASM）完成。
- Markdown、代码高亮、KaTeX 公式和 Mermaid 图表。
- 简体中文与英文、浅色与深色主题、移动端布局、位置设置、历史导入导出。

## Windows 和 macOS 任务工作区

在「设置 → 通用 → 系统代理地址」可以指定桌面应用的 HTTP 代理，例如 `http://127.0.0.1:7890`。登录页也提供「系统代理」入口。保存后完全退出并重新打开应用。清空地址并保存即可恢复跟随系统代理。自定义代理覆盖内置网页和原生服务发出的外部 HTTP(S) 请求，包括流式回答、同步和远程 MCP。本机回环连接仍直接访问。通过系统浏览器打开的链接使用浏览器自己的配置，本地 stdio 插件通过环境变量接收代理地址。

在「新建任务」输入目标，在输入框下方选文件夹。点击文件数量可以筛选和勾选资料。发送按钮旁的模型菜单显示当前模型及服务商，支持按名称或 ID 搜索、切换最近选过的模型，也可以通过「输入模型 ID」指定兼容接口的模型。工作台会记住选择，每次任务从检索到生成都会使用启动时选定的模型。

工作台可读取 DOCX 正文和表格、XLSX 工作表中的单元格，以及 Markdown、TXT、CSV、TSV、JSON。Office 文件每份最多 16 MB，文本文件每份最多 1 MB，每次任务提取的文本合计最多 1 MB。勾选资料会发送给当前配置的模型，长资料会分批处理。

从「任务记录」打开任务，可以在对话中查看逐步读取的文件、插件查询及返回的资料。右侧会实时预览 Markdown，并提供历史版本。想继续修改时，在对话底部发送要求，工作台会使用上一版和同任务的资料另存一个版本。所有版本均可从原任务查看，文档写入资料目录的「工作台成果」子目录。

切换到聊天时任务会继续执行。退出应用会中断正在生成的任务，重新打开后可从记录中重试。已生成的正文保存在本机，写文件失败时可单独重试保存。

### 使用插件

Windows 和 Mac 桌面版的侧栏有「插件」入口。要试用，可以选择 **Microsoft Learn** 搜索微软文档，或选择 **DeepWiki** 查询公开代码仓库的文档。点「连接」后，从服务实际提供的工具中选择一个，填写参数并运行。结果可以加入当前任务，也可以带到聊天草稿，由你补充问题并发送。

点「添加插件」可接入其他提供工具的 MCP 服务。远程连接使用 Streamable HTTP，可填写 HTTPS 地址或本机 HTTP 地址。需要认证时可填写 Bearer 令牌，令牌只在本次打开期间有效。连接本地 stdio 插件时，填写已安装的可执行程序和 JSON 参数数组。例如用 `node` 或其完整路径启动服务时，参数可以是 `["/完整路径/server.mjs"]`。点「保存并启动」会在本机启动该程序，断开连接时会结束插件会话。

如果插件文档提供 `mcpServers` JSON，可以点「导入配置」一次添加多个插件，再逐个连接。支持本地程序的 `command`、`args`、`env` 和远程服务的 `url`、`headers.Authorization`（Bearer）。程序路径和启动参数会保存在本机。访问令牌与环境变量的值仅保留在内存中，重新打开应用后可在「编辑连接」补填。本地插件使用你选择的程序和参数运行。

在「新建任务」里选文件夹、填目标，打开「自动查资料」后开始。模型会从允许参与的插件中挑选合适的只读检索工具，最多进行三次查询，每次最多保留三条资料。处理记录会显示实际使用的插件、工具、查询词和取得的条数。没有匹配工具或某次查询失败时，任务会继续整理已取得的资料。没有可用资料时会提示重试。

自动检索使用任务目标拟定查询，插件只收到所选工具的查询参数。勾选的本地 Word、Excel 和取得的插件资料会交给当前设置的模型整理。Markdown 末尾列出编号、文件名、插件工具和可用的原始链接，对应正文中的来源标注。在任务详情中可以随时打开当时保存的插件资料。复用已完成的任务默认沿用之前的快照，重新打开「自动查资料」会重新查询。

内置的 Microsoft Learn 和 DeepWiki 可以直接参与。自定义 MCP 插件首次成功连接后，会记住其中声明为只读、通过关键词查询的检索工具。插件详情里可以单独关闭「允许任务自动使用检索工具」。凭据仍只保留在本次会话。

也可以点击「添加插件资料」，自行连接插件、运行工具，勾选条目后点「加入所选」。选择「完整结果」可以保留整次回复。插件结果支持文本、文本资源和 JSON，单次最多 256 KB。

点击任务草稿或任务记录中的资料名称，可以离线查看采集时间、当时保存的内容与原始数据。有来源网址的所选条目默认会在 Markdown 末尾列出链接，可以在开始任务前关闭。只用插件资料也可以生成文档，选择一个本地文件夹作为保存位置即可。复用任务会读取当时的快照，需要最新资料时可再次运行工具。

### 在 Windows 上打包 Apple 芯片版

支持两种方式通过 GitHub Actions 在云端 Apple 芯片虚拟机上构建 DMG 并自动验证：

- **推送版本标签自动发布**：推送 `v*` 标签（例如 `v0.7.8`）会自动触发 [Build macOS DMG (Apple silicon)](https://github.com/918822019/deepseek-chat/actions/workflows/build-macos.yml)，构建并验证后自动将 `Desktop-Workspace-<版本>-macos-arm64.dmg` 与 `.sha256` 校验文件上传到对应 GitHub Release（若 Release 尚未创建会自动新建）。
- **手动触发**：打开 [Build macOS DMG (Apple silicon)](https://github.com/918822019/deepseek-chat/actions/workflows/build-macos.yml)，点 **Run workflow**，选择分支并运行；若需要补传到指定 Release，可在 `release_tag` 参数中填入标签名（如 `v0.7.8`）。成功后，也可以在该次运行的 **Artifacts** 下载 `Desktop-Workspace-macos-arm64`，解压得到 DMG 与 `.sha256`。

工作流会在 Apple 芯片的 Mac 上挂载镜像，连接本地和远程测试插件，读取 DOCX 和 XLSX，使用本地模拟模型将这些资料生成 Markdown，并验证系统打开文档和访达定位。

当前是适用于 macOS 14 及以上的 Apple 芯片测试版，采用本地签名，尚未进行 Developer ID 签名和 Apple 公证。在 Mac 上打开 DMG，将 Desktop Workspace 拖入「应用程序」。首次使用时在「设置」填写模型的 API Key。若系统拦截首次打开，可按 [Apple 关于打开受信任应用的说明](https://support.apple.com/zh-cn/102445)操作。

从 Apple 芯片 Mac 本地构建时，安装 Xcode Command Line Tools、.NET 10 SDK、Node.js 24 和 pnpm，依次执行 `pnpm install --frozen-lockfile` 和 `pnpm macos:build`。磁盘镜像位于 `release/macos/`。

## 数据

在「设置 → 模型连接」选择服务商、地址和模型，输入 API Key 后点击「保存 Key」。重启、升级或从另一个安装目录打开桌面版时，同一系统用户会自动恢复配置。Windows 使用当前用户的 DPAPI 加密保存，Mac 使用登录钥匙串。旧版桌面工作台升级时会迁移当前网页缓存中已有的 Key。可单独点击「测试连接」，也可通过「修改 API Key」更换或移除密钥。

网页版按浏览器和站点保存模型配置。会话及附件原件保存在 IndexedDB。发送对话、上传附件和使用语音功能时，相应内容会提交给所选的 API 服务。

设置中的历史导入导出使用 ZIP 格式。导入会在确认并校验成功后替换全部本地会话和附件；导出包含会话与本地可用的图片原件，不包含 API Key、设置或非图片附件原件。格式与保留范围见[历史导入导出](src/services/chat/history/README.md)。

设置 → 数据管理 → 删除所有对话，会在确认后清空全部本地会话、附件原件和未发送的草稿，停止正在生成的回复并回到新对话。API Key 和其他设置保留，已上传到 API 服务的文件不受影响。

## 开发

| 命令          | 用途                |
| ------------- | ------------------- |
| `pnpm dev`    | 启动开发服务器      |
| `pnpm build`  | 构建到 `dist/`      |
| `pnpm type`   | TypeScript 类型检查 |
| `pnpm lint`   | oxlint 检查         |
| `pnpm format` | oxfmt 格式化        |

[rspack.config.ts](rspack.config.ts) 默认连接 `https://api.deepseek.com`。`createConfig({ apiOrigin, devServer })` 支持自定义 API 地址和开发服务器代理。

聊天默认使用 `deepseek-flash`，通过 Anthropic 兼容的 Messages / Files API 通信；语音使用 ASR / TTS 接口。请求使用搜索、链接阅读、标题和 `latest_reminder` 等扩展，接入服务需支持相应能力。附件实际支持的格式以服务端校验为准。

```text
src/
  app/                 应用布局、主题与全局样式
  components/          聊天、设置、Markdown 等界面组件
  i18n/                中英文文案
  services/
    api/               API 请求、SSE 与协议类型
    chat/              会话、消息分支、本地存储与历史导入导出
    markdown/          Markdown 解析、代码高亮与图表
    speech/            录音与朗读
  utils/               通用工具
```

## 许可证

[MIT](LICENSE)。构建会将许可证复制到 `dist/LICENSE`，分发时请一并保留；第三方依赖遵循各自的许可证。
