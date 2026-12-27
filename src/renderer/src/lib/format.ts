import {
  ErrorCode,
  type ApiIssue,
  type ApiView,
  type BillingKind,
  type CliView,
  type Drift,
  type EndpointHealth,
  type EndpointView,
  type EndpointViewV3,
  type Id,
  type LockState,
  type MessagePart,
  type Ms,
  type Provider,
} from '@shared/contracts'

export function getProviderDisplayName(provider: Provider): string {
  switch (provider) {
    case 'codex':
      return 'Codex'
    case 'antigravity':
      return 'Antigravity'
    case 'gemini-cli':
      return 'Gemini CLI'
    case 'claude-code':
      return 'Claude Code'
    case 'api':
      return '标准 API'
  }
}

export function getProviderLoginApp(provider: Provider): string {
  switch (provider) {
    case 'codex':
      return 'ChatGPT / Codex'
    case 'antigravity':
      return 'Antigravity'
    case 'claude-code':
      return 'Claude Code'
    default:
      return getProviderDisplayName(provider)
  }
}

export type EndpointHealthTone = 'ok' | 'unknown' | 'warn' | 'error' | 'muted'

export type EndpointHealthPresentation = {
  tone: EndpointHealthTone
  badge: string
  description: string
  actionLabel: string
  secondaryLabel?: string
  ready: boolean
  notInstalled?: boolean
}

export function getEndpointHealthPresentation(
  endpoint: EndpointView,
  health: EndpointHealth | undefined,
): EndpointHealthPresentation {
  const name = getProviderDisplayName(endpoint.provider)
  const loginApp = getProviderLoginApp(endpoint.provider)

  if (health?.probeIssue === 'NOT_INSTALLED' || health?.cli === 'missing') {
    const isOptionalClaude = endpoint.provider === 'claude-code'
    return {
      tone: isOptionalClaude ? 'muted' : 'error',
      badge: '未安装',
      description: isOptionalClaude
        ? '本机尚未安装 Claude Code。如需使用，请安装并登录后点击「重新检测」，不影响其他服务正常使用。'
        : `电脑上尚未安装 ${name}。安装并登录后，请点击「重新检测」。`,
      actionLabel: '重新检测',
      secondaryLabel: '安装指引',
      ready: false,
      notInstalled: true,
    }
  }

  if (health?.probeIssue === 'timeout') {
    return {
      tone: 'warn',
      badge: '检测超时',
      description: `检测本机 ${name} 时响应超时，请稍后重新检测。`,
      actionLabel: '重新检测',
      ready: false,
    }
  }

  if (health?.probeIssue === 'unsafe_executable') {
    return {
      tone: 'error',
      badge: '路径异常',
      description: `检测到本机 ${name} 安装位置不可信或不可执行，请从官方渠道重新安装后再试。`,
      actionLabel: '重新检测',
      ready: false,
    }
  }

  if (!health || health.cli === 'unknown' ||
    (health.cli === 'present' && health.auth === 'unknown' && health.protocol !== 'failed' && !health.probeIssue)) {
    return {
      tone: 'unknown',
      badge: '未检测',
      description: '请点击「检测连接」检查安装和登录状态。',
      actionLabel: '检测连接',
      ready: false,
    }
  }

  if (health.cli === 'present' && health.auth === 'verified' && health.protocol === 'ok') {
    return {
      tone: 'ok',
      badge: '已就绪',
      description: `${name} 已连接本机账号。用量和费用以服务方显示为准。`,
      actionLabel: '重新检测',
      ready: true,
    }
  }

  if (health.cli === 'present' && (health.auth === 'required' || health.probeIssue === 'AUTH_REQUIRED')) {
    return {
      tone: 'warn',
      badge: '需登录',
      description: `已检测到本机 ${name}，但尚未登录。请先在本机打开 ${loginApp} 完成登录（Y信不会保存您的账号密码）。`,
      actionLabel: '我已登录，重新检测',
      ready: false,
    }
  }

  if (health.cli === 'unsupported') {
    const ver = health.version ? `（当前 ${health.version}）` : ''
    return {
      tone: 'error',
      badge: '需更新',
      description: `本机 ${name} 版本过旧${ver}，请升级至最新版本后再试。`,
      actionLabel: '重新检测',
      ready: false,
    }
  }

  return {
    tone: 'error',
    badge: '服务受限',
    description: `本机 ${name} 暂时无法响应，请确认其应用正常启动后重试。`,
    actionLabel: '重新检测',
    ready: false,
  }
}

