import type { Session } from '@shared/contracts'

export type SessionScope = Pick<Session, 'localUser' | 'chatId' | 'contactId' | 'joinedSeq' | 'endpointId' | 'configRev'> & {
  accountScope: string
  workspaceId: string | null
  bindingRev: number | null
  memberRev: number
  personaRev: number
  announcementRev: number
  permissionRev: number
  historyRev: number
}
export interface ResumeCheck {
  scope: SessionScope
  previous: { session: Session; scope: SessionScope; stoppedCleanly: boolean; lastActiveAt: number; hasAttachments?: boolean } | null
  latestGeneration: number
  cutSeq: number
  now: number
  verifiedResume: boolean
  hasAttachments?: boolean
}

const identity = ['localUser', 'chatId', 'contactId', 'endpointId', 'joinedSeq', 'configRev'] as const
const scopeKeys = [...identity, 'accountScope', 'workspaceId', 'bindingRev', 'memberRev', 'personaRev',
  'announcementRev', 'permissionRev', 'historyRev'] as const

/** Every attempt gets a new audit generation. P1 never resumes project chats.
 * An invalid candidate must not even return its native handle. */
export class SessionPolicy {
  decide({ scope, previous, latestGeneration, now, cutSeq, verifiedResume, hasAttachments }: ResumeCheck) {
    const generation = latestGeneration + 1
    const fresh = { mode: 'fresh', generation, nativeId: null } as const
    if (hasAttachments || previous?.hasAttachments || !verifiedResume || !previous || scope.workspaceId !== null || scope.bindingRev !== null || !scope.accountScope) return fresh
    const { session, stoppedCleanly, lastActiveAt } = previous
    const idle = now - lastActiveAt
    if (!stoppedCleanly || !Number.isSafeInteger(idle) || idle < 0 || idle >= 30 * 60_000 ||
      !session.nativeId || session.generation !== latestGeneration || session.coverage !== 'full' ||
      session.lastCoveredSeq !== cutSeq || !identity.every(k => session[k] === scope[k]) ||
      !scopeKeys.every(k => scope[k] !== undefined && previous.scope[k] === scope[k])) return fresh
    return { mode: 'resume', generation, nativeId: session.nativeId } as const
  }
}
