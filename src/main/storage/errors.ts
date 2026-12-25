import { createHash } from 'node:crypto'
import { ErrorCode, type Drift, type Failure, type Result, type YxinError } from '@shared/contracts'
import type { ZodType } from 'zod'

export class DataError extends Error {
  constructor(readonly detail: YxinError) { super(detail.message) }
}

export function fail(code: ErrorCode, message: string, extra: Partial<Omit<YxinError, 'code' | 'message'>> & { driftedFiles?: Drift[] } = {}): never {
  const { driftedFiles, ...detail } = extra
  if (code === ErrorCode.ROLLBACK_CONFLICT) {
    throw new DataError({ code, message, retryable: false,
      driftedFiles: driftedFiles ?? [{ index: null, reason: 'unverified' }] })
  }
  const retryable = [ErrorCode.REV_CONFLICT, ErrorCode.LOCK_CONFLICT, ErrorCode.PROBE_TIMEOUT,
    ErrorCode.MEMORY_CONFLICT_STALE].includes(code)
  throw new DataError({ code, message, retryable, ...detail })
}

export function check(value: unknown, code = ErrorCode.INVALID, message = '请检查输入。'): asserts value {
  if (!value) fail(code, message)
}

export function authorized(value: unknown): asserts value {
  check(value, ErrorCode.UNAUTHORIZED, '未获得操作授权。')
}

export function revision(expected: number, current: number) {
  if (expected !== current) fail(ErrorCode.REV_CONFLICT, '版本已变化，请刷新后重试。', { currentRev: current })
}

export function parse<T>(schema: ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input)
  check(result.success)
  return result.data
}

export function failure(error: unknown): Failure {
  return { ok: false, error: error instanceof DataError ? error.detail :
    { code: ErrorCode.INTERNAL, message: '本地数据异常，请核对后重试。', retryable: false } }
}

export async function result<T>(fn: () => T | Promise<T>): Promise<Result<T>> {
  try { return { ok: true, data: await fn() } }
  catch (error) { return failure(error) }
}

export function sha256(bytes: string | Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function validText(value: string, maxBytes = 1024 * 1024) {
  check(!value.includes('\0') && Buffer.byteLength(value) <= maxBytes && Buffer.from(value).toString() === value)
  return value
}
