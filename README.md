# Lens 双语翻译

[下载安装包 v1.2.0（ZIP，约 10 MB）](https://raw.githubusercontent.com/wzj1213/lens-translate/main/downloads/lens-translate-1.2.0.zip) · [English guide](README.en.md) · [构建与测试](https://github.com/wzj1213/lens-translate/actions/workflows/check.yml)

在 Chrome 里读外语文章，原文和译文逐段对照。选中一句话、轻按 Alt 翻译一段，或让 Lens 随着滚动翻译整个网站。也能翻译输入框草稿、YouTube 字幕、PDF、扫描页和截图。

![示例文章，英文正文下方是绿色译文，右下角是可拖动的翻译按钮](docs/images/bilingual-reading.png)

## 安装和升级

1. **下载并解压**上方安装包。解压到准备长期保留的文件夹，打开后要能直接看到 `manifest.json`。直接安装无需 Node.js。
2. 在桌面 Chrome 114 或更高版本打开 `chrome://extensions`，打开右上角的「开发者模式」，点「加载已解压的扩展程序」，选中这层文件夹。
3. 点工具栏的拼图图标，固定「Lens 双语翻译」。刷新安装前已经打开的网页。

**从旧版升级**时，建议先在「设置 → 备份」导出配置。把旧扩展目录移到别处留作备份，将新版完整解压到原路径，确保目录没有多套一层。在扩展管理页点 Lens 卡片上的重新加载，再刷新网页。保留原安装记录，避免丢失设置。

<details>
<summary>核对 v1.2.0 安装包的 SHA-256</summary>

`184f31f0c3f07b2f4ab4681d5c921e2a6314e46bec8b374632cf97a93bd64a93`

macOS 使用 `shasum -a 256 lens-translate-1.2.0.zip`，Linux 使用 `sha256sum lens-translate-1.2.0.zip`，Windows PowerShell 使用 `Get-FileHash .\lens-translate-1.2.0.zip -Algorithm SHA256`。如果校验值不同，请重新下载。

</details>

## 第一次翻译

桌面 Chrome 138 或更高版本可以先试**内置翻译**，无需 API Key。打开一篇 [英文文章](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Introduction)，点 Lens 图标。确认「阅读目标语言」为简体中文，点「翻译当前页面」。如果网页提示「下载语言包」，点它并等待下载完成。看到每段下方出现译文就成功了。点「显示原文」可以还原。

<img src="docs/images/open-settings.png" width="358" alt="Lens 弹窗。顶部可选阅读目标语言，右上角齿轮进入设置，绿色主按钮翻译当前页面">

内置翻译需要安全网页和受支持的语言对，设备或浏览器策略也会影响可用性。点弹窗右上角齿轮，在「接入」点「测试连接」可以检查当前语言对。[Chrome 内置翻译说明](https://developer.chrome.com/docs/ai/translator-api)

## 接入自己的模型

想结合原句查词、为长文统一术语，或内置翻译不可用时，可以接入本机或云端模型。**先点齿轮 → 接入 → 当前使用 → 配置的模型**，下方才会显示服务预设和密钥等字段。

| 服务预设 | 需要先准备什么 | 默认 Endpoint | Model |
| --- | --- | --- | --- |
| [DeepSeek](https://api-docs.deepseek.com/zh-cn/) | [创建 API Key](https://platform.deepseek.com/api_keys) 并确认账户有额度 | `https://api.deepseek.com/chat/completions` | 预填 `deepseek-flash`，也可选账户可用的模型 |
| [Ollama](https://docs.ollama.com/api/openai-compatibility) | [安装并启动 Ollama](https://ollama.com/download)，下载模型 | `http://localhost:11434/v1` | 选本机已安装的完整名称 |
| [LM Studio](https://lmstudio.ai/docs/developer/openai-compat) | 加载模型并启动本机服务 | `http://localhost:1234/v1` | 选服务实际提供的模型 ID |

1. 选择服务预设，核对接口和端口。在 API Key 栏填写密钥。本机服务未启用鉴权时留空。云端测试和翻译会使用服务商账户额度。
2. 点「读取模型列表」并选择模型，或直接输入完整模型 ID。只在点这个按钮时查询服务端列表。列表读取失败时也可手填。
3. 点右上角「测试连接」，看到「连接正常」和测试译文后再点 **「保存配置」**。回到网页重新翻译。要切回本机内置翻译，把「当前使用」改回「Chrome 内置翻译」并保存。

![DeepSeek 接入示例。服务预设已填写请求地址和模型，密钥栏留空，底部显示实际请求路径](docs/images/provider-setup.png)

<details>
<summary>Ollama 第一次下载模型，或遇到 403</summary>

在运行 Chrome 的电脑上打开终端，下载一个模型并检查名称。以下以 [qwen2.5:7b](https://ollama.com/library/qwen2.5:7b) 为例。

```sh
ollama pull qwen2.5:7b
ollama ls
```

若服务返回 `403`，在 `chrome://extensions` 复制 Lens 的扩展 ID，按 [Ollama 浏览器来源配置](https://docs.ollama.com/faq#how-can-i-allow-additional-web-origins-to-access-ollama) 将 `chrome-extension://你的扩展ID` 添加到 `OLLAMA_ORIGINS`，重启 Ollama。macOS 桌面版可先替换命令里的扩展 ID，再运行下面的命令。已有的其他来源请以逗号分隔一并保留，随后从菜单栏退出并重开 Ollama。[各系统环境变量设置](https://docs.ollama.com/faq#how-do-i-configure-ollama-server)

```sh
launchctl setenv OLLAMA_ORIGINS "chrome-extension://你的扩展ID"
```

</details>

其他服务可选对应预设或「自定义」，使用 OpenAI 兼容的 Chat Completions 或 Anthropic 的 Messages 协议。填写 API 基础地址或完整请求地址，在表单底部核对实际路径。切换到另一服务来源时，Lens 会清空密钥栏。

## 网页、字幕与写作

| 想做什么 | 怎么操作 |
| --- | --- |
| 翻译整页 | 点悬浮按钮「译」或按 `Alt+T`，再按一次还原。可拖动按钮，隐藏后在弹窗重新打开「悬浮按钮」。 |
| 读长文 | 翻译中打开弹窗查看进度，点「停止」保留已完成段落。服务恢复后可点「重试失败段落」。切换「双语对照」和「仅显示译文」会复用现有译文。 |
| 只翻一个段落 | 鼠标指向段落，轻按一次 Alt 显示，再按一次收起。「设置 → 翻译」可以改用 Shift 或关闭。 |
| 查一个词 | 选中文字点「翻译选中文本」，或按 `Alt+S`。支持复制和朗读。启用原句上下文时，模型可以解释词义。Chrome 内置模式分别翻译选词和原句。 |
| 改变语言 | 弹窗有 22 个预设，选「更多语言…」可直接输入 `pt-BR` 等语言代码。模型也可用语言名称。阅读与写作语言独立设置。 |
| 读 GitHub 讨论 | 在 issue 或 PR 里翻译页面，优先读取标题、描述和评论，跳过代码和差异区域。 |
| 统一术语 | 在「设置 → 翻译 → 术语表」每行填一组 `cache=缓存`，最多 200 条。`#` 开头为注释。仅发送与当前请求匹配的词条，手填译法优先。 |
| 翻译草稿 | 右键输入框，选「翻译当前输入框」。默认译成英语，`/ja 明天见` 会临时译成日语。翻译时继续编辑会取消替换。在未改动的输入框里按 Esc 或选「恢复输入框原稿」可撤销。 |
| 看 YouTube | 在有字幕的视频开启 CC，再点 Lens 弹窗的「开启双语字幕」。跳转进度会丢弃旧译文。需要视频提供字幕，Lens 不转录音频。 |

macOS 用 Option 代替 Alt。在 `chrome://extensions/shortcuts` 修改快捷键，也可给恢复原文、输入框翻译、打开划词工具条等操作分配快捷键。

### 自动翻译与站点例外

默认关闭自动翻译。要边滚动边翻译，在目标网站打开弹窗，开启域名旁的「自动翻译」。点「显示原文」只暂停当前页面，可点「恢复本页自动翻译」。要更改长期规则，在弹窗关闭开关或进入「设置 → 站点」，添加、搜索和删除规则。站点变更立即保存。

- 网页自动翻译按域名匹配，也作用于子域名。粘贴完整网址时只保留主机名。下图的 `example.com` 总是翻译，而更具体的 `news.example.com` 不自动翻译。
- 「本站划词工具条」区分协议、主机和端口。选「手动」后先选文字，再用右键菜单「打开划词工具条」。选「关闭」仍能使用 `Alt+S`。

![站点设置中的父域名和子域名例外，以及只对 HTTPS 来源生效的划词工具条规则](docs/images/site-rules.png)

## PDF、扫描页和截图

打开弹窗的 **「PDF 与图片阅读器」**，选择或拖入文件。支持不超过 100 MB 的 PDF 和不超过 24 MB 的图片。打开常见 PDF 链接时，弹窗会提供「用 Lens 打开此 PDF」。需要登录或无法读取的文件，请先保存到本机。

- **有文字层的 PDF** 可直接点选段落，或选「翻译整页」翻译当前页。用左右方向键翻页，输入页码后回车跳转。点击缩放百分比可恢复适应宽度。
- **扫描页和图片** 在本机识别英文、简体中文或日文。在扫描页选「识别文字」，有文字层但要读图时选「识别本页图片」。网页图片可右键选「识别并翻译图片」。默认在识别后翻译，想先校对请开启「设置 → 翻译 → 模型请求与文字识别 → 图片和扫描页先核对识别结果，再手动翻译」。
- **粘贴截图** 时总会先停下来等你核对。直接编辑「原文」，按 `Ctrl+Enter` 或 `⌘+Enter` 翻译。点「取消」或按 Esc 可以中止。译文旁的语言选择只作用于当前文件，打开下一份文件会回到阅读目标语言。

![阅读器里点选 PDF 段落，左侧保留原有排版，右侧可以编辑原文、切换语言和复制译文](docs/images/pdf-reader.png)

<details>
<summary>查看扫描页识别与翻译示例</summary>

![扫描页上的三行英文经本机识别后显示在原文框，下方显示演示译文](docs/images/scan.png)

</details>

截图使用示例网页、自制 PDF 和演示译文。实际识别和翻译效果取决于原件清晰度、语言对和所选引擎。

## 遇到问题

| 现象 | 解决办法 |
| --- | --- |
| 提示缺少清单文件 | 确认已解压安装包，并选中直接包含 `manifest.json` 的文件夹。如果下载的是仓库源码，按下方步骤构建后选 `dist/`。 |
| 没有译文 | 先刷新网页，试一段与目标语言不同的普通正文。默认跳过已是目标语言的文本。Chrome 内部页和扩展商店页面无法注入译文。 |
| 语言包一直未完成 | 检查网络、浏览器版本和组织策略，重试「测试连接」或换语言对。也可以手动选择模型。Lens 不会自动把内容转给云端。 |
| `401`、`403` 或模型不存在 | 核对账户权限、服务预设、密钥和模型 ID。本地 Ollama 还要检查允许的来源。测试成功后记得点「保存配置」。 |
| 自建服务连接失败 | 确认服务已启动，检查端口和设置页底部的请求路径。模型接口拒绝重定向，需填写最终的 API 地址。 |
| `429` 或本机模型超时 | 在「翻译 → 速度与并发」降低最大并发请求数。本机可先试 1，大模型首次加载较慢时适当调高请求超时。 |
| 图片识别为空 | 选对原文语言，换清晰的 PNG 或 JPEG。无法直接读取网页图片时，粘贴截图或从本机选择文件。 |

## 数据与权限

- **Chrome 内置模式**在本机翻译，语言包由 Chrome 下载。PDF 解析和图片文字识别也在本机完成。读取在线文件时会访问原地址，阅读器不携带浏览器登录凭据。
- **模型模式**会把待翻译的文字、目标语言和匹配术语直接发往你配置的服务。图片和 PDF 只提交提取或选中的文字。可在「翻译 → 模型请求与文字识别」独立关闭网页标题、域名及选词原句，以及长网页共用术语表。启用共用术语表时，长文会额外提交最多 5,500 个字符的节选，供模型提取主题和最多 12 个术语。
- **联系方式**默认在本机替换常见邮箱和电话号码，在对应的译文中恢复。格式识别有局限，不能保证隐藏所有个人资料。处理敏感文件时，请使用合适的本机引擎，并在翻译前检查原文。
- **设置与缓存**保存在当前浏览器。API Key 保存在本机扩展存储，模型请求由后台发送。译文缓存默认开启，默认保留 30 天、上限 8,000 条。可在「翻译 → 缓存」查看用量、清空或关闭。
- **备份**默认导出已保存的设置和站点规则，不含 API Key 和译文缓存。勾选包含 API Key 时会写入明文。导入前先核对预览中的服务、密钥处理方式和自动翻译规则，再确认替换。换设备通常要重新填写密钥。分享配置前也要检查接口、术语表和域名。
- **权限**用于读取 HTTP/HTTPS 网页、在当前标签页展示译文、连接所选接口、提供右键菜单和侧栏、保存设置及较大的本机译文缓存。[查看权限清单](static/manifest.json)

## 从源码开发

使用 [Node.js](https://nodejs.org/zh-cn/download) 22.13+，持续集成使用 Node.js 24。在仓库根目录运行以下命令。

```sh
npm ci
npm run check
```

`check` 会检查类型、运行单元测试并构建 `dist/`。在 Chrome 中加载该目录。开发时可用 `npm run watch`，修改后在扩展管理页重新加载 Lens 并刷新测试网页。

```sh
npx playwright-core install --no-shell chromium
npm run test:browser
npm run package
```

浏览器测试使用临时配置、本机模拟服务和示例页面，无需个人密钥。也可通过 `CHROMIUM_PATH` 指定 Chromium 或 Chrome for Testing 的可执行文件。打包命令会重新构建，逐文件核对 ZIP 与 `dist/` 并打印 SHA-256。CI 还会解压并测试生成的安装包。

贡献网页适配时请编辑 [siteProfiles.json](src/features/translate/content/siteProfiles.json)，按 `host`、`path`、`include` 和 `exclude` 指定网站、路径、正文与排除区域。在 PR 中附上可复现的网址和预期效果。

[MIT 许可证](LICENSE) · [第三方组件与授权](THIRD_PARTY_NOTICES.md)
