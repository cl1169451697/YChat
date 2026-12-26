<div align="center">

<img src="build/icon.png" alt="YChat 图标" width="92" height="92" />

# YChat（Y信）

### **只要会用微信，就会用多模型协作。**

把 Codex、Antigravity、Claude Code 与各类标准 API / 本地 Ollama 设为微信好友，拉进同一个项目群，`@` 点名接力干活、引用核对审查、浅色看 Diff、不满意一键安全撤回。

<p>
  <a href="https://github.com/coderwhy/YChat/releases/tag/v0.1.0"><img src="https://img.shields.io/badge/Release-v0.1.0-07C160?style=flat-square" alt="v0.1.0 Release" /></a>
  <img src="https://img.shields.io/badge/macOS-arm64-111111?style=flat-square&logo=apple&logoColor=white" alt="macOS arm64" />
  <img src="https://img.shields.io/badge/Windows-x64-0078D4?style=flat-square&logo=windows&logoColor=white" alt="Windows x64" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-4C8BF5?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <strong><a href="https://github.com/coderwhy/YChat/releases/tag/v0.1.0">立即下载 YChat v0.1.0（macOS / Windows）→</a></strong>
  &nbsp;·&nbsp;
  <a href="#为什么选择-ychat">为什么选择 YChat</a>
  &nbsp;·&nbsp;
  <a href="#核心场景实机一览">实机一览</a>
  &nbsp;·&nbsp;
  <a href="#立即下载与上手指南">3 步上手</a>
  &nbsp;·&nbsp;
  <a href="#本地开发与构建">本地构建</a>
</p>

</div>

---

<p align="center">
  <img src="docs/assets/hero-group-relay.png" alt="YChat 主界面：微信 4.0 三栏多模型群聊 @ 接力、引用卡片、折叠执行态与白底 Diff 摘要卡片" width="100%" />
</p>

<p align="center">
  <sub>熟悉得像微信 4.0，但群里坐着不同模型与分工的 AI 专家——显式 <code>@</code> 点名接力、引用锁定版本、单行折叠执行态与浅色 Diff 卡片一目了然。</sub>
</p>

## 为什么选择 YChat？

大多数人每天在多个 AI 网页窗口之间来回复制粘贴；而极客向多 Agent 终端工具又充满黑框命令行、YAML 配置和失控循环的焦虑。**YChat 用大家最熟悉的微信三栏交互，把「多模型工程协作」做成了打开就会用的桌面软件。**

| 对比维度 | 普通 AI 聊天窗口 | 极客多 Agent 终端工具 | **YChat（Y信）** |
| :--- | :--- | :--- | :--- |
| **学习与使用门槛** | 低，但单窗口难组织多角色协作 | 高，需记忆命令、YAML 与终端参数 | **零门槛微信 4.0 三栏体验**，零黑框压迫、零温度/Top-P 调参滑块 |
| **多模型接力方式** | 手动复制粘贴上下文切来切去 | 自动编排容易互相刷屏或跑偏死循环 | **显式 `@` 点名 + 引用锁定版本**，人来掌舵每轮接力，绝不误触发 |
| **角色人设与记忆** | 提示词散落各处，记忆混在一起 | 配置分散在工程文件或黑盒缓存中 | **同模型可捏多角色**，每人独立一份人类可读可改的 `memory.md` |
| **模型与计费方式** | 单一厂商或重复购买多份会员 | 往往强制绑定 API Key 按量付费 | **本机 CLI 订阅 + 标准 API + 本地 Ollama 统一接入**，绝不静默切付费 |
| **项目文件安全** | 无工程读写能力，需手动粘代码 | 全自动改盘风险高，回退成本大 | **默认只读 + 写前二次确认 + 跨群目录锁 + 浅色 Diff 与漂移保护撤回** |
| **数据归属与部署** | 历史与记忆留在云端平台 | 依赖多环境配置与原生编译 | **100% 本地存储（SQLite + Markdown）**，macOS / Windows 安装即用 |

### 六大核心优势

1. **极致微信 4.0 减法体验**
   克制的三栏布局、清晰的会话列表与联系人名片、零黑框终端压迫、零温度/Top-P 极客滑块。会发微信消息，就会指挥一支 AI 团队。
2. **真·多模型群聊 `@` 接力**
   把 Codex、Antigravity、Claude Code、各类标准 API 与本地 Ollama 拉进同一个项目群。通过显式 `@` 点名和「引用」回复有序接力——普通群消息只记本地，粘贴的名字、引文或 AI 回复里的 `@` 绝不会自动唤起成员，彻底告别刷屏死循环。
