# Phase 3 并行边界与交接

## 开工条件

三条线从同一 Stage 1 提交各自建工作树。下表是 Stage 2 **唯一写入白名单**，包括新文件、移动目标、测试与夹具。其他路径只读，跨线需求先交协调者，禁止自行修改对方实现、重锁依赖或加兼容别名。所有测试仅使用离线替身和临时私有数据根，禁止真实密钥、推理、发布或推送。

| 归属 | 可写路径 |
| --- | --- |
| Track A · Codex | `src/main/onboarding/**`、`src/main/credentials/**`、`src/main/api-endpoints/**`、`src/main/contacts/**`、`src/main/conversations/**`、`src/main/router/**`、`tests/phase3/data/**` |
| Track B · Codex | `src/main/api-transport/**`、`src/main/platform/**`、`src/main/drivers/**`、`src/main/workspace/**`、`src/main/security/**`、`src/main/runner/index.ts`、`src/main/runner/background.ts`、`src/main/runner/inputs.ts`、`src/main/ipc/workspaces.ts`、`src/main/ipc/native.ts`、`src/main/attachments/**`、`src/main/storage/{store,documents,content,avatars,endpoints}.ts`、`tests/phase3/platform/**`、`tests/phase3/transport/**`、`tests/phase3/packaging/**` |
| Track B · 构建（同一人） | `package.json` 仅 scripts 和打包元数据、`electron-builder.config.cjs`、`build/**`、`scripts/packaging/**`、`.github/workflows/release.yml`、`.gitignore` 仅生成物 |
| Track C · Antigravity | 仅 `src/renderer/**`、`tests/renderer/**`，含渲染用图标、样式、MockYxinClient 和预览夹具。禁止改桌面分发图标及其他测试。 |

特别冻结 `package-lock.json`、所有依赖版本、`src/shared/**`、`src/preload/**`、迁移与 schema、主入口、`app-runtime.ts`、`storage/index.ts`、IPC 注册/校验/桩、`src/main/window/**`、既有测试（C 的渲染测试除外）及窗口验收脚本。B 仅改原生窗口适配和工作区端口内部实现，不扩大权限，不接业务路由。A 用现有 YxinStore / DocumentStore 与只读 CLI 端点接口，API 存储一律放新目录。B 修改底层实现时保持上述签名和旧语义。任何未列出的接线由 Stage 3 集成。

## 冻结接口

- 直接导入 [ApiV3](../../src/shared/contracts/phase3.ts)、[IPC 与 ErrorCode](../../src/shared/contracts/ipc.ts)。46 个公开方法白名单由 [IPC 测试](../../tests/foundation/ipc.test.ts) 锁定。所有调用返回 Result，缺服务时为 `INTERNAL / NOT_IMPLEMENTED`，禁止静默降级。新增订阅返回幂等注销函数。开箱、端点及健康变化复用无参数 subscribeChats 失效通知，重读相应状态，不改变聊天事件序号。
- [输入校验](../../src/shared/contracts/phase3-input.ts) 只负责结构和静态约束。每条线需用自身替身验证权限、修订及异步失效。主进程输出只构造白名单字段，通过 [API 回包校验](../../src/main/ipc/api-results.ts)。无请求者可传入任意头、探测路径、窗口标识、模型测试内容或付费回退参数。
- A 的 `onboarding/index.ts` 提供 ApiV3 的 onboarding 组，`api-endpoints/index.ts` 提供 endpoint 组中除 check 之外的五个方法，`conversations` 提供 V3 snapshot 和 messages 组。check 仍只检测三 CLI。B 的 `api-transport/index.ts` 提供元数据探测和流式发送，`platform` 提供本机兼容能力。两条线通过下述主进程函数签名和注入替身开发，Stage 2 不互相 import 未合并模块。
- C 的 YxinClient 与 MockYxinClient 对齐 ApiV3。公开方法名为 `onboarding.read()`、`onboarding.detectCli({})`、`onboarding.complete({mode})`、`endpoint.listApi()`、`endpoint.apply`、`endpoint.testApi`、`endpoint.inspectDelete`、`endpoint.deleteApi`、`messages.listBefore`、`messages.loadAround`、`app.info()`、`app.onMenuAction`、`window.minimize()`、`window.toggleMaximize()`、`window.close()`、`window.onStateChanged`。消息发送仍用单数 `message.send`。

### A 与 B 的主进程交接

下列端口仅在主进程内部注入，严禁挂到 preload。A 负责生命周期、手势和修订复核，B 负责协议、地址与网络。第三阶段由集成者连接现有派发、取消、权限与目录通知。

