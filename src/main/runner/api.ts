import { ErrorCode, type CodeVersion } from '@shared/contracts'
import type { createApiEndpoints } from '../api-endpoints'
import { streamChat } from '../api-transport'
import { guard, type ApiLease, type Ticket } from '../conversations/leases'
import { currentRun } from '../conversations/run-state'
import { driverPrompt } from '../drivers'
import type { TokenBudget } from '../router/context'
import { authorized, DataError, fail, type YxinData } from '../storage'
import { attachmentReader, projected } from './inputs'

export type ApiDispatch = Pick<ReturnType<typeof createApiEndpoints>, 'readyApi' | 'withChatTarget'> & {
  apiLease: ApiLease
  live(): boolean
  confirm(name: string, base: string, files: { path: string; sha256: string }[]): Promise<boolean>
}

// HTTP owns no child process. Keep the read lease until the transport's finally
// has closed the socket, including when the outer deadline or epoch wins.
export async function deliverApi(data: YxinData, ticket: Ticket, api: ApiDispatch, cancel: AbortController,
  budget: TokenBudget, evidence: CodeVersion | null, checkProject: () => void) {
  const { ledger, store: s } = data
  const { runId, generation } = ticket
  let disclosed = false, posted = false, received = false
  // The grant deadline applies before transmission. Already admitted streams
  // remain bound to the live document, same ticket, binding and generation.
  const apiLease: ApiLease = (id, current) => posted
    ? id === runId && current.generation === generation && !cancel.signal.aborted && api.live()
    : api.apiLease(id, current)
  const { d, session } = guard(s, ticket, 'starting', apiLease)
  const { endpointId, configRev } = session
  const endpoint = api.readyApi(endpointId, configRev)
  const read = attachmentReader(s, ticket, d.inputId)
  let failure: ErrorCode | null = null
  let draining: Promise<unknown> | undefined
  const authorize = () => {
    if (cancel.signal.aborted) return false
    guard(s, ticket, received ? 'running' : 'starting', apiLease)
    if (!posted) {
      api.readyApi(endpointId, configRev)
      checkProject()
    }
    return true
  }
  const send = async (text: string) => {
    const input = [{ role: 'user' as const, text }]
    const result = await api.withChatTarget(endpointId, configRev, cancel.signal, authorize, (target, signal) => {
      const task = streamChat(target, input, signal, async delta => {
        await s.write(() => {
          authorized(received && authorize())
          authorized(ledger.appendInTransaction(ticket, delta))
        })
      }, {
        beforePost() { authorized(!posted && authorize()); posted = true },
        received() {
          authorized(!received && authorize())
          s.tx(() => ledger.acknowledgeInTransaction(ticket, 'api-stream'))
          received = true
        },
      })
      draining = task
      return task
    })
    if (!result.ok) fail(result.error.code, '请求未完成。')
    authorized(received && authorize())
  }
  try {
    await ledger.deliver(ticket, {
      supervised: true, apiLease, evidence,
      budget: { ...budget, serialize: driverPrompt,
        serializeV2: (pack, bytes) => driverPrompt(projected(pack, s, ticket), (_, i) => bytes[i]!) },
      runner: {
        async open() { authorized(authorize()) },
        async send(pack) { authorized(pack.policy.mode === 'read'); await send(driverPrompt(pack)) },
        async probe() { return fail(ErrorCode.UNAUTHORIZED, '请单独测试连接。') },
        async cancel() { cancel.abort() }, async close() {},
      },
      async authorize(_, code) {
        if (code?.files.length && !disclosed) {
          const { name } = s.one<{ name: string }>('SELECT author_name name FROM messages WHERE id=?', d.replyId)
          authorized(await api.confirm(name, endpoint.apiBase, code.files.map(({ path, sha256 }) => ({ path, sha256 }))))
          disclosed = true
        }
        return authorize()
      },
      async sendV2(pack, bytes, prompt) {
        authorized(pack.policy.mode === 'read' && pack.p2.attachments.every(a => a.mime === 'text/plain'))
        const input = projected(pack, s, ticket)
        authorized(bytes.every((value, i) => value.equals(read(input, i))) && prompt === driverPrompt(input, read))
        await send(prompt)
      },
    })
  } catch (cause) {
    failure = cause instanceof DataError ? cause.detail.code : ErrorCode.RUN_FAILED
  } finally {
    await draining
  }
  s.tx(() => {
    const r = currentRun(s, runId, generation)
    if (r.state === 'failed') return // budget or preflight already settled by RunLedger
    if (r.state === 'stopping') return ledger.settleInTransaction(ticket, 'cancelled')
    if (posted && !received && (failure === ErrorCode.NETWORK_ERROR || failure === ErrorCode.PROBE_TIMEOUT ||
      failure === ErrorCode.UNAUTHORIZED || failure === ErrorCode.PROTOCOL_ERROR)) {
      // The HTTP task above has drained and closed its socket. A missing
      // remote receipt is not a local writer. Keep the uncertainty on the
      // failed reply, close the outbox and never retry this clientMsgId.
      authorized(ticket.mode === 'read' && draining)
      return ledger.settleInTransaction(ticket, 'failed', ErrorCode.DELIVERY_UNKNOWN)
    }
    ledger.settleInTransaction(ticket, failure ? 'failed' : 'succeeded', failure)
  })
}
