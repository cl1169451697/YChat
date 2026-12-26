import { randomUUID } from 'node:crypto'
import { ErrorCode, type ApiRemoved, type DeleteReview, type Phase3Additions } from '@shared/contracts'
import type { CredentialVault } from '../credentials'
import { request, validPayload } from '../ipc/requests'
import { authorized, check, parse, result, revision } from '../storage/errors'
import type { YxinStore } from '../storage/store'
import type { Stored } from './records'

function impact(s: YxinStore, row: Stored) {
  const endpointId = row.id
  const contacts = s.all<DeleteReview['affectedContacts'][number] & { archivedAt: number | null; rev: number }>(
    `SELECT id,display_name,avatar_asset_id,archived_at,rev FROM contacts WHERE endpoint_id=? ORDER BY sort_key,id`, endpointId)
  const active = contacts.filter(c => c.archivedAt === null)
  const sessions = s.all('SELECT id,rev,config_rev FROM sessions WHERE endpoint_id=? ORDER BY id', endpointId)
  const health = s.all('SELECT config_rev,checked_at FROM endpoint_health WHERE endpoint_id=? ORDER BY config_rev', endpointId)
  const evidence = s.all('SELECT config_rev,probe_issue FROM endpoint_evidence WHERE endpoint_id=? ORDER BY config_rev', endpointId)
  const archive = contacts.length || sessions.length || health.length || evidence.length
  return {
    fingerprint: JSON.stringify([row.rev, row.configRev, contacts, sessions, health, evidence]),
    summary: { endpointId, rev: row.rev, disposition: archive ? 'archive' as const : 'delete' as const,
      affectedCount: active.length, affectedContacts: active.slice(0, 5).map(({ id, displayName, avatarAssetId }) =>
        ({ id, displayName, avatarAssetId })) },
  }
}

type Ticket = { review: DeleteReview; owner: symbol; fingerprint: string }
const byStore = new WeakMap<YxinStore, Map<string, Ticket>>()

export function deletion(s: YxinStore, vault: CredentialVault, guard: (gesture?: boolean) => void,
  get: (id: string) => Stored, idle: (id: string) => void, alternative: (id: string) => boolean,
  confirm: (review: DeleteReview) => Promise<boolean>): Pick<Phase3Additions['endpoint'], 'inspectDelete' | 'deleteApi'> {
  const owner = Symbol()
  const tickets = byStore.get(s) ?? new Map<string, Ticket>()
  byStore.set(s, tickets)
  return {
    inspectDelete: input => result(() => {
      check(validPayload([input]))
      const { endpointId } = parse(request.inspectDelete, input)
      return s.enqueue(() => s.tx(() => {
        guard()
        const { summary, fingerprint } = impact(s, get(endpointId))
        const now = s.now()
        for (const [key, t] of tickets) if (now >= t.review.expiresAt ||
          (t.owner === owner && t.review.endpointId === endpointId)) tickets.delete(key)
        const review = { ...summary, reviewId: randomUUID(), expiresAt: now + 60_000,
          hasAlternativeReadyEndpoint: alternative(endpointId) }
        tickets.set(review.reviewId, { owner, review, fingerprint })
        return structuredClone(review)
      }, true))
    }),
    deleteApi: input => result(async () => {
      check(validPayload([input]))
      const { reviewId, endpointId, expectedRev, disposition } = parse(request.deleteApi, input)
      guard(true)
      const ticket = tickets.get(reviewId)
      check(ticket, ErrorCode.APPROVAL_EXPIRED)
      authorized(ticket.owner === owner)
      tickets.delete(reviewId)
      const { review, fingerprint } = ticket
      authorized(review.endpointId === endpointId && review.disposition === disposition)
      const recheck = () => {
        guard()
        const now = s.now()
        check(now < review.expiresAt && now >= review.expiresAt - 60_000, ErrorCode.APPROVAL_EXPIRED)
        revision(expectedRev, review.rev)
        idle(endpointId)
        const row = get(endpointId)
        check(impact(s, row).fingerprint === fingerprint, ErrorCode.REV_CONFLICT)
        return row
      }
      recheck()
      authorized(await confirm(structuredClone(review)))
      return s.enqueue((): ApiRemoved => {
        const old = s.tx(() => {
          const row = recheck()
          if (disposition === 'archive') {
            check(s.run(`UPDATE api_endpoint_settings SET archived_at=?,secret_preview=NULL
              WHERE endpoint_id=? AND archived_at IS NULL`, s.now(), endpointId) === 1)
            check(s.run(`UPDATE endpoints SET credential_ref=?,rev=rev+1,config_rev=config_rev+1
              WHERE id=? AND rev=?`, randomUUID(), endpointId, expectedRev) === 1, ErrorCode.REV_CONFLICT)
          } else {
            check(s.run('DELETE FROM api_endpoint_settings WHERE endpoint_id=?', endpointId) === 1)
            check(s.run('DELETE FROM endpoints WHERE id=? AND rev=?', endpointId, expectedRev) === 1, ErrorCode.REV_CONFLICT)
          }
          s.effects.directory = true
          return row
        })
        return { op: disposition, id: endpointId, cleanup:
          old.access === 'loopback-none' || vault.discard(old.credentialRef) ? 'done' : 'pending' }
      })
    }),
  }
}
