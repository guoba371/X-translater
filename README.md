# 对读 · X（Twitter）中英对照

在 X（Twitter）的时间线上，给每条英文推文加一条中文译文，原文和译文上下对读。
三种显示方式随时切换：**原文 / 双语 / 译文**。

![时间线效果](docs/timeline-light.png)

| 设置面板 · 浅色 | 设置面板 · 暗色 | 时间线 · 暗色 |
| --- | --- | --- |
| ![面板](docs/popup.png) | ![面板暗色](docs/popup-dark.png) | ![时间线暗色](docs/timeline-dark.png) |

---

## 它解决什么问题

在 X 上读英文，最烦的不是读不懂，是**眼睛一直在两种语言之间来回跳**：

- 用 X 自带的「翻译推文」，原文会被替换掉，想核对一句原文就得来回点；
- 用网页翻译插件，整页都被翻，用户名、按钮、菜单全成了中文，界面反而看不懂了；
- 一条推文翻完，下一条还要再点一次。

这个扩展只做一件事：**只翻推文正文，译文紧跟在原文下面**，其余界面一个字不动。

## 安装

> 不需要编译，不需要命令行，也不需要 Chrome 商店账号。

### 第一步：下载

打开 **[Releases 页面](https://github.com/guoba371/X-translater/releases/latest)**，
下载 `X-translater-v1.1.0.zip`（只含扩展本体，体积小，推荐）。

也可以在仓库首页点绿色的 **Code** 按钮 → **Download ZIP**，下载完整源码包
（含开发与测试脚本，多了 `tools/` 目录）。

### 第二步：解压

把下载到的 zip 解压到**一个不会被你随手删掉的地方**，
比如 `D:\Extensions\X-translater`。

> ⚠️ 解压出来的文件夹**不能删**。Chrome 是直接从那个文件夹读取扩展的，
> 删了扩展就失效了。放在桌面或下载文件夹里，很容易在某次清理时被误删。

### 第三步：装进 Chrome

1. 打开 Chrome，地址栏输入 `chrome://extensions` 回车；
2. 打开右上角的 **开发者模式** 开关；
3. 点左上角出现的 **加载已解压的扩展程序**；
4. 选中**包含 `manifest.json` 的那一层文件夹**（解压后可能是 `X-translater`
   或 `X-translater-main`，点进去应该能直接看到 `manifest.json`、`src`、`icons`）。

装好后工具栏会出现一个「对读」图标，扩展列表里能看到「对读 · Twitter 中英对照」。

### 第四步：打开 X

访问 [x.com](https://x.com)，推文下面就会出现中文译文。**装完需要刷新一次页面**，
已经打开的 X 标签页不会自动生效。

### 更新到新版本

1. 重新下载 ZIP 并解压，**覆盖**掉旧文件夹里的内容；
2. 回到 `chrome://extensions`，在「对读」卡片上点 **刷新** 按钮（↻）；
3. 回到 X 按 `F5` 刷新页面。

### 其他浏览器

Edge、Brave、Arc 等 Chromium 内核浏览器同样可用，步骤一致（`edge://extensions`），
需要把「开发人员模式」打开。Firefox 不支持这个包。

> 需要 Chrome 109 或更高版本（Manifest V3 + `storage.session`）。

## 用法

| 操作 | 效果 |
| --- | --- |
| 点工具栏的「对读」图标 | 打开设置面板 |
| `Alt` + `T` | 循环切换 原文 → 双语 → 译文 |
| 点译文左侧那条细竖线 | 折叠 / 展开这一条译文 |

**三种显示方式**

- **原文** — 关掉扩展的效果，就是平常的 X。不发送任何翻译请求。
- **双语** — 原文在上，译文紧跟在下面（默认）。
- **译文** — 只留译文，原文收起。已经是中文的推文不翻译，原文照常显示。

**两个设置**

- **译入语言** — 简体中文 / 繁體中文 / English / 日本語 / 한국어。改完已显示的译文会立刻重翻。
- **跳过中文推文** — 默认开启。只在**译入中文**时生效：已经是中文的内容不再走一次翻译，省一次请求。
  译入英文 / 日文时，中文推文正是要翻译的对象，不会被跳过。

## 它怎么工作

```
页面推文 ──► content script ──► background（翻译 + 缓存）──► Google 翻译
                │
                └─ 插入 .dy-box（译文框）
```

- 只挑推文正文，图片、按钮、用户名一概不碰。正文容器有两套写法：2026 版 X 用
  `text-body / text-lead` 样式类（新版已不再输出 `data-testid`），旧版用
  `[data-testid="tweetText"]`，两套都在匹配范围内，命中任一个即可工作。
- 用 `IntersectionObserver` 懒翻译：滚动到附近才发请求，一次最多两个并发。
- 译文缓存在 `chrome.storage.session` 里，切页面、切换模式不重复请求；**关掉浏览器即清空**，不落盘。
- 请求失败时译文位置显示一条提示，点一下细竖线重试。
- 样式只用 `currentColor` 和透明度，自动跟随 X 的浅色 / 深色主题。

## 隐私

- 只把**推文正文**发给 Google 翻译接口（`clients5.google.com`，失败时回退
  `translate.googleapis.com`），不发送账号、Cookie 或页面其他内容。
- 不需要登录、不需要 API Key、不收集任何数据、没有自己的服务器。
- 译文只存在当前浏览会话的内存里。
- 全部代码开源在本仓库，可直接审阅。

## 常见问题

**译文全都没出现，也没有任何报错？**

几乎都是 X 改版导致正文选择器失效（2026 版就把 `data-testid` 整个删了，本扩展据此更新到
1.1.0）。打开 F12 → Console，如果看到
`[对读] 页面上有推文，但没找到正文容器`，就是这一类问题，请提 Issue。

**译文位置显示「译文没取到，点左侧细线重试」？**

翻译请求失败了，最常见的原因是没有连上 Google。本扩展调用的是 Google 翻译的公开接口，
**所在网络必须能访问 Google**（在中国大陆通常需要代理）。检查代理是否覆盖了
`*.googleapis.com` 和 `clients5.google.com` 这两个域名，然后点左侧细线重试。

**面板显示「原文」，一条译文都没有？**

那是三态开关处在关闭状态，点面板里的「双语」即可。

**刚装好没反应？**

刷新一次 X 页面。扩展只在页面加载时注入，已经开着的标签页不会自动生效。

**Chrome 提示扩展已损坏 / 图标变灰？**

多半是解压出来的文件夹被移动或删除了。重新下载解压，再「加载已解压的扩展程序」一次。

## 已知限制

- 依赖 Google 翻译的**非官方公开接口**，没有 SLA。Google 调整策略时可能限流或失效。
- 只覆盖 X 网页版（`x.com` / `twitter.com`），不含移动 App。
- 逐条翻译，不看上下文。一条长 thread 的术语和语气可能不统一。
- 图片里的文字不翻译。

## 开发与测试

```bash
cd tools
npm install
node test-content.js   # jsdom 行为测试，12 项
node e2e.js            # 真 Chrome 端到端测试，19 项
```

`e2e.js` 会启动一个 headless Chrome，通过 CDP 的 `Extensions.loadUnpacked` 装上扩展
（Chrome 130+ 起 `--load-extension` 命令行参数已被移除，只能走这条路径），
再用请求拦截把 `https://x.com/home` 换成本地的模拟时间线，验证注入、跳过中文、
三态切换、折叠、缓存、切换译入语言和面板布局。

> `test-content.js` 会真的请求 Google，网络不通时会卡在 loading；只想验证 DOM 逻辑时用
> `OFFLINE=1 node test-content.js`。

重新生成图标（需要 Pillow）：

```bash
python tools/make_icons.py
```

## 目录结构

```
manifest.json          扩展清单（含固定 key，扩展 ID 可复现）
src/
  shared.js            设置、消息名、中文判定（background / content / popup 共用）
  background.js        翻译请求、节流、双层缓存、快捷键
  content.js           找推文、懒翻译、插入译文框、模式切换
  content.css          译文框样式（跟随 X 主题）
  popup.html/css/js    设置面板
icons/                 16 / 32 / 48 / 128 图标
docs/                  截图
tools/
  e2e.js               真实 Chrome 端到端测试（19 项断言）
  test-content.js      jsdom 行为测试（12 项断言）
  shots.js             重新生成 docs/ 里的截图
  make_icons.py        重新生成图标
  make-key.js          重新生成 manifest.key
  fixtures/            测试用的模拟时间线（含暗色主题）
```

## 反馈

发现 X 又改版、译文不出现了，欢迎提
[Issue](https://github.com/guoba371/X-translater/issues)，附上：
浏览器版本、X 页面截图、F12 Console 里的报错（尤其是 `[对读]` 开头的那条）。

## 许可

[MIT](LICENSE) © 2026 guoba371

可自由使用、修改、分发、商用，保留版权声明即可。

---

本项目与 X Corp.、Google 均无隶属关系。「X」「Twitter」是其各自所有者的商标，
此处仅用于说明适用范围。

