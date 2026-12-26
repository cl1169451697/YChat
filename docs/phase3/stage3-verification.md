# YChat Phase 3 · Stage 3 验收记录

2026-12-26，基于 `655ba67` 的独立工作树。下列结果来自本次本地构建。使用 macOS arm64、Node.js 22.21.1、npm 10.9.4。工作流与文档随实现一同提交，未推送、未发布。

## 生产接线

- 申请单实例锁前用 `selectDataRoot` 定位旧数据和 Chromium 配置目录，保留显式隔离配置。Electron 就绪后在数据根独占锁内创建系统凭据库，等对账结束再开窗。密钥读取仅在主进程内进行。
- 每次窗口文档更换都撤销旧授权及监听，重新组装向导、服务、联系人、历史与派发。安装扫描只读本地信息，单项 CLI 验证沿用 `endpoint.check`。端点连接测试仅请求元数据，不发送测试对话。
- API 发送前确认服务、计费提示及附件。领取运行、取得租约和真正发出 POST 前复核授权。项目证据按路径和摘要另行确认。限制只读上下文和文本附件，拒绝图片和写入。修正了 API 文本附件误走 CLI 健康检查的问题。
- 公网目标通过地址与 TLS 检查后才按需解密。回环模型不带密钥。首个有效流事件确认 outbox，按代次写入分片。取消会中断传输。已发出但未收到回执的断连保留 `unknown / reconciling`，重开不重发。本机工具、按量 API 与本地模型分别标记。
- 数据库中记忆版本的相对路径用 `posix.join` 校验，磁盘路径使用宿主平台规则。同步修正路径嵌套判断、测试夹具的盘符、分隔符、换行、目录链接与 Git 路径处理。Mac 沙箱及进程组相关测试依赖 macOS。

## 本地门禁

| 检查 | 实测结果 |
| --- | --- |
| `npm ci`、`npm run typecheck` | 安装 416 个包，TypeScript 检查通过 |
| `npm test` 第一轮 | 47 个文件，652 通过，0 失败，0 跳过，133.51 秒 |
| `npm test` 第二轮 | 47 个文件，652 通过，0 失败，0 跳过，163.66 秒 |
| `npm run verify:electron-sqlite` | Electron 45.8.2 浏览器进程，内置 Node.js 24.24.0，SQLite 3.54.1，磁盘 WAL，外键开启 |
| `npm run build`、`node scripts/verify-production-window.mjs` | 两次启动通过，共观察到 46 项生产 IPC。每次均核对 6 个预置头像，控制台错误 0 |
| `actionlint .github/workflows/release.yml` | v1.7.9 退出码 0 |

上述两轮全量测试都在修正附件问题后运行，默认不发起真实推理。开发过程中有一轮在新增用例时暴露三项附件失败，未计入两轮验收。

SQLite 实测 v2 升 v3 的 33 张旧表保持不变。v3 升 v4 覆盖两组旧库，分别核对 46 表 56 行和 49 表 58 行。备份、旧定义与行数据、新约束、阻塞租约和重开均通过。

### 离线闭环

`tests/e2e/stage3.test.ts` 共 5 项，走生产 AppRuntime、窗口服务与磁盘 SQLite。

1. OpenAI 兼容、Anthropic、Gemini 各一项。向导创建「开发」「审查」，新增 API 好友，元数据返回 405 时提示跳过并允许保存。检测成功前及用户拒绝时不发 POST。每种协议各 2 次 GET、2 次 POST，覆盖一次正常文本附件回复和一次流中取消。验证重复请求去重、错误代次拒绝、连接关闭、返回值脱敏、删除前盘点和归档重开后历史一致。
2. 602 次真实服务层消息写入，首页 50 条，向前翻页拼回全部 ID，末条引用第 3 条，按序号跨页定位。重开首页相同，旧文档失效。Windows 窗口端口用事件替身检查最小化、最大化切换、关闭与退订。
3. 拒绝 API 写操作、拒绝提供证据时零 POST，同意后只包含选定文件。服务端接收后断开，重启及同一请求重交都没有重复发送。

三种流均由本地 HTTP 服务器返回。带密钥路径使用测试 DNS、TLS 与凭据替身。未向真实 API 服务发出对话，未据此推定真实服务的认证、计费或兼容性。

### 生产窗口

空库首次开箱白卡 → 完成开箱 → 三栏主界面 → 重开。两次加载生产主进程、预加载与渲染产物，测试驱动代答原生确认框。核对菜单白名单、公告回执、附件预览、过期及伪造票据、停止复核、轨迹、差异与回滚。macOS 实测 Windows 专用操作的拒绝路径。

使用随机测试值在真实 macOS Keychain 支持的 Electron safeStorage 中保存、更新和重开。仅主进程测试代码核对密文解密结果，快照和列表不回显明文或凭据引用，界面只显示尾四位。回环服务实测 1 次 GET、1 次 POST 并收到流式回复。未绑定回环服务直接删除，有关联的回环与加密服务均归档，保留联系人，凭据目录最终为空。