export function isEndpointReady(health: EndpointHealth | undefined): boolean {
  return Boolean(
    health &&
      health.cli === 'present' &&
      health.auth === 'verified' &&
      health.protocol === 'ok',
  )
}

export function isApiEndpoint(ep: EndpointViewV3 | EndpointView): ep is ApiView {
  return ep.provider === 'api' && 'billingKind' in ep
}

export function isCliEndpoint(ep: EndpointViewV3 | EndpointView): ep is CliView {
  return ep.provider !== 'api' && ep.provider !== 'gemini-cli'
}

export function getEndpointLabel(ep: EndpointViewV3 | EndpointView): string {
  if (isApiEndpoint(ep)) return ep.label
  if ('label' in ep && typeof ep.label === 'string' && ep.label) return ep.label
  return getProviderDisplayName(ep.provider)
}

export function getBillingKind(ep: EndpointViewV3 | EndpointView): BillingKind {
  if ('billingKind' in ep) return ep.billingKind
  return ep.provider === 'api' ? 'api_payg' : 'local_subscription'
}

export function getBillingMeta(kind: BillingKind): {
  shortBadge: string
  cardBadge: string
  groupTitle: string
  description: string
  bg: string
  text: string
} {
  switch (kind) {
    case 'local_subscription':
      return {
        shortBadge: '本机',
        cardBadge: '本机账号',
        groupTitle: '本机工具（随本机账号）',
        description: '已连接本机账号，用量和费用以服务方显示为准。',
        bg: 'var(--wx-billing-cli-bg)',
        text: 'var(--wx-billing-cli-text)',
      }
    case 'api_payg':
      return {
        shortBadge: 'API · 按量',
        cardBadge: 'API 按量',
        groupTitle: 'API 服务（按量计费）',
        description: '通过 API Key 调用（按量计费），费用以服务商账单为准。',
        bg: 'var(--wx-billing-api-bg)',
        text: 'var(--wx-billing-api-text)',
      }
    case 'local_model':
      return {
        shortBadge: '本地模型',
        cardBadge: '本地模型',
        groupTitle: '本地模型',
        description: '连接本机运行的模型服务，无需 API Key。',
        bg: 'var(--wx-billing-local-bg)',
        text: 'var(--wx-billing-local-text)',
      }
  }
}

export type ApiHealthPresentation = {
  tone: EndpointHealthTone
  badge: string
  usable: boolean
  issueText: string | null
}

export function formatApiTestError(
  code: ErrorCode | ApiIssue | null | undefined,
  modelName?: string,
): string {
  switch (code) {
    case ErrorCode.AUTH_REQUIRED:
      return 'API Key 无效或已过期，请核对后重新粘贴'
    case ErrorCode.MODEL_NOT_FOUND:
      return modelName
        ? `该服务未找到模型「${modelName}」或当前账号无调用权限，请检查模型名`
        : '该服务未找到该模型或当前账号无调用权限，请检查模型名'
    case ErrorCode.NETWORK_ERROR:
    case ErrorCode.PROBE_TIMEOUT:
      return '暂时无法连接到该地址，请检查网络，或确认本地服务已启动'
    case ErrorCode.RATE_LIMITED:
    case ErrorCode.QUOTA_EXHAUSTED:
      return '服务商提示余额不足或请求受限，请前往对应平台查看账户状态'
    case ErrorCode.INVALID_URL:
      return '接口地址需使用 HTTPS，或仅限本机地址（127.0.0.1 / localhost）'
    case ErrorCode.KEYCHAIN_UNAVAILABLE:
      return '系统密钥保护不可用，请检查系统设置后重试'
    case ErrorCode.PROTOCOL_ERROR:
      return '服务响应异常，请检查接口地址与协议类型'
    default:
      return code ? formatErrorCode(code as ErrorCode) : '连接检查未通过，请稍后重试'
  }
}

export function getApiHealthPresentation(ep: ApiView): ApiHealthPresentation {
  switch (ep.health.state) {
    case 'ready':
      return { tone: 'ok', badge: '已就绪', usable: true, issueText: null }
    case 'metadata-ok':
      return { tone: 'ok', badge: '连接成功', usable: true, issueText: null }
    case 'unsupported':
      return { tone: 'muted', badge: '已跳过', usable: true, issueText: null }
    case 'failed':
      return {
        tone: 'error',
        badge: '连接异常',
        usable: false,
        issueText: formatApiTestError(ep.health.issue, ep.model),
      }
    case 'untested':
    default:
      return { tone: 'unknown', badge: '未测试', usable: false, issueText: null }
  }
}