3. **同模型多角色 + 独立可读记忆**
   同一个底层模型也能捏出多个不同头像、分组和人设的“同事”（如架构师、前端、测试、审查员）。每位角色独享一份私有 `memory.md`，本地规则发现偏好后仅给出「建议记住」轻条，经确认才写入；若外部编辑器改了文件，支持并排对比与手动合并。
4. **本机订阅 + API 按量 + 本地模型统一接入**
   macOS 上无缝复用本机已登录的 Codex、Antigravity、Claude Code CLI 订阅，免二次付费；同时全平台支持系统钥匙串（macOS Keychain）/ Windows DPAPI 加密的标准 API 与免密本地 Ollama。界面多处温和标明「本机账号 / API · 按量 / 本地模型」，绝不静默切换到付费服务。
5. **工程级本地安全边界**
   项目目录默认只读；跨群共用同一目录自动加读写锁协调；敏感文件统一拦截；开启「允许本次写文件」后需逐项指定相对路径（最多 8 个）并经过写前原生二次确认；改动生成浅色只读 Diff 卡片，撤回前自动核对前像与文件漂移，防止覆盖你后续的手改代码。全部数据（SQLite + Markdown）100% 留在你的电脑。
6. **macOS & Windows 双端开箱即用**
   直接使用 Node.js 内置 `node:sqlite`，告别原生模块编译烦恼；官方提供 macOS arm64 `.dmg` 与 Windows x64 安装版 / 便携版，下载即用。

---

## 核心场景实机一览

> 以下截图均来自 YChat 生产构建实机窗口（演示数据，无任何外部插件修饰）。

### 1. 同模型多角色与独立私有记忆

在通讯录里按「研发组」「评审组」「产品策划」自由分组，同一底层模型也能创建多个不同分工的“同事”；右侧名片清晰呈现计费来源与专属 `memory.md` 记忆编辑区，角色间彻底隔离。

![YChat 通讯录：自定义分组、同模型多角色分身、计费来源标识与独立 memory.md 记忆编辑器](docs/assets/contacts-personas.png)

### 2. 像加微信好友一样接入标准 API 与本地 Ollama

内置 OpenAI、DeepSeek、Anthropic、Google Gemini、OpenRouter、硅基流动、本地 Ollama 与自定义兼容接口 7+1 预设卡片——自动填地址、零极客参数滑块、密钥经系统钥匙串 / DPAPI 单向加密不回显，连接测试仅做只读元数据检查，不发对话、不扣费，不支持探测的接口也可温和跳过保存。

![YChat 添加 API 好友向导：7+1 服务商预设卡片、自动填地址、系统加密密钥与零消耗只读连接测试](docs/assets/add-api-friend.png)

### 3. 浅色只读 Diff 预览与漂移保护一键撤回

AI 完成受控写盘后，消息下自动附带微信风浅色改动摘要卡片；点击即可逐文件核对红绿行级差异，不满意可一键安全撤回——若文件在写入后已被你手工修改，系统会检测到漂移并自动中止撤回，绝不误伤新代码。

![YChat 浅色只读 Diff 预览弹窗：逐文件红绿行级差异与带漂移保护的一键安全撤回入口](docs/assets/diff-and-rollback.png)

### 4. 单屏微信白卡开箱向导，零门槛上手

首次启动即呈现清爽单屏引导：只读探测本机已安装的 CLI 工具，不发推理、不存账号密码；已就绪服务可一键创建「开发」「审查」两位示例好友，也可直接粘贴 API Key 开聊。

![YChat 首次启动单屏微信白卡开箱向导：本机 CLI 自动只读探测与一键创建示例好友](docs/assets/onboarding.png)

### 5. macOS & Windows 双端原生适配

专为 Windows 桌面适配右上角最小化 / 最大化 / 关闭三键与紧凑 64px 左侧导航栏，与 macOS 共享同样干净克制的微信 4.0 三栏体验与完整群聊协作能力。

![YChat Windows 原生适配界面：右上角窗口三键、64px 紧凑导航栏与多模型代码审查群聊](docs/assets/windows-preview.png)

---

## 立即下载与上手指南

### 下载 YChat v0.1.0

