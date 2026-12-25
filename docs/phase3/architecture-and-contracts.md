# YChat Phase 3 增量架构与安全契约

本稿供产品决策、并行开发与验收使用。基线为公开版 `d88c2c9`。下文 SQL、接口、构建命令、性能预算和运行检查均为拟实施规格。涉及真实模型、付费探测、签名公证或对外发布的动作均未授权。

## 1. 范围与决策

| 必选核心 | 完成条件 |
| --- | --- |
| 首启与升级 | 新库自动检测本机 CLI，零推理。旧库保留数据和原入口，直接进入三栏主界面。设置可重测。 |
| 显式 API | 三族端点增改、测试、归档、删除、流式回答、取消及错误分类。支持本机免密端点。每个联系人独立人设和记忆，默认纯聊天，可按次提供受控只读证据。 |
| 信任边界 | Keychain 不可用则拒存密钥，数据库无密钥正文，主进程独占 API 网络与凭证解密。每次明确接收方，不切换计费渠道。 |
| macOS arm64 | 本地一键产出 YChat.app 与 YChat-arm64.dmg。实际启动安装包内程序，跑离线回归、旧库升级、手势稳定性和长列表性能验收。 |

| 待拍板 | 建议默认值 | 影响 |
| --- | --- | --- |
| Gemini CLI 是否同批开放 | 同批做受开关控制的 ACP 适配和离线全测，隔离登录及无推理探测通过才开放 | 关闭时保留占位，无种子、无探测、无 UI。Gemini REST 不受影响。 |
| 无模型列表的兼容网关如何处理 | 首版只测元数据。对明确不支持该路由的服务，用户可单独确认首次正常对话，跳过验证的风险要可见 | 可选增加单次极小生成测试，需另行批准协议、输出上限和费用提示。 |
| 是否要求首发即正式分发 | 先以本地 ad-hoc 包验收，另开 Developer ID 签名和公证门禁 | 正式版需稳定签名身份、跨版本 Keychain 实测和独立发布授权。 |

不增加自动更新、自动安装 CLI、API 工具执行、写文件或跨供应商路由。三栏尺寸、头像协议、结构化提及、引用、事件顺序与历史回放沿用 [Phase 0](../phase0/contracts.md) 和 [UI 规格](../phase0/ui-spec.md)。该提交未收录 `docs/phase2/`，以 [V2 契约](../../src/shared/contracts/)、[003](../../src/main/storage/schema/003_phase2.sql) 和运行代码核对现状。

## 2. 数据根、迁移与首次启动

### 2.1 先定位旧库，再决定是否首启

当前 npm 名为 `yxin`，产品名为「Y信」，启动读取 `YXIN_DATA_DIR` 或 `app.getPath('userData')` 下的 `yxin-data/yxin.sqlite`。直接改产品名可能打开新空库。把外部产品名与数据根策略分开，在取得单实例锁前固定兼容的 userData 身份，验证源码版和打包版的历史默认位置。保留显式私有数据根优先级，其次复用唯一可信旧根及完整文档树。新装确定无旧库才建新根。两个不同根均有库、权限异常、链接异常或验证失败时停止初始化，提示选择或恢复，禁止静默合并、覆盖或弹首启。新旧进程还须对同一物理数据根互斥，覆盖不同 Chromium profile。密钥不可读不能重建库。

### 2.2 `004_phase3.sql` 草案

[001](../../src/main/storage/schema/001_initial.sql) 的实体名是 `endpoints`，即需求中的逻辑 `model_endpoints`。已有 `provider='api' | 'gemini-cli'` 预留值、`api_base`、非空 API `credential_ref` 和双修订号。复用主表与外键，新增单例状态和一对一扩展。尾号与协议在扩展表，密文仅存独立私有文件。API 健康只保存在本次进程内，避免污染 CLI 的 `endpoint_health`、`endpoint_evidence.billing_source='unknown'` 和受限 `probe_issue`。

```sql
CREATE TABLE app_state(
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  onboarding_completed_at INTEGER CHECK(onboarding_completed_at>=0),
  onboarding_version INTEGER NOT NULL DEFAULT 0 CHECK(onboarding_version>=0),
  CHECK((onboarding_completed_at IS NULL)=(onboarding_version=0))
) STRICT;
INSERT INTO app_state(singleton,onboarding_completed_at,onboarding_version)
SELECT 1, CASE WHEN used THEN CAST(unixepoch('subsec')*1000 AS INTEGER) END,
       CASE WHEN used THEN 1 ELSE 0 END
FROM (SELECT EXISTS(SELECT 1 FROM contacts)
          OR EXISTS(SELECT 1 FROM conversations) AS used);

CREATE TRIGGER onboarding_once BEFORE UPDATE ON app_state
WHEN OLD.onboarding_completed_at IS NOT NULL AND
  (NEW.onboarding_completed_at IS NOT OLD.onboarding_completed_at
   OR NEW.onboarding_version<>OLD.onboarding_version)
BEGIN SELECT RAISE(ABORT,'onboarding already complete'); END;
CREATE TRIGGER onboarding_keep BEFORE DELETE ON app_state
BEGIN SELECT RAISE(ABORT,'keep onboarding state'); END;

CREATE TABLE api_endpoint_settings(
  endpoint_id TEXT PRIMARY KEY REFERENCES endpoints(id) ON DELETE RESTRICT,
  label TEXT NOT NULL CHECK(length(trim(label)) BETWEEN 1 AND 64),
  api_preset TEXT NOT NULL CHECK(api_preset IN
    ('openai','deepseek','anthropic','google-gemini','openrouter','ollama','custom')),
  family TEXT NOT NULL CHECK(family IN ('openai','anthropic','gemini')),
  access TEXT NOT NULL CHECK(access IN ('https-key','loopback-none')),
  key_preview TEXT,
  archived_at INTEGER CHECK(archived_at>=0),
  CHECK(access='https-key' OR (family='openai' AND api_preset IN ('ollama','custom'))),
  CHECK(api_preset<>'ollama' OR access='loopback-none'),
  CHECK(api_preset='custom' OR
        (api_preset='anthropic' AND family='anthropic') OR
        (api_preset NOT IN ('custom','anthropic') AND family='openai')),
  CHECK((access='https-key' AND archived_at IS NULL AND key_preview IS NOT NULL
         AND length(key_preview)=5 AND substr(key_preview,1,1)='…')
     OR ((access='loopback-none' OR archived_at IS NOT NULL) AND key_preview IS NULL))
) STRICT;
CREATE TRIGGER api_settings_target BEFORE INSERT ON api_endpoint_settings
WHEN NOT EXISTS(SELECT 1 FROM endpoints WHERE id=NEW.endpoint_id AND provider='api')
BEGIN SELECT RAISE(ABORT,'invalid api endpoint'); END;
CREATE TRIGGER api_settings_identity BEFORE UPDATE OF endpoint_id ON api_endpoint_settings
WHEN NEW.endpoint_id<>OLD.endpoint_id
BEGIN SELECT RAISE(ABORT,'immutable api binding'); END;
CREATE TRIGGER endpoint_provider_fixed BEFORE UPDATE OF provider ON endpoints
WHEN NEW.provider<>OLD.provider
BEGIN SELECT RAISE(ABORT,'immutable provider'); END;
CREATE TRIGGER api_settings_archived BEFORE UPDATE ON api_endpoint_settings
WHEN OLD.archived_at IS NOT NULL
BEGIN SELECT RAISE(ABORT,'archived api endpoint'); END;
PRAGMA user_version=4;
```

