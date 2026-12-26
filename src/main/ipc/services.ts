import { phase3Stubs } from './phase3'
import { ErrorCode, phase2Stubs, type ApiV3, type Failure } from '@shared/contracts'

// One instance per trusted window. Implementations own user, object and revision checks.
export type MainServices = ApiV3

export function failure(code: Exclude<ErrorCode, ErrorCode.ROLLBACK_CONFLICT>, message: string): Failure {
  return { ok: false, error: { code, message, retryable: false } }
}

// Preserve the v1 marker on the original methods.
async function notImplemented(): Promise<Failure> {
  return failure(ErrorCode.INTERNAL, 'NotImplemented')
}

export function createStubServices(): MainServices {
  const phase3 = phase3Stubs()
  const additions = phase2Stubs()
  return {
    ...additions, ...phase3,
    contacts: { ...additions.contacts, apply: notImplemented, readMemory: notImplemented, writeMemory: notImplemented },
    avatar: { presets: notImplemented, pick: notImplemented },
    groups: { apply: notImplemented },
    directory: { pick: notImplemented, reveal: notImplemented },
    conversation: { apply: notImplemented },
    endpoint: { ...phase3.endpoint, check: notImplemented },
    message: { send: notImplemented },
    run: { ...additions.run, cancel: notImplemented },
    snapshot: notImplemented,
    subscribe: notImplemented,
    subscribeChats: notImplemented,
  }
}