```ts
// ApiConfig、TestResult、Scan、Result 取自 shared/contracts
type ResolveKey = () => Promise<string>
type Target = ApiConfig & { resolveKey?: ResolveKey }
type DetectCli = (signal: AbortSignal) => Promise<Result<Scan>>
type ValidateBase = (config: ApiConfig) => Result<void>
type ProbeMetadata = (target: Target, signal: AbortSignal) => Promise<Result<TestResult>>
type StreamChat = (target: Target, input: readonly {
  role: 'system' | 'user' | 'assistant'
  text: string
}[], signal: AbortSignal, onText: (text: string) => Promise<void>) => Promise<Result<void>>
```

A 以 DetectCli、ValidateBase、ProbeMetadata 为依赖。B 提供三个函数及 StreamChat，调用前不从 A 取明文。A 生成只在当前请求有效的 resolveKey，绑定真实端点、规范地址、协议、存活期和版本。回环不传此函数。B 完成地址校验和对端核对后才为请求头短暂调用。超时、取消、导航、销毁或已过期均须终止且不得提交迟到结果。StreamChat 的输入由集成方按已授权范围生成，输出按序等待写入，严禁透传原始异常、工具请求与凭证。不能证明安全则拒绝。

## Track A 验收

1. 旧用户（含归档或仅有会话）跳过，三 CLI 只读开箱，示例双联系人同事务，幂等完成。首个 API 保存成功同事务完成引导。主进程维护 `app_state`。
2. Electron safeStorage 在 macOS 使用 Keychain、Windows 使用 DPAPI。真实系统授权由用户处理，自动化只用假值。不可用拒存，独立密文文件轮换和失败回收，不记录明文。复用 endpoints 与 api_endpoint_settings，family 与协议的转换见 [架构 §4](architecture-and-contracts.md)。归档清空 secret_preview，替换旧引用。secret 仅支持 replace、keep、none，投影为 secretPreview 尾四位或 null。
3. inspectDelete 返回前五位、总数、可用替代项、rev、60 秒单次 reviewId 和 disposition。deleteApi 重验用户、窗口、依赖、手势与修订。任意关联含历史和归档联系人只能归档服务，保留会话、人设、记忆、成员、头像和引用。清理未完成返回 pending。
4. 首屏和 listBefore 默认 50，limit 1–100，按 msg_seq 排他向前。loadAround 仅用于可见引用，默认半径 25、最大 50。用 SQL 先限定页再取关联数据，测试 501 和 2000 条、重复序号防护、近边界、过期请求、授权和订阅水位。Stage 1 的 extendServices 仅裁切旧快照，Stage 3 换入 A 的实现，旧 V2 全量读取保持原行为。

## Track B 验收