- 事务由 [migrate.ts](../../src/main/storage/migrate.ts) 持有。新增 `?raw` 导入、独立 v3/v4 参考 schema、`upgradeV3` 及 `verifyV4`。保留 v0→1→2→3 原路径及 002 特殊外键处理。已有 v1–3 磁盘库升级前在私有新目录用 `VACUUM main INTO ?` 做包含已提交 WAL 的一致备份，只读重开检版本、完整性和外键，失败即停。到达 v3 先验原结构。在空闲连接启用外键，`BEGIN IMMEDIATE` 后复核版本及前置条件，执行 004，核验后才提交。异常回滚该步并复核外键。v4 重开只验结构、状态单例及完整性，不重跑 004。未知版本拒开。
- **保留 Phase 2 全部 46 表及历史行，按实库扩大检查范围。** [历史夹具](../../tests/foundation/phase1-fixture.ts) 与 [Electron SQLite 检查](../../scripts/electron-sqlite.ts) 的口径是 v2 的 33 表经 003 增加 13 表，004 后应为 **48 表、5 视图**。另一条路径按 001–003、[store 元数据](../../src/main/storage/store.ts)、[恢复表](../../src/main/runner/recovery.ts) 分层执行，排除 `sqlite_*` 后依次为 36、47、49 张。完整运行库另含 `diff_details`、`memory_version_times`、`memory_archives`，004 后应为 **51 表**。按实际旧库枚举每张表及索引、视图、触发器，检查原定义、行数与按主键排序的逐行值（含 BLOB、NULL，按表流式比对 v3 一致性快照，避免全库装入内存），保留序列和全部可选表。校验发生在种子补齐和恢复任务之前。任何同名异构、缺失、行值漂移、`foreign_key_check` 非空或 `integrity_check` 异常都中止。直接验证 DDL 与装载完整运行时分别计数。
- 不改 001–003、联系人、会话、历史事件、租约、撤回、公告、头像、附件、文档版本、冲突存档或原有凭证引用。不为历史预留 API 行推测协议或自动启用。缺扩展或引用不合法时隔离并提示重新配置。可选 Gemini 种子在功能开启后按默认模型查重，ID 冲突取新 UUID，多条旧默认记录需人工辨认，不覆盖。回退须先停写、保留当前完整数据根，再在独立根验证同一时点的旧库备份与文档，禁止只改版本号。
- 夹具覆盖空库、仅预置端点、只有归档联系人、只有会话、已有历史及未完成恢复、v1/v2、带 WAL 的 v3、重复启动、注入失败与备份恢复。磁盘验证要用打包 Electron 自带 SQLite 再跑。

本稿校验使用内存 SQLite，提取仓库历史夹具 SQL，执行 003、补齐 Claude 默认行并加入测试资产，再执行上面的 004。实测 33 → 46 → 48 表，46 张旧表共 56 行保持一致，阻塞租约仍为 blocked。同一夹具另补运行时元数据、两条记忆记录及诊断列，49 → 51 表，旧表共 58 行与阻塞状态保持一致。另验空库、仅归档联系人、仅会话及事务回滚。未运行 Electron 磁盘迁移、真实应用或安装包。

### 2.3 引导状态机

1. 迁移后、展示前，主进程事务复查 `EXISTS(contacts) OR EXISTS(conversations)`，包含归档。若命中且未完成则补写完成时间和版本 1。已有任何完成时间即跳过，不按版本差强弹，不自动探测、不触碰钥匙串。查询异常不能当空库。
2. 仅未完成且确为空的新用户进入向导。主进程在首个可信窗口就绪后按启动周期触发一次固定 CLI 集合。渲染层读取状态，不持有绕过手势的通用探测权限。并发上限 2，按端点合并在途检查，逐项显示，超时、关闭窗口或配置变化取消并清理，迟到结果丢弃。设置「重新检测」需新手势。
3. 复用 `health.ts` 的受信候选、原生 Codex 校验、指纹、沙箱版本与帮助检查。自动探测另用受限策略，固定空工作目录、禁网络、禁写项目、禁交互登录、禁读取密钥正文和触发授权弹窗。只准已证明安全的本地认证状态查询。Codex 只读账户且禁刷新和模型枚举，Claude 仅结构化初始化，agy 仅无推理握手。若现有 `LocalEngines.inspect` 会连网、访问交互钥匙串或建持久会话，自动阶段只作静态检测，交给用户显式 `endpoint.check` 完成无推理验证。禁止发送 prompt、生成、安装或打开浏览器。
4. 自动扫描结果仅作诊断，不写入手动检查缓存。仅可执行且认证、协议、读能力均有有效证据才为「已就绪」。明确缺登录为「需先登录」，确认无候选为「未安装」。超时显示「检测超时」，其余分别显示「未检测」「需更新」「检测失败」，不能从版本号推断登录。自动扫描不授予本轮发送许可。手动检查走既有作用域与 5 分钟新鲜度规则，过期要求重测。
5. `snapshot({})` 和带会话的快照都返回 `onboarding`。仅无任何联系人、无会话且完成时间为 null 时 required 为 true。读快照无探测副作用。扫描进度变化通过目录失效通知刷新，UI 不用可见列表推断初装。首次点击「开始使用」或「先进入主界面」用 enter，主动跳过用 skip，两者均无需服务。首个 API 保存成功则在创建事务内完成引导，不额外调用 complete。取消编辑、保存失败、只测试或直接退出均不标完成。
6. 仅 required 且扫描有新鲜就绪 CLI 时显示默认勾选的示例选项，勾选提交 enter_with_samples。按 Codex、Antigravity、Claude Code、已启用的 Gemini CLI 顺序取首个就绪项，按端点修订和探测时效复验。失效返回 `ENDPOINT_UNAVAILABLE`，不选 API，不写状态，可改选 enter。示例为未分组的「开发」（按需求给出实现）和「审查」（检查边界与风险），使用不同预设头像，各自初始化 profile 和空 memory，不创建群或发送消息。
7. 主进程串行处理完成、API 保存及联系人创建。先复核历史和完成状态，已完成或已有历史一律返回 `{completed:true}` 且不补建。仅首次成功建样例返回按开发、审查排序的两个 ID。复用 DocumentStore 预暂存四份独立文档，在同一写事务重验条件、插入两位联系人及文档版本、人设，以 `WHERE singleton=1 AND onboarding_completed_at IS NULL` 条件更新并核对恰好一行。禁止串联两次独立 contacts.apply。失败回滚整批，未引用暂存件隔离回收，提交后刷新镜像及目录，镜像失败走原修复流程。重复点击、竞争窗口及崩溃重试都不得多建或覆盖完成时间，重访设置不重置引导。

## 3. 类型、窗口白名单与接入点

以下增量沿用 `Id / Rev / Ms / Method / Result / New / Edit / Remove`。保持 `ModelEndpoint` 主进程用法，新增主进程专用类型与显式投影。所有字段逐个构造，禁止把存储对象展开回传。