前往 **[YChat v0.1.0 Release 页面](https://github.com/coderwhy/YChat/releases/tag/v0.1.0)** 或直接下载对应平台安装包（同页提供 `mac-SHA256SUMS` 与 `win-SHA256SUMS` 供校验完整性）：

| 平台 | 下载包 | 说明 |
| :--- | :--- | :--- |
| **macOS（Apple 芯片 / arm64）** | [`YChat-arm64.dmg`](https://github.com/coderwhy/YChat/releases/download/v0.1.0/YChat-arm64.dmg) | 挂载后将 `YChat.app` 拖入「应用程序」目录即可；支持本机 CLI（Codex / Antigravity / Claude Code）与标准 API / 本地 Ollama |
| **Windows x64（安装版）** | [`YChat-Install-x64.exe`](https://github.com/coderwhy/YChat/releases/download/v0.1.0/YChat-Install-x64.exe) | 标准安装向导；支持标准 API 与本地 Ollama 聊天，并提供本机 CLI 检测 |
| **Windows x64（便携版）** | [`YChat-Portable-x64.exe`](https://github.com/coderwhy/YChat/releases/download/v0.1.0/YChat-Portable-x64.exe) | 免安装双击即用（数据仍保存在本机用户目录） |

> **首次打开提示**
> - **macOS**：当前开源发布包采用临时签名（未经 Apple 公证）。首次打开如遇安全拦截，请在「访达」中**右键**应用图标选择「打开」，或在「系统设置 → 隐私与安全性」中点击「仍要打开」。
> - **Windows**：当前安装包未购买商业代码签名证书。首次运行如触发 SmartScreen 提示，请点击「**更多信息**」→「**仍要运行**」。
> - **升级建议**：升级版本前请先退出应用，并备份本机完整数据目录。

### 3 步快速开始

1. **打开应用，完成零门槛探测**
   首次启动自动只读检测本机已安装工具（不发消息、不存密码）。macOS 若已登录 Codex / Antigravity（`agy 1.5.5+`）/ Claude Code，验证后可勾选一键创建「开发」「审查」示例好友。
2. **选用本机账号，或添加 API / Ollama 好友**
   点击左上角头像打开「服务与模型」，可随时检测本机服务，或点击「+ 添加 API」接入 OpenAI、DeepSeek、Anthropic、Gemini、OpenRouter、硅基流动或免密本地 Ollama；再到「通讯录」按分组给不同角色设定头像、人设与独立 `memory.md`。
3. **建群 `@` 接力协作**
   在聊天栏点击 `+` 创建项目群并绑定本地目录（首次试用建议选空目录），写好群公告；输入 `@` 点名「开发」给出实现，再在其回复上点击「引用」并 `@` 「审查」检查边界条件。需要落盘时再手动勾选「允许本次写文件」，写前核对确认，写后看 Diff 或一键撤回。

---

## 数据隐私与安全边界

- **本地优先**：聊天记录（SQLite）、角色独立记忆（`memory.md`）与附件索引全部存储在你的本机；API Key 由 macOS 钥匙串或 Windows DPAPI 加密保护，界面仅显示尾四位。
- **清晰披露**：仅当你主动发送消息时，才会向你所选的 CLI 或 API 服务发送当轮消息、角色指令、相关记忆、群公告、引用及获准提供的文件内容；每次 API 发送前均会提示核对接收方、材料与潜在按量费用。请避免向外部模型发送密钥或无权分享的隐私材料。
- **可控写入**：绑定目录与保存群公告均不会自动授权写盘；多群共用同一目录自动加锁防冲突；若任务中断且进程停止状态未核实，目录写锁会保持受保护状态，待你核实后再恢复。
- **独立声明**：YChat 是独立开源项目，与微信及所支持的各模型服务商无任何隶属关系。

---

## 本地开发与构建

源码运行与构建支持 **Node.js 22.16+（22.x / 24.x / 26+）**，推荐使用 **npm 10**。

```sh
# 1. 克隆仓库并安装依赖
git clone https://github.com/coderwhy/YChat.git
cd YChat
npm ci

# 2. 开发模式运行
npm run dev

# 3. 体验生产构建（请先关闭开发窗口）
npm run build && npm run start
```

### 打包桌面安装包

产物输出至 `dist/`（本地构建不会自动发布）：

```sh
# macOS arm64（生成 dist/YChat-arm64.dmg）
npm run build:mac

# Windows x64（生成安装版与便携版 exe）
npm run build:win
```

### 离线质量验证

以下检查均完全离线运行，不会向任何真实模型发送请求：

```sh
npm run typecheck
npm test
npm run verify:electron-sqlite
npm run build
```

如需进一步了解协议设计、界面规范与 macOS 生产窗口验收流程，可阅读[共享契约与接力示例](docs/phase0/contracts.md)、[桌面界面规格](docs/phase0/ui-spec.md)与[验收记录](docs/phase3/stage3-verification.md)。

---

## 开源致谢与许可证

- **致谢**：感谢 [stablyai/orca](https://github.com/stablyai/orca)（MIT）。YChat 在本机 CLI 识别、结构化通信及任务生命周期管理方面参考了 Orca 的开源工程实践。
- **许可证**：本项目采用 [MIT 许可证](LICENSE)。Copyright (c) 2026 coderwhy.