1. OpenAI 兼容（含 DeepSeek、OpenRouter、SiliconFlow、Ollama）、Anthropic Messages、Google Gemini 原生，标准流、完成标记、分片、额度、超时与取消。实现静态地址校验、DNS 与对端固定、SSRF 防护和重定向拒绝。仅一次免费元数据 GET，Ollama 用同源 /api/tags，其他用版本化 /models。404、405 或明确不支持返回 skipped_unsupported 与 SKIP_METADATA_MESSAGE，绝无生成、重试、授权扩大或计费回退。用假传输记录 GET 数量及零 POST。
2. 参考 MIT [Orca](https://github.com/stablyai/orca/tree/d8f7192bb82a4897bca41e8587f45733a80da661) 的 [Windows 命令发现](https://github.com/stablyai/orca/blob/d8f7192bb82a4897bca41e8587f45733a80da661/src/main/windows/windows-command-paths.ts)、[PATH 处理](https://github.com/stablyai/orca/blob/d8f7192bb82a4897bca41e8587f45733a80da661/src/main/pty/environment/windows-discovery-path.ts) 和 [进程树终止](https://github.com/stablyai/orca/blob/d8f7192bb82a4897bca41e8587f45733a80da661/src/main/pty/process-retirement/windows-process-tree-kill.ts)。直接复用源码时保留 MIT 许可与版权声明。大小写不敏感合并 PATH，拒相对项，检查可信 .exe 和包装入口，禁止拼接 shell。旧库 cli_path 非空时必须以 / 开头。Windows 盘符路径可编码为 `/C:/…`，由 EndpointStore 在读写边界转换，拒不确定路径并测试往返。运行前复验目标、物理身份与签名策略。固定系统目录下的 taskkill.exe，参数数组 `/PID <pid> /T /F`，核对受管进程身份并限时，不能确认退出则保持阻塞。
3. Windows 工作区物理锁、ACL、文件标识、链接、大小写、根路径、目录同步与异常恢复。去除 Windows 对 `/usr/bin/python3` 的依赖，纯 Node 实现跨平台原子写入、交换与回滚。不能把两次非原子 rename 当原子交换。故障注入覆盖竞态和中断，拒绝丢失原件或无证据释放锁。沿用 [Orca 窗口分支](https://github.com/stablyai/orca/blob/d8f7192bb82a4897bca41e8587f45733a80da661/src/main/window/full-window-options.ts) 的平台隔离，Stage 1 已落地，B 不改窗口白名单。
4. 参考 [Orca 打包配置](https://github.com/stablyai/orca/blob/d8f7192bb82a4897bca41e8587f45733a80da661/config/electron-builder.config.cjs)。默认 asar，只有必须真实落盘的文件按精确路径 asarUnpack。验证归档、内联 SQL、zod、单文件 preload 与渲染资源。图标由脚本生成 ICNS / ICO。配置 macOS arm64 临时签名 .app / .dmg，正式 Developer ID、公证仅预留。Windows x64 生成 NSIS 与 Portable。release.yml 双 job 固定 macos-14 和 windows-latest，分别执行 npm ci、typecheck、test、verify:electron-sqlite、build、打包、离线冒烟与产物校验。仅归档构建结果，禁自动发布。工作流执行情况与本机交叉构建分开报告。

### Stage 1 本机打包探测记录

macOS arm64，Node 22.21.1，npm 10.9.4，Electron 45.8.2。electron-builder 26.18.0 固定在 devDependencies，生产依赖树仍为 React、React DOM、scheduler、zod，SQLite 来自 Electron 的 node:sqlite，无新增生产原生插件。用独立临时 JS 配置调用 builder 的 build，`publish:'never'`、`asar:true`、`npmRebuild:false`，文件仅 out 和包清单，默认图标。探测使用基线构建输出验证打包工具能力，未提交试验包或配置。

| 目标 | 实测与限制 |
| --- | --- |
| macOS arm64 | `mac.identity:'-'`、`hardenedRuntime:false`、`notarize:false`、`CSC_IDENTITY_AUTO_DISCOVERY=false`，生成 YChat.app 及 DMG。codesign 深度严格验证通过，Mach-O arm64，adhoc，hdiutil 校验通过。未公证，未做安装包窗口冒烟。 |
| Windows x64 | 本机未安装系统 Wine，`win.signExecutable:false`，产出 win-unpacked 和 NSIS。通用文件名 Setup.exe 引发 NSIS 9000，改用 YChat-Install-x64.exe。Portable 默认高压缩占用较大，停止此轮压缩，复用 win-unpacked 并用 `compression:'store'` 生成 YChat-Portable-x64.exe。两种外壳均为 Nullsoft PE32，内层 YChat.exe 为 PE32+ x86-64。未签名、未在 Windows 安装或运行，必须在 Windows runner 独立验收。 |

## Track C 验收

按 [UI 规格](ui-spec.md) 交付单屏开箱、七预设「添加 API 好友」、紧凑三组服务浮层与三类计费标记。跳过测试可直接保存，不标为可用。删除按票据 disposition 显示后果，名片提示重新选择。500+ 分页、引用定位、右上角回底轻胶囊与红线 13–15 均需渲染回归。win32 顶栏严格用窗口白名单，darwin 保持 64px 侧栏与原生交通灯。两组 mock 预览分别为 `?mock=1` 与 `?mock=1&platform=win32`。Mock 只用假数据，禁止真实 IPC、联网、令牌回显与宿主窗口副作用。

## Stage 1 交接证据

- `npm run typecheck`、`npm test`（36 个文件，441 原有 + 35 新增 = 476 通过，无失败或跳过）、`npm run verify:electron-sqlite`、`npm run build` 均通过。生产依赖树未变化，锁文件离线 npm ci dry-run 通过。
- 真实 Electron 45.8.2 主进程使用 SQLite 3.54.1 磁盘 WAL。46 表 56 行与 49 表 58 行两套 v3 夹具分别升级至 48 表和 51 表，5 视图保全，原有对象、逐行内容、备份、外键拒绝、阻塞租约及重开检查均通过。
- 单独以当前生产构建输出和临时用户目录启动 macOS Electron 窗口。确认 46 个公开方法、app.info 平台与打包态、窗口事件订阅及注销、默认拒绝桩、无渲染进程 Node 全局对象、64px 导航栏与 (6,12) 交通灯。未执行 Windows 真机窗口、正式签名、公证、发布流水线或外部推理。