```ts
type Family = 'openai' | 'anthropic' | 'gemini'
type Access = 'https-key' | 'loopback-none'
type ApiPreset = 'openai' | 'deepseek' | 'anthropic' | 'google-gemini'
  | 'openrouter' | 'ollama' | 'custom'
type ApiProtocol = 'openai-compatible' | 'anthropic' | 'gemini'
type ApiConfig = { label: string; apiPreset: ApiPreset; apiProtocol: ApiProtocol
  access: Access; apiBase: string; model: string }
type ApiStored = Extract<ModelEndpoint, { provider: 'api' }> &
  Pick<ApiConfig, 'label' | 'apiPreset' | 'access'> & { family: Family
    keyPreview: string | null; archivedAt: Ms | null }
type ApiIssue = 'AUTH_REQUIRED' | 'NETWORK_ERROR' | 'RATE_LIMITED' | 'INVALID_URL'
  | 'KEYCHAIN_UNAVAILABLE' | 'METADATA_UNSUPPORTED' | 'PROBE_TIMEOUT' | 'PROTOCOL_ERROR'
  | 'MODEL_NOT_FOUND' | 'QUOTA_EXHAUSTED'
type ApiHealth = { endpointId: Id; configRev: Rev; checkedAt: Ms | null
  state: 'untested' | 'metadata-ok' | 'ready' | 'unsupported' | 'failed'
  issue: ApiIssue | null }
type ApiView = ApiConfig & { id: Id; provider: 'api'; rev: Rev; configRev: Rev
  billingKind: 'api_metered' | 'local_api'; keyPreview: string | null
  hasKey: boolean; archivedAt: Ms | null; health: ApiHealth }
type CliView = EndpointView & { provider: Exclude<Provider, 'api'>; label: string
  rev: Rev; billingKind: 'local_cli'; optional: true; previouslyVerified: boolean }
type EndpointViewV3 = CliView | ApiView
type ContactViewV3 = ContactView & { endpointRemoved: boolean }
type Replace = { op: 'replace'; key: string }
type LocalDraft = ApiConfig & { access: 'loopback-none'; apiProtocol: 'openai-compatible'
  apiPreset: 'ollama' | 'custom'; secret: { op: 'none' } }
type CloudDraft = ApiConfig & { access: 'https-key'; apiPreset: Exclude<ApiPreset, 'ollama'> }
type CreateApi = LocalDraft | (CloudDraft & { secret: Replace })
type ApiDraft = CreateApi | (CloudDraft & { secret: { op: 'keep' } })
type DeleteReview = { endpointId: Id; rev: Rev; reviewId: Id; expiresAt: Ms
  affectedCount: number; affectedContacts: Pick<ContactView, 'id' | 'displayName' | 'avatarAssetId'>[]
  hasAlternativeReadyEndpoint: boolean; disposition: 'archive' | 'delete' }
type Mutation = New<CreateApi> | Edit<ApiDraft>
  | ((Remove | { op: 'archive'; id: Id; expectedRev: Rev }) & { reviewId: Id })
type Change = { op: 'create' | 'update'; endpoint: ApiView }
  | { op: 'archive' | 'delete'; id: Id; cleanup: 'done' | 'pending' }
type ApiTest = { endpointId: Id; configRev: Rev; draft?: never; existingEndpointId?: never }
  | { draft: CreateApi; existingEndpointId?: never; configRev?: never; endpointId?: never }
  | { draft: ApiDraft; existingEndpointId: Id; configRev: Rev; endpointId?: never }
type TestResult = { reachable: true; latencyMs: Ms; checkedAt: Ms }
type Scan = { status: 'idle' | 'running' | 'done'; items: EndpointHealth[] }
type Onboarding = { required: boolean; completedAt: Ms | null; version: number; scan: Scan }
type Completion = { mode: 'enter' | 'enter_with_samples' | 'skip' }
type Completed = { completed: true; createdContactIds?: [Id, Id] }
type MenuAction = 'open-services' | 'open-add-api' | 'open-about' | 'recheck-services'
type Bounds = { hasMoreBefore: boolean; hasMoreAfter: boolean
  oldestLoadedMsgSeq: number | null; newestLoadedMsgSeq: number | null }
type TimelineV3 = NonNullable<SnapshotV2['timeline']> & Bounds
type HistoryPage = Pick<TimelineV3, 'messages' | 'dispatches' | 'runs' | 'throughEventSeq'>
  & Bounds & { chatId: Id; archivedContacts: SnapshotV2['archivedContacts'] }
type SnapshotV3 = Omit<SnapshotV2, 'endpoints' | 'contacts' | 'timeline'> & {
  onboarding: Onboarding; endpoints: EndpointViewV3[]; contacts: ContactViewV3[]
  timeline: TimelineV3 | null
}
type SnapshotInput = { chatId: Id; limit?: number } | { chatId?: never; limit?: never }
type ApiV3 = Omit<ApiV2, 'endpoint' | 'snapshot' | 'message' | 'contacts'> & {
  snapshot: Method<SnapshotInput, SnapshotV3>
  contacts: Omit<ApiV2['contacts'], 'apply'> & {
    apply: Method<ContactChange, ContactViewV3> & Method<Remove, ArchivedContactView>
  }
  onboarding: {
    detectCli: Method<Record<string, never>, Scan>
    complete: Method<Completion, Completed>
  }
  endpoint: ApiV2['endpoint'] & {
    apply: Method<Mutation, Change>
    inspectDelete: Method<{ endpointId: Id }, DeleteReview>
    testApi: Method<ApiTest, TestResult>
  }
  app: {
    getMeta: () => Promise<Result<{ version: string; platform: string; arch: string }>>
    onMenuAction: (listener: (action: MenuAction) => void) => Promise<Result<() => void>>
  }
  message: ApiV2['message'] & {
    listBefore: Method<{ chatId: Id; beforeMsgSeq: number; limit?: number }, HistoryPage>
    loadAround: Method<{ chatId: Id; targetMsgSeq: number; radius?: number }, HistoryPage>
  }
}
```

| 新增公开方法 | 权限与语义 |
| --- | --- |
| `onboarding.detectCli` | 明确手势触发固定 CLI 批次，不接受命令、环境或 API 目标。 |
| `onboarding.complete` | 手势，按三种 mode 幂等完成，主进程决定时间、版本及示例端点。 |
| `endpoint.apply` | 手势，创建、更新、归档或删除 API。保存不连网，不接受 CLI 目标。 |
| `endpoint.testApi` | 手势，三选一测试新草稿、编辑草稿或已保存配置。主进程确认真实目的地及请求类型。 |
| `endpoint.inspectDelete` | 仅盘点当前用户的有效 API，签发短期删除复核票，不读密钥。 |
| `app.getMeta` | 无参数，只读版本、平台与架构。 |
| `app.onMenuAction` | 接受本窗口回调，订阅固定菜单事件并返回幂等注销函数，禁止通过 IPC 传递函数或 Electron 对象。 |
| `message.listBefore` | 只读当前会话游标之前的消息页，排除游标自身。 |
| `message.loadAround` | 只读当前会话目标序号前后的消息页，包含目标。 |

- `window.yxin` 从 30 增至 **39 个公开方法**。原名称保留，扩展 snapshot 请求与结果、联系人投影，原事件及 `subscribeChats` 无参数通知不变。状态与服务统一由 `snapshot({})` 返回，不再另开 `onboarding.read` 或 `endpoint.listApi`。旧草案 `endpoint.applyApi` 统一改名 `endpoint.apply`，不注册兼容别名。菜单推送与注销使用私有固定通道，不计作额外公开方法。同步更新 `IPC` 字典、`MainServices`、默认拒绝桩、preload、声明、mock、严格 schema 和白名单逐项测试。禁止暴露通用 invoke、fetch、本机凭证路径、任意 header、密钥读取、解密或进程入口。只在主 frame 注册，复用 `register-ipc.ts` 的 sender、精确 origin/URL、epoch、销毁和导航撤销。异步副作用前再验 live、权限及修订，授权随窗口失效。
- 先过 `validPayload` 再过 `z.strictObject` 与判别联合。沿用安全整数、规范 UUID、未知字段拒绝和深度限制。请求用枚举表达开关，现有图校验不接受布尔值。标签 1–64 字符，模型 1–128 字符，URL ≤ 2048 字节，拒控制符、凭证样文本与不合规组合。清空、保留和替换含义分明。仅免密回环可用 `none`。仅编辑同一协议、访问方式、规范地址时允许 `keep`。
- `ErrorCode` 增补 `ApiIssue` 中除已有 `PROBE_TIMEOUT` 外的九项及 `ENDPOINT_IN_USE`。更新失败映射与本地化，勿沿用 CLI 的笼统 `ENDPOINT_UNAVAILABLE` 抹去 API 原因。权限、过期、代次、重复发送、未知投递沿用 `UNAUTHORIZED / REV_CONFLICT / STALE_GENERATION / IDEMPOTENCY_CONFLICT / DELIVERY_UNKNOWN`。未挂载服务默认拒绝。
- `SnapshotV3.endpoints` 仅含已启用 CLI 及有效、未归档 API 的安全投影。顶层 health 只承载 CLI，API 按自身 health 与 configRev 对齐，错版禁发并刷新。归档或隔离目标的联系人投影 `endpointRemoved=true`，活动名片及 `contacts.apply` 返回同一字段，历史归档作者仍按最小投影。配置变化发目录失效通知。新增联系人须主动选 API，禁默认取首个端点。CLI 单项检测保留 `endpoint.check`，批测走 `onboarding.detectCli({})`，不放宽 `native.ts` 的 1500 ms 手势或三端点上限。
- 生产接线覆盖 `storage/endpoints.ts`、`contacts/contacts.ts`、`conversations/snapshot.ts`、`router/mentions.ts` 的三 CLI 过滤，以及 `app-runtime.ts`、`conversations/leases.ts`、`attachments/index.ts`、`runner/dispatch.ts`、`runner/review.ts` 和原生服务标签。集中以 provider 判别分支，CLI 保留路径、账号作用域、健康与登录检查。API 不伪造 `cli='present'`，不把 API 强转为 Engine，不让 CLI 的健康或写权限检查失效。