export function isEndpointUsable(
  ep: EndpointViewV3 | EndpointView,
  cliHealth?: EndpointHealth,
): boolean {
  if (isApiEndpoint(ep)) {
    if (ep.archivedAt !== null) return false
    return getApiHealthPresentation(ep).usable
  }
  return isEndpointReady(cliHealth)
}

export function shouldShowServiceWarningDot(
  endpoints: readonly (EndpointViewV3 | EndpointView)[],
  health: readonly EndpointHealth[],
): boolean {
  if (endpoints.length === 0) return false
  const healthById = new Map(health.map((h) => [h.endpointId, h]))
  const usableCount = endpoints.filter((ep) => isEndpointUsable(ep, healthById.get(ep.id))).length

  if (usableCount === 0) {
    return true
  }

  // If at least 1 service is usable, missing optional CLIs are exempt;
  // only warn on explicitly failed API endpoints or previously-verified CLIs with explicit auth/protocol errors.
  for (const ep of endpoints) {
    if (isApiEndpoint(ep)) {
      if (ep.archivedAt === null && ep.health.state === 'failed') return true
      continue
    }
    const h = healthById.get(ep.id)
    if (!h) continue
    if (h.probeIssue === 'NOT_INSTALLED' || h.cli === 'missing') continue
    const previouslyVerified = 'previouslyVerified' in ep ? ep.previouslyVerified : false
    const hasExplicitCliFailure =
      h.auth === 'required' ||
      h.protocol === 'failed' ||
      h.cli === 'unsupported' ||
      h.probeIssue === 'AUTH_REQUIRED' ||
      h.probeIssue === 'unsafe_executable'
    if (previouslyVerified && hasExplicitCliFailure) return true
    if (!('previouslyVerified' in ep) && hasExplicitCliFailure) return true
  }

  return false
}

export function formatContactListEngineLabel(ep: EndpointViewV3 | EndpointView): string {
  if (isApiEndpoint(ep)) {
    return ep.billingKind === 'local_model' ? ep.label : `${ep.label} · API`
  }
  return getProviderDisplayName(ep.provider)
}

export function formatMentionEngineLabel(ep: EndpointViewV3 | EndpointView): string {
  if (isApiEndpoint(ep)) {
    return ep.billingKind === 'local_model' ? `${ep.label} (本地)` : `${ep.label} (API)`
  }
  return getProviderDisplayName(ep.provider)
}

export function formatEndpointSelectOption(
  ep: EndpointViewV3 | EndpointView,
  cliHealth?: EndpointHealth,
): string {
  if (isApiEndpoint(ep)) {
    if (ep.billingKind === 'local_model') {
      return `${ep.label} · ${ep.model}（本地）`
    }
    return `${ep.label} · ${ep.model}（API 按量）`
  }
  const name = getProviderDisplayName(ep.provider)
  const notInstalled = cliHealth?.probeIssue === 'NOT_INSTALLED' || cliHealth?.cli === 'missing'
  return notInstalled ? `${name}（未安装）` : `${name}（本机）`
}

