import { ErrorCode } from '@shared/contracts'

const messages = {
  NOT_INSTALLED: '未安装本机客户端。',
  ATTACHMENT_UNSUPPORTED: '当前端点无法安全接收附件，请移除图片或更换接收者后重新发送。',
  ASSET_REJECTED: '附件内容或授权校验失败，请重新选择。',
  CONTEXT_LIMIT: '材料超过上下文上限，请缩短后重新发送。',
  DRIVER_UNAVAILABLE: '该引擎未启用或入口不可用，请检查端点配置。',
  UNSUPPORTED_VERSION: '版本不支持，请使用 1.5.5 或以上的 Antigravity。',
  AUTH_REQUIRED: '请本人在对应客户端完成登录后再试。',
  BILLING_DENIED: '仅允许使用本机客户端登录，已阻止其他计费方式。',
  RATE_LIMITED: '已达到使用限制，请稍后再试。未切换账号或付费接口。',
  ISOLATION_REQUIRED: '尚未确认运行隔离与授权，已阻止启动。',
  PROTOCOL_ERROR: '引擎响应格式异常，已停止本轮。',
  FRAME_LIMIT: '引擎消息超过安全上限。',
  TIMEOUT: '引擎响应超时，正在核实停止状态。',
  STALE_GENERATION: '本轮身份或代次已失效。',
  RUN_FAILED: '引擎运行失败，请检查本机客户端。',
} as const

export type DriverStatus = keyof typeof messages

export class DriverError extends Error {
  rejectedBeforeExecution = false
  readonly code: ErrorCode
  constructor(readonly status: DriverStatus) {
    super(messages[status])
    this.code = status === 'ATTACHMENT_UNSUPPORTED' || status === 'ASSET_REJECTED' || status === 'CONTEXT_LIMIT'
      ? ErrorCode[status] : status === 'STALE_GENERATION' ? ErrorCode.STALE_GENERATION :
      ['TIMEOUT', 'PROTOCOL_ERROR', 'FRAME_LIMIT', 'RUN_FAILED'].includes(status)
        ? ErrorCode.RUN_FAILED : ErrorCode.ENDPOINT_UNAVAILABLE
  }
}

// Never forward upstream strings, including auth responses and provider stack traces.
export function driverError(raw: unknown): DriverError {
  if (raw instanceof DriverError) return raw
  const text = raw instanceof Error ? raw.message : JSON.stringify(raw) ?? ''
  if (/billing_error|api[_ -]?key|extra usage|not subscribed|pay.as.you.go/i.test(text))
    return new DriverError('BILLING_DENIED')
  if (/\b429\b|rate.?limit|too many requests|resource_exhausted|usageLimitExceeded|quota/i.test(text))
    return new DriverError('RATE_LIMITED')
  if (/\b401\b|unauth|authentication_(?:error|failed)|failed to authenticate|not (?:logged|signed) in|login required|auth(?:entication)?.?required|-32000\b/i.test(text))
    return new DriverError('AUTH_REQUIRED')
  return new DriverError('RUN_FAILED')
}