## 4. 密钥、网络与计费边界

### 4.1 配置投影与密钥只进不出

`apiPreset` 对应七张卡片，`apiProtocol` 的 openai-compatible、anthropic、gemini 分别映射主进程 family 的 openai、anthropic、gemini。各预设与 [UI §2.2](ui-spec.md) 共用一份静态地址表，Google Gemini 卡走其 OpenAI 兼容地址，原生 Gemini 作为自定义第三个协议，绝不在两者间自动切换。Anthropic 官方根地址规范为带 `/v1` 的 apiBase，兼容和 Gemini 原生保留明确前缀，统一避免重复追加版本段。地址偏离预设时切换为 custom 并重新确认真实目的地。access 由主进程根据明确选择和验证后地址核对。公网仅 https-key，免密仅 loopback-none。apiBase 是版本化 baseUrl，展示与提交均使用规范值。

UI 的 apiKey 仅为未保存表单字段名，不直接作为 IPC 属性。新填密钥组装成 `secret:{op:"replace",key}`，编辑留空明确发 `secret:{op:"keep"}`，仅免密回环发 `secret:{op:"none"}`。hasKey 表示已配置密文引用，不代表解密或认证成功。密钥状态文案用「密钥由 macOS 钥匙串保护，加密保存在本机」。保存成功后用 `Change.endpoint.id` 预选新联系人，不自动创建或发送。

1. 唯一明文输入是用户在专用密码框新填的值，仅经 `endpoint.apply` 或用户主动的草稿 `endpoint.testApi` 单向提交。禁自动保存、状态持久化、表单回填、撤销历史、遥测、剪贴板代管和调试打印。只允许临时查看本次新输入。草稿测试后主进程立即释放该值，表单可保留当前未保存输入供用户继续保存。切换地址、协议或预设时清空，保存提交、关闭、取消或窗口失效即清空并释放引用。编辑只显示 `…a1b2` 形式尾四位。输入限 12–4096 个可打印非空白 ASCII 字符，不截断，禁止与地址、标签、模型重复或嵌套。禁止任何接口回传明文、密文、凭证引用或本机文件名。
2. 应用 ready 后由主进程使用 [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) 的 macOS Keychain 后端。按锁定版本验证 `isAsyncEncryptionAvailable()`、`encryptStringAsync`、`decryptStringAsync` 的类型与真机行为。只允许受支持的系统保护，缺 API、不可用、访问被拒、加解密异常、密文损坏或校验失败均返回 `KEYCHAIN_UNAVAILABLE`，保留旧配置，禁止明文、环境变量、弱后端及内存续用降级。免密回环不申请钥匙串权限。
3. 每次替换随机分配不可从 Key 推导的 UUID，不用 Key 摘要作引用。把密钥、端点 ID、引用、协议与规范 baseUrl 作为一个加密载荷，解密后逐项比对防串用。仅密文写入私有根下 `credentials/<uuid>.bin`。校验目录所有者及 0700、普通文件 0600、单链接、拒符号链接与越界。独占创建新文件、同步文件与目录、回读验密，再于串行事务内 CAS 更新 `endpoints` 与扩展行。库中仅留引用和脱敏预览。免密或已归档行仍用随机占位 UUID 满足旧 CHECK，无对应文件，永不尝试解密。
4. 新建 `rev=configRev=1`。更新按 `expectedRev` 比较，标签变更仅增 rev。模型、地址、协议、预设、访问方式、换钥或归档同时增两个版本，清除测试结果、旧会话复用资格及相关授权。改地址或协议禁止沿用旧 Key。存在活跃探测或非终态 run 时先拒绝配置变更。已归档行只读，不提供二次删除或恢复入口。归档经确认移除原引用与尾号，保留关联和历史，全部关联角色暂停且不可发。硬删除仅限未被联系人（含归档）、会话、健康记录及其他历史引用的端点，先删扩展再删主行，盘点与删除须按 §4.5 执行，活跃任务冲突返回 `ENDPOINT_IN_USE`。
5. 提交后才清理不再引用的旧密文。失败保留旧文件，崩溃恢复在独占锁下对账，只处理本应用可验证、无在途引用的孤立密文，无法验证就隔离提示。密钥轮换按相同写新再切换流程。不保证服务商侧撤销或历史备份擦除。内存中的可变缓冲尽快覆盖，JS 字符串无法保证物理清零，不缓存解密结果。
6. 仅构造请求头时短暂解密。禁止进入 SQLite（含 WAL、outbox、事件、错误、摘要）、上下文、附件、人设、`memory.md`、子进程、日志、网络追踪或崩溃附件。上游错误正文、响应头和异常对象一律丢弃，诊断只准内部错误码、阶段、耗时与状态类别。对正常文本在写事件前跨帧保留可能匹配的密钥前缀，阻断原值回显及常见凭证格式，不能先展示后涂黑。回归使用随机假密钥覆盖正常、分片回显、失败、重启、换钥与崩溃，扫描所有落盘面及 IPC 返回值，报告只给匹配数。

### 4.2 出站请求检查表

- 保存、测试、实际发送均走同一个主进程地址策略。离线保存只做语法、协议与静态地址校验，不做 DNS 或联网，后续每次出站额外执行完整解析及对端校验。先检查原始字符串，再用标准 URL 解析并比对规范形式。只接受 HTTPS 公网或用户专门选择的 `http://127.0.0.1`、`http://localhost` 免密 OpenAI 兼容模式。回环需显式端口 1–65535，固定连接 IPv4 127.0.0.1，禁发任何认证头。提示本机服务也可能转发到云端。拒绝其他 HTTP、非 HTTP 协议、userinfo、query、fragment、反斜线、空白、控制符、混淆数值地址、百分号转义分隔符和点段。版本前缀由配置提供，路径只准简单 ASCII 分段，末尾斜线统一。禁止 URL 中的密钥和任意相对跳转。
- HTTPS 拒绝本机名、单标签、保留后缀和非全球可路由地址。每次连接前完整检查 A/AAAA，任一私网、链路本地、回环、共享地址、未指定、保留、组播、元数据地址、IPv4 映射或过渡地址不合规即拒绝。用维护中的地址分类实现，避免手写字符串前缀。拒绝不确定解析，明确区分 DNS 故障与策略拒绝。参考 [OWASP SSRF 防护](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)。
- 固定已核准的 IP 连接，禁止 HTTP 库二次解析，保留原域名 Host、SNI 及证书链与名称验证。发头前核对 socket 实际对端，禁用隐式代理、Cookie、跨源池复用和自动重试。所有 3xx 立即失败，含同源，不解析 Location 发第二跳。认证头只在目标通过检查后组装，禁止放入 URL。协议路径由代码追加，模型 ID 不能改变路径或源。渲染 CSP 不开放外网。
- 离线验收用可控解析器、连接器和回环服务，覆盖混合地址、解析变化、重定向、证书失败、超时、取消与体积超限。断言拒绝时无受保护数据发出，第二目标零请求。不在生产开放测试例外。

### 4.3 协议、测试与发送