export function formatErrorCode(code: ErrorCode, fallback?: string): string {
  switch (code) {
    case ErrorCode.INVALID:
      return '输入内容不完整或格式不符合要求，请检查后重试。'
    case ErrorCode.NOT_FOUND:
      return '该联系人或群聊已不存在，已为您更新列表。'
    case ErrorCode.UNAUTHORIZED:
      return '操作未获授权或已取消。如需继续，请回到 Y信窗口重新点击。'
    case ErrorCode.REV_CONFLICT:
      return '群成员或设置刚刚发生变化，已自动刷新，请确认后重发。'
    case ErrorCode.DUPLICATE_NAME:
      return '已存在同名分组，请换一个名称（“未分组”为系统保留名）。'
    case ErrorCode.IDEMPOTENCY_CONFLICT:
      return '该条消息已提交，请勿重复修改提交记录。'
    case ErrorCode.ENDPOINT_UNAVAILABLE:
      return '请在「服务与模型」中检查当前服务。API 服务请点「测试」后再发送。'
    case ErrorCode.LOCK_CONFLICT:
      return '该项目目录正在写入或等待上次停止核实，请稍后再试。'
    case ErrorCode.BASE_CHANGED:
      if (fallback?.startsWith('检测到外部编辑')) return '检测到外部编辑，冲突副本和已提交版本均已保留，请核对。'
      return '项目目录中的文件刚被外部修改，为保护您的工作已中止本次写入。'
    case ErrorCode.UNSAFE_PATH:
      return '文件名超出项目允许范围，请仅填写项目内的普通相对文本文件名。'
    case ErrorCode.QUOTE_UNAVAILABLE:
      return '该消息暂不可引用（可能尚未完成或对方入群前不可见）。'
    case ErrorCode.CONTEXT_LIMIT:
      return '本次引用的内容或项目文件超出单次对话长度上限，请精简后再试。'
    case ErrorCode.STALE_GENERATION:
      return '该次回复已结束或已更新，正在同步最新状态。'
    case ErrorCode.STOP_UNVERIFIED:
      return '停止待核实：尚未确认后台任务完全退出，已暂停该目录的新建写入。'
    case ErrorCode.DELIVERY_UNKNOWN:
      return '未收到服务回执，本轮可能已执行。请勿重复发送。'
    case ErrorCode.RESYNC_REQUIRED:
      return '正在同步最新聊天记录…'
    case ErrorCode.RUN_FAILED:
      return '这次回复未能完成，请检查本机服务状态后重试。'
    case ErrorCode.ASSET_REJECTED:
      return '暂不支持这份附件，请重新选择。'
    case ErrorCode.ASSET_LIMIT:
      return '附件数量或大小超出限制，请减少附件后重试。'
    case ErrorCode.ATTACHMENT_UNSUPPORTED:
      return '有成员无法接收这份附件，请更换接收人或移除附件。'
    case ErrorCode.PATCH_INVALID:
      return '文件改动不符合本次要求，未写入项目。'
    case ErrorCode.APPROVAL_EXPIRED:
      return '确认已过期，请重新核对。'
    case ErrorCode.ROLLBACK_CONFLICT:
      return '文件已变化或无法验证，不能安全撤回。'
    case ErrorCode.PUBLICATION_UNCERTAIN:
      return '部分文件改动待核实，已暂停写入。'
    case ErrorCode.MEMORY_CONFLICT_STALE:
      return '记忆版本已变化，请重新比对后再保存。'
    case ErrorCode.AUTH_REQUIRED:
      return '请核对密钥和服务访问权限。'
    case ErrorCode.NETWORK_ERROR:
      return '暂时无法连接到该服务，请检查网络。'
    case ErrorCode.RATE_LIMITED:
      return '请求过于频繁，请稍后重试。'
    case ErrorCode.INVALID_URL:
      return '接口地址不安全或格式不正确。'
    case ErrorCode.KEYCHAIN_UNAVAILABLE:
      return '系统密钥保护不可用，请检查系统设置。'
    case ErrorCode.OUTPUT_TRUNCATED:
      return '回复达到长度上限，内容可能不完整。可以请对方继续。'
    case ErrorCode.PROTOCOL_ERROR:
      return '服务响应异常，请检查接口类型。'
    case ErrorCode.MODEL_NOT_FOUND:
      return '找不到该模型，请核对模型名称和权限。'
    case ErrorCode.QUOTA_EXHAUSTED:
      return '服务额度不足，请查看服务商用量。'
    case ErrorCode.ENDPOINT_IN_USE:
      return '服务正在使用中，请稍后再试。'
    case ErrorCode.PROBE_TIMEOUT:
      return '检测超时，请重试。'
    case ErrorCode.INTERNAL:
      if (fallback?.startsWith('文档缺失或损坏')) return '文档缺失或损坏，已暂停使用，请核对本地副本。'
      if (fallback?.startsWith('文档副本读写失败')) return '文档副本读写失败，已标记待修复，请重新打开后核对版本。'
      return fallback && fallback !== 'NotImplemented' && fallback !== 'NOT_IMPLEMENTED'
        ? '发生了意外错误，请稍后重试。'
        : '本地服务暂未就绪，请稍后重试。'
  }
}