**剪贴板事故与复验**　开发阶段首次试跑的旧恢复逻辑失败，测试标记覆盖了运行前的剪贴板，原内容未能恢复。随后用独立 Swift 进程在内存中保存每个原生条目的各格式字节，当前内容仍为测试标记时才恢复并逐字节比较。最终两次启动均通过，结论仅覆盖各自启动前后的剪贴板。报告不保存剪贴板内容。

<details>
<summary>生产窗口实际观察的 46 项 IPC，按首次出现顺序列出</summary>

- `subscribeChats`、`window.onStateChanged`、`app.onMenuAction`、`app.info`、`onboarding.read`、`snapshot`
- `avatar.presets`、`onboarding.detectCli`、`onboarding.complete`、`announcement.read`、`groups.apply`、`contacts.apply`
- `contacts.writeMemory`、`conversation.apply`、`subscribe`、`contacts.readMemory`、`endpoint.check`、`avatar.pick`
- `directory.reveal`、`contacts.decideSuggestion`、`directory.pick`、`workspace.inspectBlock`、`announcement.update`、`asset.pick`
- `message.send`、`asset.preview`、`groupFile.list`、`groupFile.apply`、`asset.saveAs`、`run.cancel`
- `run.getTrace`、`diff.getDetail`、`diff.checkRollback`、`diff.rollback`、`run.verifyStop`、`window.minimize`
- `window.toggleMaximize`、`window.close`、`endpoint.apply`、`endpoint.listApi`、`endpoint.inspectDelete`、`endpoint.deleteApi`
- `endpoint.testApi`、`messages.listBefore`、`messages.loadAround`、`contacts.resolveMemoryConflict`

</details>

## 打包与应用实启

- `npm run build:mac` 生成 arm64 Mach-O，标识为 `io.github.coderwhy.ychat`，临时签名。图标匹配，`codesign --verify --deep --strict` 与 `hdiutil verify` 通过。只读挂载 DMG，复制应用后卸载，再次核签。未公证。
- `TMPDIR=/tmp node scripts/packaging/smoke.mjs` 实启 DMG 内应用副本。空库显示向导，按 Phase 2 迁移脚本合成的 v3 库含旧资产和项目会话，升级后跳过向导并留存 v3 备份。两次分别隔离数据和配置，核对生产 URL、沙箱、预加载、平台、v4 WAL 和完整性。两次退出码均为 0，按隔离路径检查无残留进程。未接触用户真实数据库。
- `npm run build:win` 在 Mac 上交叉生成未签名 NSIS 与 Portable。验证启动器和主程序图标，分别从两个包中解出 `app-64.7z`。两个包的 PE32+ x86-64 主程序及 `resources/app.asar` 均与解包目录逐字节一致。两端 app.asar 各 495 项，摘要相同。三份安装产物均通过 `shasum -a 256 -c`。

| 本次产物 | SHA-256 |
| --- | --- |
| YChat-arm64.dmg | `25778119c80c233fd4ce92280c7c8ebdf47f08695fdf0125fa8b6b44b811d587` |
| YChat-Install-x64.exe | `07bb20df066238e6002c885b405c41585a7e3ddeee68d638cd63774ae24abf0b` |
| YChat-Portable-x64.exe | `e44dddccb7e31fc1549e88b14c8b7dca75746ba1e081c3ee72794597a57e0fb5` |
| app.asar | `1b8a8cfae76cf576899ecf1a4a82294fc36c0594c3ff592405dde7edc8192657` |