| 族 | 版本化 baseUrl 后追加的路由与认证 | 解析和完成条件 |
| --- | --- | --- |
| [OpenAI 兼容](https://developers.openai.com/api/reference/resources/chat) | 常用前缀 `/v1`，允许服务商自定义前缀。Bearer，免密模式省略。GET `/models`，POST `/chat/completions`，`stream:true` | SSE 仅取首个候选的 `delta.content`，识别 finish_reason、空 usage 帧与 `[DONE]`。正常停止且终止标记完整才成功。 |
| [Anthropic Messages](https://platform.claude.com/docs/en/build-with-claude/streaming) | `/v1`，`x-api-key`、固定 `anthropic-version: 2023-06-01`。GET `/models`，POST `/messages`，显式 max_tokens 和 stream | 跟踪 message_start、内容块索引和 text_delta、message_delta、message_stop。忽略 ping，流内 error 中止，拒绝工具块。 |
| [Google Gemini](https://ai.google.dev/api/generate-content) | `/v1beta`，仅 [x-goog-api-key](https://ai.google.dev/gemini-api/docs/api-key)。GET `/models`，POST `/models/{id}:streamGenerateContent?alt=sse`。REST 非流式显式选用 `/models/{id}:generateContent` | 单段模型 ID。读取首候选非思考文本 parts，拒绝函数调用，检查阻断原因及 finishReason，正常 STOP 并完整收尾才成功。禁止失败后自动切另一请求。 |

- OpenAI 官方、DeepSeek、OpenRouter、Kimi、硅基流动、Ollama 与 LM Studio 共用兼容适配器。各自准备前缀、模型名和流式离线夹具，支持 OpenRouter 等含斜线模型名作为 JSON 字段。该范围是协议目标，未对厂商作实连背书。核心默认流式，Gemini REST 解码可用固定夹具单测，不额外开放通用模式参数。
- `testApi` 每次只允许一个明确的元数据 GET，无 prompt、无历史、无自动翻页或生成。区分 [OpenAI](https://platform.openai.com/docs/api-reference/models/list)、[Anthropic](https://platform.claude.com/docs/en/api/models/list)、[Gemini](https://ai.google.dev/api/models) 的列表结构。总超时 10 秒，解码后上限 1 MiB。只有合法响应才记 `metadata-ok`，只证明元数据可访问。不能据此断言模型可用、已验证订阅或服务方免费。404/405 标记 `METADATA_UNSUPPORTED`，只有用户另行确认正常发送才可试用该配置，绝不由检测发起。已保存端点的测试结果绑定端点、版本及窗口存活期，至多 5 分钟，过期或重启重测。失败清除旧成功状态。
- 401/403 认证或权限不足 → `AUTH_REQUIRED`，429 → `RATE_LIMITED`，地址策略和重定向 → `INVALID_URL`，DNS/TLS/网络或服务暂不可用 → `NETWORK_ERROR`，测试超时 → `PROBE_TIMEOUT`，帧畸形或不合约 → `PROTOCOL_ERROR`，密钥问题见上。仅瞬时故障提示可人工重试。流内错误亦按白名单映射，禁止原文透传。
- 共享有界 UTF-8 流解码与 SSE 事件组装，支持跨块字符、CR/LF、空行、注释与多行 data，按事件解 JSON，未知无害事件忽略。单事件 ≤ 1 MiB、解码总量 ≤ 8 MiB、首字节及空闲各 30 秒、全程 180 秒，超限终止并释放资源。截断、内容拦截、非正常结束、工具请求、半帧 EOF 均不得伪装成功。保留可见部分并标记失败。

#### 测试分支与错误映射

- 已保存项使用 endpointId + configRev。新草稿必须提供完整 CreateApi。编辑草稿同时提供 existingEndpointId + configRev，校验同一用户、有效 API 及当前版本。keep 只允许协议、access、规范源及完整路径与现存配置相同，禁止把旧凭证发往修改后的任意地址。跨源、改路径、改协议重新输入密钥，主进程拒绝不合规的 keep。草稿测试禁止混用已保存分支字段，不写配置、健康缓存、密文、引导或历史，不把草稿结果当保存后的发送许可。
- 每次测试先复核操作和授权，限制一个在途请求，超时或窗口失效即取消，迟到结果按请求序号及修订丢弃。用单调时钟记录 latencyMs 非负整数，用主进程时间记录 checkedAt。成功文案为「连接成功（响应 N ms），模型调用权限待确认」。只有针对已保存配置的测试更新 health，正常对话成功才进入 ready。新建或 configRev 变化后均为 untested，改标签不重置。metadata-ok 或 ready 且证据新鲜才允许进入常规发送确认，unsupported 按 §1 单次另行确认。测试与正常对话均不得暗示免费。
- UI 建议名只在设计稿出现，代码统一使用下表右侧常量。错误原因须来自可信状态和白名单结构化字段，禁止猜测或展示供应商文本。

| UI 建议名或场景 | 实际 ErrorCode | 显示含义 |
| --- | --- | --- |
| API_AUTH_FAILED | `AUTH_REQUIRED` | 检查密钥或权限 |
| API_MODEL_NOT_FOUND | `MODEL_NOT_FOUND` | 明确模型不存在或无权使用，列表未出现或不完整不得推断 |
| API_RATE_LIMITED | `RATE_LIMITED` | 频率受限 |
| 明确余额不足 | `QUOTA_EXHAUSTED` | 查看服务商用量或账单 |
| API_UNREACHABLE | `NETWORK_ERROR` 或 `PROBE_TIMEOUT` | 无法连接或检测超时 |
| API_UNSAFE_URL | `INVALID_URL` | 地址不安全或发生跳转 |
| KEYCHAIN_UNAVAILABLE | `KEYCHAIN_UNAVAILABLE` | 系统钥匙串不可用 |
| 元数据路由不支持或响应错误 | `METADATA_UNSUPPORTED` 或 `PROTOCOL_ERROR` | 不支持检测或响应异常 |

明确模型或余额原因优先于泛化的状态码。所有错误均为 Result 失败分支，绝不返回 reachable=false 的成功包。

### 4.4 角色、授权和投递

- `contacts.apply` 继续按 endpointId 多对一绑定。每个 contactId 独占名字、头像、人设版本、`contacts/<contactId>/memory.md` 与冲突处理。按 localUser、chatId、contactId、joinedSeq、endpointId、configRev、generation 核验上下文，API 不共享服务端线程，nativeId 为空。两角色同端点并发、离群重入、换钥后不得串记忆。保留群内有权看到的历史与引用。
- CLI 和 API 分栏、分标签、分健康、分授权。CLI 仍只走原生登录，禁止继承 API 环境或把订阅解释成费用保证。失败、限流、取消和重启均不切目标、不换 Key、不自动重发。群聊仅结构化点名触发，私聊只发给绑定联系人。每次含 API 的 `message.send` 在主进程按真实路由消费一个新手势并原生确认角色、协议、目的地址、模型、请求次数、可能计费和材料范围。同端点两角色即两次请求。附件合并入同一次授权。旧 clientMsgId 命中直接返回已有结果，禁止再次投递。
- 审核绑定窗口 epoch、chatId、clientMsgId、请求摘要、成员与人设修订、目标配置、材料摘要及绑定版本。事务提交前重算，领取租约及发包前再验。任一接收方失效时整批拒绝入队，已独立发出的请求分别报告。API 只允许 `read`，拒绝两种 write、图片、shell、MCP、工具回调和模型指定路径。保留 `tools:'deny'`。复用 `PackV2` 白名单投影与字节预算，默认不传项目。仅在现有明确单文件读取命令、引用冻结版本或选择文本附件且经逐项披露确认后，提供主进程按读租约核对的相对路径、摘要与受限文本。未列明或已变化的证据禁止发送，禁止把整个快照发出。
- 在 `DispatchQueue.start` 的 CLI isolate 前分流，HTTP 实现独立传输及取消句柄，复用账本、事件、租约与代次门禁。出站前先落 `outbox.sending`，首个有效服务端事件才确认投递，之后增量按 `sourceSeq`、`eventSeq` 和 pos 去重，仅一次终态。已发而回执不明记 `unknown / DELIVERY_UNKNOWN`，走既有核实路径，无自动重放。取消用 AbortController，封闭后续事件，核实本地流与 socket 已结束再释放资源。无法核实时保留阻塞，不伪造 CLI 进程退出证明。取消不承诺供应商停止计费。

### 4.5 删除前盘点与无损保留

1. `endpoint.inspectDelete({endpointId})` 复核用户、API 类型和有效状态。affectedCount 为活跃联系人总数，affectedContacts 按 sortKey、id 排序仅给前五位。hasAlternativeReadyEndpoint 排除当前目标和已归档、过期、未知或未验证的服务，只控制「去通讯录更换服务」入口。点击入口即放弃本次确认，禁止批量代换。
2. 主进程同时检查**全部**联系人（含归档）、sessions、健康和其他历史外键。任何依赖均返回 disposition=archive，即使活跃人数为 0。完全无引用才返回 delete。两种均从有效列表移除，具体文案如实说明停用、保留历史和清理本地密文，不承诺清空系统共享密钥或服务方账户。
3. reviewId 是绑定当前用户、窗口 epoch、端点 ID、rev、configRev、全部关联人 ID/修订及依赖状态的随机单次票，有效 60 秒，明细留主进程。确认后 `endpoint.apply({op:disposition,id:endpointId,expectedRev:rev,reviewId})` 必须匹配操作、有效手势及主进程确认。串行写事务内再次盘点并核对票据，新增关联或状态变化返回 REV_CONFLICT 要求重新盘点，过期或重放返回 APPROVAL_EXPIRED，错窗口或越权返回 UNAUTHORIZED。在途探测或未结束任务返回 ENDPOINT_IN_USE。拒绝和取消不变更数据，禁止偷偷改为另一操作。
4. 按 §4.1 先断开旧引用再回收密文。关联存在时仅归档服务，绝不调用联系人删除，不改成员关系、会话、引用、文档、头像、记忆或历史。清理失败返回 cleanup=pending，提示待清理并保留恢复任务，不宣称已清除。目录失效后名片显示 endpointRemoved，发送拒绝并定位名片。用户在名片手动改绑时展示真实计费类型变化，按 contacts.apply 的 expectedRev 与主进程确认更换，开启新上下文，保留旧历史，不转发旧请求。

### 4.6 服务状态及原生菜单

- 主进程按 provider 和 access 生成 local_cli、api_metered、local_api，映射「本机」「API · 按量」「本地模型」。服务浮层、联系人选择、名片、重名提及和气泡副标使用同一映射，普通气泡不加标签。本地模型仅表示免密回环，禁止宣称不会产生费用。Gemini CLI 受 §5 开关控制，关闭时仅呈现三个本机项，启用时四项。
- CLI 就绪沿用 §2.3，previouslyVerified 仅取本用户同一端点历史已验证证据。API 的 metadata-ok 显示「连接成功」，ready 才显示「已就绪」。计算可用数量时纳入可发起正常发送确认的新鲜 metadata-ok 与 ready。已有明确检查结果且可用数量为零，或存在有效 API 明确失败、曾验证 CLI 明确认证或协议异常时显示黄点。只要有服务可用，所有缺失 CLI 均豁免，即便曾登录过。未测试、检查中或过期未知不算明确失败。时间线仅提示当前明确选中的不可用目标，缺失可选工具不得生成全局横幅。
- `app.getMeta()` 从 app.getVersion()、process.platform 和 process.arch 取值，不返回主机或账户信息。菜单和关于弹窗用「Y信」，磁盘产物按 §6 保持 YChat.app，图标与安装窗口视觉按 UI §4。原生编辑、隐藏、退出、全屏与窗口管理使用系统 role，帮助项只在主进程按预定义仓库首页与问题页 HTTPS 常量打开，禁止透传 URL。
- `app.onMenuAction(listener)` 经 preload 建立固定订阅，仅主进程向可信前台主 frame 发送四个枚举值。open-services（⌘,）、open-add-api（⌘⇧A）、open-about 只打开对应视图。recheck-services 由主进程接到真实原生菜单点击后执行一次受限 CLI 批测并通知界面展示扫描状态，不为其他操作签发手势。浮层「全部检测」限定本机工具，按钮标作「检测全部本机工具」，API 逐项点测。未知值丢弃，回调只收到枚举，卸载、导航、崩溃或销毁撤销订阅，禁止 renderer 伪造菜单或触发外链。

## 5. Gemini CLI 可选适配

只读参考 MIT 项目 [stablyai/orca 固定提交](https://github.com/stablyai/orca/tree/d8f7192bb82a4897bca41e8587f45733a80da661)。其 `src/main/gemini/gemini-acp-launch-spec.ts` 固定 `gemini --acp --approval-mode default`，设 `NO_BROWSER=true` 和独立 `GEMINI_CLI_HOME`，以 0.68.0 为回放兼容下限，指出枚举模型需要已登录会话且会留下历史。`src/main/acp/acp-dialects/gemini-dialect.ts` 识别 401/429。`src/main/acp/launch/acp-instructions.ts` 的写入、清理项目 `GEMINI.md` 及信任工作目录分支一律不移植。

- 传输层改动小，完整接入仍需隔离验收。复用 `ProtocolDriver → Rpc → JsonLineTransport` 与 `ManagedRunSupervisor`，从 `AntigravityDriver` 提取一个 ACP 公共层，新增一个 Gemini 方言，零新增表、零新增 IPC、零新增协议依赖。共享 initialize、session/new、prompt、update、cancel、权限拒绝和流控。保留 agy 的 `acp --stdio`、版本、目录参数及恢复行为，禁止把 agy 启动参数传给 Gemini。
- 开关集中控制 `ENGINE_COMMAND`、Provider 收窄、种子、registry、主进程允许列表、独立 help 检测、登录作用域、标签和批量探测。Gemini 检查 `--version` 和 `--help` 对 ACP 及 approval-mode 的支持，以 0.68.0 作首批待验证基线。严格检查可执行入口和解释器，不能因 npm 包装脚本放宽 sandbox 或搜索任意 PATH。禁继承 Key、云平台凭据及全局工具配置。仅允许受信原生登录，登录网址、认证码与 stderr 不回传。不能证明隔离登录则停止，用户自行在 CLI 登录。
- 独立工作目录、数据根、缓存、探测实例与健康，`GEMINI_CLI_HOME` 不复用 agy 目录。身份由 provider、端点修订、联系人、会话及代次绑定。首版只开 stream/cancel/read，禁 resume、历史导入、工具和项目读写。人设与记忆仅随受控文本投影发送。没有可信登录证据就显示待验证，不用模型枚举或持久 session 探测。装有合规版本、已登录并通过隔离检查即可用，无需安装向导。
- 离线替身全测缺失、旧版、未登录、API 计费拒绝、401/429、错误 sessionId、重复帧、越权请求、取消、超时、后台残留、双角色和 agy 并发。对比项目树无变动及两套数据根不重叠。若无法在真机完成**零推理**隔离与认证核验，保留关闭状态，不能用替身结果声称实机可用。

## 6. macOS Apple Silicon 分发

[Orca 构建入口](https://github.com/stablyai/orca/blob/d8f7192bb82a4897bca41e8587f45733a80da661/package.json) 把 `build:unpack`、`build:mac` 和 `build:mac:release` 分开。其 `config/scripts/desktop-distribution/macos/build-mac-local.mjs` 明确目标与架构，[builder 配置](https://github.com/stablyai/orca/blob/d8f7192bb82a4897bca41e8587f45733a80da661/config/electron-builder.config.cjs) 将真实文件依赖按需解包，在 afterPack 校验并区分正式签名。借鉴这些边界，YChat 无需打入其守护进程、插件或原生依赖树。

### 6.1 建议构建接口

- 后续实施时在 npm 锁文件固定经兼容验证的 electron-builder（Orca 参考值 26.15.3）、图标工具和 Electron。记录 macOS、arm64、Node、npm、锁文件摘要、提交及产物校验和。干净 checkout 执行 `npm ci`，保留现有 `npm run build`。新增 `npm run build:unpack` 串联图标生成、构建及 builder `--mac --arm64 --dir --publish never`，`npm run build:mac` 一键执行同一准备流程及 `--mac dmg --arm64 --publish never`，校验 app 目录和 DMG 同时存在。两者显式加载同一配置。重建比较架构、资源清单和行为，签名、时间戳及镜像不要求逐字节一致。
- 配置 `productName: YChat`、`appId: io.github.coderwhy.ychat`、`directories.output: dist`、`mac.target: [{target:'dmg',arch:['arm64']}]`、`dmg.artifactName: YChat-${arch}.${ext}`。目标为 `dist/mac-arm64/YChat.app` 与 `dist/YChat-arm64.dmg`。自有纯矢量 SVG 源、生成脚本和标准 ICNS 随仓库提供。去除外链、作者和编辑器元数据，生成 16/32/128/256/512 各 1x、2x 的 iconset，以 iconutil 合成并反解核对至 1024 像素。
- 按 [builder mac 选项](https://github.com/electron-userland/electron-builder/blob/master/packages/app-builder-lib/src/options/macOptions.ts) 对锁定版本复核配置。本地默认 `mac.identity: '-'` 做临时 ad-hoc，关闭 hardenedRuntime、公证及证书自动发现。可显式 `identity: null` 仅生成未签名调试包，不保证在 arm64 可启动。两者均不代表已通过 Gatekeeper。临时签名跨构建可能重复请求 Keychain，拒绝授权时保持原密文并提示，不能降级。
- 独立 `build:mac:release` 先检查稳定 Developer ID 身份、`CSC_LINK`、`CSC_KEY_PASSWORD` 及 `APPLE_API_KEY`、`APPLE_API_KEY_ID`、`APPLE_API_ISSUER` 等外部注入槽位，不打印、不写仓库。强制签名、hardenedRuntime、公证，缺材料直接失败。参照 Orca `resources/build/entitlements.mac.plist` 的主程序与继承配置，YChat 仅按 Electron 实测授予必要 JIT 权限，逐个验证 helper。禁止照搬通讯录、摄像头、麦克风、自动化或宽泛可执行内存权限。先签内层再签 app，验签、验证公证票据及最终 DMG 的安装启动。不得自动上传发布。

### 6.2 app.asar 路径与依赖清单

设置 `asar:true`，初始无显式 `asarUnpack` 条目。仅收录包清单、`out/main`、`out/preload`、`out/renderer` 及实需外置生产依赖（核查 zod 等）。检查最终归档、自动解包和 Resources 清单，排除源码映射、开发脚本、测试数据、数据库、凭证、环境文件和本机路径。参照 [Electron ASAR 限制](https://www.electronjs.org/docs/latest/tutorial/asar-archives)，有外部进程必须直接读取的文件才按精确相对路径解包或经 extraResources 分发，二选一，禁止整树解包。

| 实际基线 | 打包处理与验收 |
| --- | --- |
| `electron.vite.config.ts` 产出 CJS | 入口 `app.asar/out/main/index.cjs`。由 main 的 `__dirname` 解析相邻 `../preload/index.cjs` 及 `../renderer`，不依赖启动 cwd。保留单文件 sandbox preload、`yxin-ui` 分区与 CSP。 |
| `storage/migrate.ts` 的 SQL | 001–004 均以 `?raw` 内联主包，运行期不读源码目录。装包用空库和 v3 升级证明 SQL 齐全。 |
| `storage/sqlite-driver.ts` | `node:sqlite` 是 Electron 内置模块，维持 external，不装其他 SQLite 插件，不解包模块。保留 `hasWalResetFix` 检查。DB、WAL、SHM、凭证和文档仅在可写私有数据根。 |
| `security/publish.ts` | 固定 `String.raw` 内联 JS，由 `process.execPath` 配合 `ELECTRON_RUN_AS_NODE=1`、`-e`、stdin 和目录 FD 执行，无独立脚本可解包。保留 [RunAsNode fuse](https://www.electronjs.org/docs/latest/tutorial/fuses) 依赖并评估正式签名前替换方案。实测不递归启动 GUI，检查系统 git 可用性。 |
| `security/exchange.ts` | 同为内联源码，固定系统 python3 以 `-I -B -S -c` 执行，继承已核对的目录 FD。验证系统解释器、ctypes、原子交换与撤回。干净 Mac 可能缺开发工具，不能把命令占位文件视为可用。无交互预检失败则禁止相应写入并说明依赖，聊天仍可用，禁止自动安装或改用 shell。 |
| 头像与资源 | `storage/avatars.ts` 动态生成六个 PNG，用户头像来自数据库。通过 `yxin-asset://avatar/<id>` 获取。UI 经 `yxin-app://ui/index.html` 加载，仅放行协议允许的构建资源。不得将任意 URL 映射至文件。 |
| 未来外置 helper | 使用 `process.resourcesPath` 下固定 `app.asar.unpacked` 相对映射或固定资源子目录，检查 realpath、权限、架构、摘要与签名。禁止用户输入拼路径、asar 内 cwd 或静默回开发树。 |

### 6.3 独立产物冒烟门禁

1. 新增独立外部验收脚本。只读挂载 DMG，复制 app 至含空格的临时测试位置。在无源码依赖、无开发服务器、无系统 Node 要求的环境，从不同 cwd 直接启动 `YChat.app/Contents/MacOS/YChat`，核对 arm64、bundle ID、签名档、app.asar 清单、进程路径及生产协议。分别隔离 Chromium profile 和 `YXIN_DATA_DIR`。使用无真实 CLI、无真实密钥的测试账户，阻断公网。禁止向发布包注入测试后门或放宽 CSP。
2. 由外部 UI 自动化驱动实际安装窗口，测试机可用仅本机临时调试通道观察页面事件，正式包不开常驻端口。捕获主进程 stderr、页面异常、加载失败及控制台 error。首启无生成，创建联系人后退出再开，旧库不弹向导，历史和独立记忆一致。运行期间确认磁盘 WAL 持久化，退出后只读校验 v4、完整性和外键。同步由同构 Electron 集成检查记录 SQLite 版本、WAL、FULL、外键及 busy_timeout，不能凭退出后是否仍有 WAL 文件判断。
3. 六头像均经真实协议返回 200、可解码且互异。验证附件预览有效与过期、伪造票据拒绝、preload 白名单、读写提案与撤回、停止核实，确保两种 helper 都有覆盖。若生产流程已不走旧 publish，另用同一打包二进制跑隔离固定 helper 合约，单列证据。缺依赖拒绝场景与依赖齐备成功场景分别验证。
4. 仅接回环假服务，新增免密 API，点击测试断言只一次 GET、零生成 POST。再由明确的模拟聊天动作验证流式、取消、双角色、归档及重启。三协议认证、拒绝重定向及 Keychain 故障在隔离集成层另测。真实 Keychain 用假值完成同签名重开与拒绝访问测试，需本人处理系统授权。禁止为测试导入不受信证书或改生产地址策略。
5. 验收记录构建标识、实际执行文件相对路径、每项断言、请求计数、退出码与耗时。要求控制台错误、未处理异常、资源缺失、外部模型调用均为零。保留失败阶段及脱敏诊断。源码生产窗口、打包目录、DMG 复制件和正式签名分别列结果，不能互相替代。

## 7. 手势稳定性与长列表

- `scripts/verify-production-window.mjs` 当前启动测试包装器 `window-smoke.cjs`，后者加载 out 主包。`window-input.cjs` 已检查窗口、webContents 与 document 焦点，但 Space 只等主进程 keyUp，鼠标点击缺完整回执。焦点流失是待验证假设。先记录无内容的时间线，涵盖 ready-to-show、前台、blur、导航、两端事件、动作返回。等待可见、主 frame 稳定、三重焦点连续两帧及目标可命中。输入前注册主进程和 DOM 一次性观察，核对同一窗口按下与释放、目标及焦点代次，点击后等预期状态。需要授权的直接调用紧随手势，不插入耗时断言。
- 只在确认动作尚未发出时有限次重获焦点。已发出或结果不明时读回状态，禁止盲目重放写入。保留 blur/导航撤销、单次消费、1500 ms 及无授权负例。两个脚本同步校验 39 项方法名，更新首启用例。隔离机连续 30 组创建与重开，加一次强制失焦和键盘长按，要求零偶发失败、零重复副作用、剪贴板完整恢复。禁止延长生产授权或仅加 sleep。
- 当前 `snapshot.ts` 全量读取消息、附属卡片、dispatches 和 runs。先按 100/500/2000 条混合消息及 500 个会话建离线基线，含长代码、图片、Diff、引用、流式更新与上翻。建议会话列表超过 150 行启用变高虚拟化，时间线按 §7.1 执行，前后各预渲染一屏，稳定 ID、尺寸缓存、锚点补偿，贴底才跟随。离屏更新按帧合并，保留事件顺序、未读、键盘焦点和引用跳转。
- 参考 arm64 机器统一 60 Hz、同窗口尺寸，预热后至少 5 轮各 30 秒。500+ 条连续滚动目标 p95 帧间隔 ≤18 ms、超过 33 ms 的间隔 <1%、输入到显示 p95 ≤100 ms、无丢重消息。记录首屏、IPC 字节、内存与最长任务。首屏分页是必选项。快照 p95 超 150 ms 或投影超 2 MiB 时另查关联查询、消息投影与渲染瓶颈。性能目标待实测校准。

### 7.1 首屏、历史游标与引用

1. V3 `snapshot({})` 返回目录和引导，timeline 为 null。`snapshot({chatId,limit?})` 默认取最新 50 条，`listBefore` 同样默认 50，limit 为 1–100 安全整数。仅有 limit、无效 UUID、额外字段、非正或非整数游标一律 `INVALID`。原 V2 内部全量读取保留，V3 调用方与 mock 同步换型，无静默截断旧客户端。分页不影响模型上下文、历史存储和全局未读计数。
2. 每次在一致读事务中按可见 chatId 和 msg_seq 查询。首屏降序取 limit+1，丢探边行并反转。listBefore 只接受本窗口当前会话已发页的最早序号作排他上界，使用 `msg_seq < beforeMsgSeq`。页内升序，oldest/newest 为页内实际界限，无消息均为 null。hasMoreBefore/After 由界外可见行的存在性计算，首屏无后页，空库两项均 false，最早边界再请求返回空页且 hasMoreBefore=false、hasMoreAfter=true。游标与窗口、选中会话及访问权限绑定，切会话、导航或权限撤回作废。
3. loadAround 从已展示的冻结引用取 sourceMsgSeq 作为 targetMsgSeq，主进程核对引用来源、同会话、可见性、消息 ID 和序号一致、未撤回及绑定范围。半径为 1–50 安全整数，默认 25，分别取目标前后至多 radius 条，包含目标，最多 101 条，边界不补齐。不可见或不存在统一 `QUOTE_UNAVAILABLE`，失去会话授权为 `UNAUTHORIZED`。返回后 UI 再核对 sourceMessageId 后才居中高亮 1.2 秒。远端片段独立展示，不伪造连续页。
4. 每页只取页内消息与必要的附件、引用、步骤、Diff、建议，序号筛选在关联查询之前完成。dispatches 按页内 replyId 关联，runs 按 dispatchId 关联，补足相关归档作者最小投影与头像授权。不得返回未授权附件正文或把当前用户无权阅读的引用源补入列表。按 chatId、消息 ID、rev 合并，dispatch/run 分别按 ID、代次及 rev 去重。throughEventSeq 为同事务水位，历史页不得推进实时订阅游标。保留并补放页水位之后的增量，缺口或无法对齐触发 `RESYNC_REQUIRED` 并重取最新页。过期窗口或旧选中会话的迟到响应丢弃。
5. 距顶部 ≤120 px 或手动按钮触发上一页，同一游标只允许一个在途请求。插入前记录首个可见消息及偏移，提交同帧按高度差补偿，变高内容按锚点复核。超过 200 条启用变高窗口化。仅最新页距底 ≤120 px 跟随，历史片段绝不抢滚动。离底新增消息按唯一 ID 计数，流式 delta 不重计。新消息优先显示 N 条（上限 99+），否则距底 >400 px 或处于历史片段显示回底。回底重取最新页，实际抵达最新底部 <60 px 才隐藏并清零，按可见水位走既有已读操作，查历史不改已读。

## 8. Stage 1–4 文件归属与验收

同一阶段每个文件只由一方写。其他模块通过冻结的类型、端口和夹具并行，跨目录接口由指定集成方顺序合并。

| 阶段 | 唯一写入归属 | 交接门禁 |
| --- | --- | --- |
| Stage 1 契约冻结 | 契约方独占 shared/contracts、preload、窗口声明、ipc/requests、services、register-ipc 和默认拒绝桩。存储方独占 storage/schema、migrate、store 和迁移夹具（含 scripts/electron-sqlite.ts）。构建方独占 package.json、锁文件、vite 配置、builder 配置和图标资源。 | 冻结 39 方法、错误、状态机、服务端口和模拟载荷。旧库逐行对账、故障回滚、严格解析与白名单负例通过。共用依赖需求先交构建方。 |
| Stage 2 隔离实现 | 数据方独占 storage/endpoints、contacts、router、conversations、attachments。网络方只写新增 API 传输、协议和密文模块。CLI 方独占 drivers 与新增首启扫描模块。界面方独占 renderer 及 mock。打包方维护配置和独立产物检查脚本。各方测试按模块分目录。 | 全部通过替身验证，禁止并行修改主入口、队列和原生授权。协议、密钥、SSRF、角色、CLI 隔离及 500+ 性能各有证据。 |
| Stage 3 生产集成 | 集成方独占 main/index、app-runtime、storage/index、runner、ipc/native、原生权限及安全接线。契约方独占共享边界修订，界面方独占真实客户端和 UI，验收方独占现有 window 脚本，打包方独占构建输出与打包脚本。 | 先接数据根和启动，再接路由与确认，最后接取消和恢复。typecheck、离线全测、Electron SQLite、生产构建、30 组窗口及打包目录冒烟通过。 |
| Stage 4 冻结验收 | 验收方只读核验同一提交和 DMG，记录脱敏结果。失败交原文件所有者修复，集成方重建后复验。 | 逐项报告新旧库、WAL、协议、头像、假服务、权限与零泄露、性能和安装启动。可选项关闭时复验核心。签名、公证与真实服务未测项明确列出，不推断通过。 |

任何阶段都不以真实订阅或 API 请求充当离线验收。版本升级、密钥泄露、越权、计费误触、错误释放目录锁或打包程序无法启动均阻断交付。

本轮对齐复验采用 TypeScript 严格模式的内存虚拟文件和 SQLite 内存夹具。23 项非法类型输入、18 项 SQL 约束拒绝均符合预期。另用 2000 条合成消息验证 40 页排他游标与 6 个引用锚点。地址策略、菜单和删除授权使用离线规则样例，未连接真实网络或系统钥匙串，未执行前端交互和帧率测试。

## 9. 与 UI 规格 P3-C1~C6 逐项对齐裁决表

对照 [UI 规格 §6](ui-spec.md)（`6a3bce4`）。交互与布局按 UI 规格执行，类型、通道、权限、错误码和边界行为以下表及对应正文为准。下表最后一列是实施验收条件，规格阶段仅能用类型、内存 SQL 与离线规则样例验证。

| 编号 | 裁决 | 唯一接线与差异 | 必须拒绝或保持的行为 |
| --- | --- | --- | --- |
| P3-C1 | 已吸纳 | §2.3，snapshot.onboarding.required 和 complete 三种 mode，首个就绪 CLI 原子建两位未分组好友，首个 API 创建同事务完成。 | 归档联系人或已有会话不弹向导，重试不重复创建，无就绪项仍可 enter 或 skip。 |
| P3-C2 | 调整后吸纳 | §3、§4.1，endpoint.apply 与 EndpointViewV3。secret 为 replace、keep 或 none，apiBase 为规范地址，只显示 … 加尾四位，原生 Gemini 经 custom 选择。 | 禁止回传密钥与引用，拒绝明文回退、地址变更沿用旧 Key、回环带 Key 及 CLI 自动转 API。 |
| P3-C3 | 精确替代映射 | §4.2–4.3，endpoint.testApi 三个分支。编辑草稿强制带 configRev，返回 reachable、latencyMs、checkedAt。UI 错误别名按 §4.3 映射。 | 草稿不落库，禁止自动生成、私网出站、跟随跳转、错误正文透传和用可达冒充模型可用。 |
| P3-C4 | 调整后吸纳 | §4.5，endpoint.inspectDelete 返回活跃总数、前五、替代可用性及复核票。apply 按 disposition 删除或归档，名片用 endpointRemoved。 | 零活跃人数不能证明无历史，拒绝失效票、并发变动和关联硬删除，保留联系人及独立记忆。 |
| P3-C5 | 调整后吸纳 | §4.6、§5，三种 billingKind、可选 CLI 豁免、Gemini 开关、app.getMeta 和 app.onMenuAction 四枚举。 | 有可用服务时缺失 CLI 不告警，禁止任意菜单命令、外链或借批测调用 API。 |
| P3-C6 | 已吸纳 | §7.1，V3 snapshot 默认最新 50，message.listBefore 排他向前，message.loadAround 默认左右各 25，含上下界和关联投影。 | 拒绝越界参数、跨会话游标和无权引用。历史页不得覆盖新版本、推进订阅水位或抢滚动。 |