export function formatLockState(lockState: LockState): {
  label: string
  shortLabel: string
  tone: 'idle' | 'reading' | 'writing' | 'blocked'
} {
  switch (lockState) {
    case 'idle':
      return { label: '只读就绪', shortLabel: '只读就绪', tone: 'idle' }
    case 'reading':
      return { label: '正在读取', shortLabel: '正在读取', tone: 'reading' }
    case 'writing':
      return { label: '写入中', shortLabel: '写入中', tone: 'writing' }
    case 'blocked':
      return { label: '已暂停写入', shortLabel: '已暂停写入', tone: 'blocked' }
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024
    return `${kb >= 100 ? Math.round(kb) : Number(kb.toFixed(1))} KB`
  }
  const mb = bytes / (1024 * 1024)
  return `${Number(mb.toFixed(1))} MB`
}

export function formatDurationMs(ms: number | null): string | null {
  if (ms === null || ms < 0) return null
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

export function formatDriftReason(reason: Drift['reason']): string {
  switch (reason) {
    case 'changed':
      return '已被外部修改'
    case 'missing':
      return '文件已不存在或被移动'
    case 'later':
      return '后续对话中已再次改动'
    case 'unsafe':
      return '文件路径超出安全范围'
    case 'unverified':
      return '无法安全核实当前状态'
  }
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'] as const

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

export function formatChatTime(ms: Ms | null, nowMs: Ms = Date.now()): string {
  if (ms === null) return ''
  const target = new Date(ms)
  const now = new Date(nowMs)

  const targetDayStart = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime()
  const nowDayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const dayDiff = Math.round((nowDayStart - targetDayStart) / 86_400_000)

  const hhmm = `${pad2(target.getHours())}:${pad2(target.getMinutes())}`
  if (dayDiff === 0) return hhmm
  if (dayDiff === 1) return '昨天'
  if (dayDiff > 1 && dayDiff < 7) return WEEKDAYS[target.getDay()] ?? `${target.getMonth() + 1}/${target.getDate()}`
  return `${target.getMonth() + 1}/${target.getDate()}`
}

export function formatTimelineTime(ms: Ms, nowMs: Ms = Date.now()): string {
  const target = new Date(ms)
  const now = new Date(nowMs)
  const targetDayStart = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime()
  const nowDayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const dayDiff = Math.round((nowDayStart - targetDayStart) / 86_400_000)
  const hhmm = `${pad2(target.getHours())}:${pad2(target.getMinutes())}`

  if (dayDiff === 0) return hhmm
  if (dayDiff === 1) return `昨天 ${hhmm}`
  if (dayDiff > 1 && dayDiff < 7) return `${WEEKDAYS[target.getDay()] ?? ''} ${hhmm}`.trim()
  return `${target.getMonth() + 1}月${target.getDate()}日 ${hhmm}`
}

export function shouldShowTimestamp(prevMs: Ms | null, currMs: Ms): boolean {
  if (prevMs === null) return true
  return currMs - prevMs >= 5 * 60 * 1000
}

export function partsToPlainText(
  parts: readonly MessagePart[],
  resolveContactName: (contactId: Id) => string,
): string {
  return parts
    .map((part) => {
      if (part.kind === 'text') return part.text
      if (part.kind === 'mention') return `@${resolveContactName(part.contactId)}`
      return part.text
    })
    .join('')
}

export function normalizeGroupNameKey(raw: string): string {
  return raw.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
}

export function validateGroupName(raw: string, existingKeys: ReadonlySet<string>): string | null {
  const key = normalizeGroupNameKey(raw)
  if (!key) return '请输入分组名称'
  if (key === '未分组') return '“未分组”为系统保留名，请换一个名称'
  if (existingKeys.has(key)) return '已存在同名分组，请换一个名称'
  if (raw.trim().length > 24) return '分组名称不能超过 24 个字符'
  return null
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/

export function validateRelativeCreatePath(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return '请填写要新建的文件名，例如 src/limit.ts'
  if (trimmed.length > 180) return '文件路径过长，请精简'
  if (CONTROL_CHAR_RE.test(trimmed)) return '文件名包含非法字符'
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || trimmed.includes('\\')) {
    return '请填写项目内的普通相对文本文件名'
  }
  if (/^[a-zA-Z]:/.test(trimmed)) {
    return '请填写项目内的普通相对文本文件名'
  }
  const segments = trimmed.split('/')
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || seg.startsWith('.')) {
      return '请填写项目内的普通相对文本文件名'
    }
  }
  return null
}

export function createClientMsgId(): Id {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  const hex = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0')
  return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-8${hex().slice(1)}-${hex()}${hex()}${hex()}`
}