[GitHub 退役公告](https://github.com/actions/runner-images/issues/13518)说明 macOS 14 托管镜像已于 2026-11-02 退役。按[受支持的镜像清单](https://github.com/actions/runner-images)将 macOS 作业改为 `macos-15` arm64，保留 `windows-latest` x64。Windows 作业依赖 Mac 全量通过，在 Windows 运行明确列出的可移植与平台用例、SQLite、构建及实启。本地用 Vitest 校验该筛选范围，匹配 38 个文件。未触发托管 CI，未在 Windows 真机执行安装、DPAPI 或窗口操作。

## 受控双引擎回归

本轮只执行一次 `node scripts/verify-live-dual-engine.mjs --live`，退出码 0。数据目录和空项目位于 `/tmp`。沿用本机已有 CLI 登录，未调用 Claude，未切换到 API。两个驱动均报告 `billingSource=unknown`，不能据此确认订阅归属或费用。

| 引擎 | 验证 | 只读对话 |
| --- | --- | --- |
| Codex 0.180.0-alpha.5.1 | 已登录，协议正常 | 1 次，4 个分片，6 个字符 |
| Antigravity 1.6.4 | 已登录，协议正常 | 1 次，引用上一条回复，1 个分片，2 个字符 |

共 5 条消息、16 个事件、2 份原生回执、4 份退出审计。两个 outbox 均为 `closed / acknowledged`。普通群消息触发 0 次，重启重发 0 次，重放事件和时间线完全一致。空项目保持为空，四个隔离进程组全部退出，输出已排空，未发现隔离目录、镜像缓存或相关进程残留。

## 清理及隐私检查

已卸载 DMG，清理本轮隔离目录、解包副本、临时验证工具以及工作树中的 `dist/` 和 `out/`。报告经用户路径、主机名、邮箱及密钥形态扫描，命中均为 0。提交增量中的邮箱只用于 `example.invalid` 虚构测试数据。

## Stage 4 独立复核重点

1. 在原生 Windows 上验证 NSIS、便携版、DPAPI、私有 ACL、盘符和目录链接、改名前旧数据根、单实例互斥及窗口事件。Windows 目前只检测 CLI，实际本机 CLI 调度依赖 macOS 隔离机制。
2. 检查窗口重新加载、切换好友服务、配置修订、授权过期和取消交错时的租约与代次。关注首帧前断连的未知投递状态和手动核对流程。
3. 复核公网地址固定、TLS、密钥延迟解密、元数据不支持时的保存与发送限制、多人混合接收方材料确认和费用提示。未进行付费 API 联调。
4. 在专用测试账户复查多项目、多格式剪贴板及并发用户复制，确认崩溃或用户中途改写时的处理。独立重跑双端 CI，核对安装升级与旧库备份可恢复性。

## Stage 4 首轮工程盲审后复验

2026-12-26，在 `bf8dd43` 上修复两项 P1。以下数字和摘要对应修复后构建。保留上方 Stage 3 首轮记录以供对照。未修改渲染层或驱动层，未运行真机接力脚本，外部真实模型调用为 0。

### P1-1 · 保留密钥时防止元数据误填

修复前新增的两项端点回归均失败。修复后，主进程先校验身份、修订号和服务地址，`keep` 使用原端点绑定读取系统密文并临时解密，按 `replace` 共用规则检查原始 `label`、`apiBase`、`model`。字段等于或包含完整密钥就返回 `INVALID`。变更目标地址仍由既有同源同路径限制先行拒绝。系统解密在写队列外进行，提交事务再次校验文档、端点和修订号。没有新增密钥读取 IPC。

- 端点单测 14/14 通过。随机 UUID 在备注和模型名中分别测试完全相等和部分包含，另测服务地址路径包含，共 5 次拒绝。各次 SQLite 变更计数不增加，接口错误、列表、快照及数据库文件未检出完整测试值。解密异常返回脱敏错误，并发轮换后旧请求返回修订冲突。
- `npm run build` 和 `node scripts/verify-production-window.mjs` 通过。真实 macOS Keychain 与 safeStorage 创建随机测试密钥后重做上述 5 次拒绝，`apply`、`listApi`、`snapshot`、SQLite 主文件和 WAL 均无完整测试值，端点与原凭据保持不变。后续正常轮换、重开和归档通过。两次启动共观察到 46 项 IPC，每次 6 个头像、0 个控制台错误，剪贴板两次均逐字节恢复。回环替身收到 1 次 GET、1 次 POST。
- 修复覆盖今后的保存操作。未扫描或改写用户既有数据。

### P1-2 · 外层 DMG 签名与校验

本地 `npm run build:mac` 在镜像生成后执行 `codesign --force --sign -`，禁用本地镜像签名前的更新块映射。正式构建由打包器使用证书签名，本轮未使用正式证书或公证服务。

- 打包单测 4/4 通过。独立执行 `codesign --verify --strict dist/YChat-arm64.dmg` 退出 0，签名信息为 `Format=disk image`、`Signature=adhoc`。arm64 应用深度严格验签与镜像完整性检查均通过。独立重跑 `node scripts/packaging/verify.mjs mac`，校验和清单与构建时逐字节一致。额外使用未签名测试镜像，校验脚本在外层验签处失败，未生成清单。
- `TMPDIR=/tmp node scripts/packaging/smoke.mjs` 只读挂载、复制并再次验签后实启。空库显示向导，合成 Phase 2 v3 库升级后跳过向导。两次均通过 v4 WAL 检查，退出码 0，未发现残留进程。
- `npm run build:win` 交叉构建并校验图标和载荷。分别解出 NSIS 和 Portable 的 PE32+ x86-64 主程序及 app.asar，均与解包目录逐字节一致。两端 app.asar 各 495 项。未在 Windows 原生系统上运行。

三份产物均通过 `shasum -a 256 -c`。

| 修复后产物 | SHA-256 |
| --- | --- |
| YChat-arm64.dmg | `92b850ee8bc3ac0f866136cdd106f9d6b6c86521e560494619d99239a1577a1e` |
| YChat-Install-x64.exe | `726477ee6cdee0febd3c4244fb783193e7f164f60edea85fc073bbfe5e7be45c` |
| YChat-Portable-x64.exe | `a8a1b47b3da00ce50212a30c4ad1cdad0db073787b159d973e2833952f3a5f67` |
| app.asar | `7a603fc30db8aad8a71faf709d2d3454822de5858835cc41708b2d714a7036fe` |

### 本轮全量检查与清理

`npm run typecheck` 通过。连续两次 `npm test` 均覆盖 47 个文件，各 655 项通过、0 失败、0 跳过，耗时分别为 127.82 秒和 110.81 秒。已卸载镜像，清理隔离数据、测试镜像、解包副本及 `dist/`、`out/`。报告和提交增量经个人路径、主机名、邮箱与密钥形态检查，均未命中。
