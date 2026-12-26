import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { MessageService, type ApiAdmission } from '@main/conversations'
import { deletion, local, ok, setup } from './fixture'

async function prepare() {
  const f = setup()
  const { id } = ok(await f.endpoint.apply({ op: 'create', expectedRev: 0, value: local })).endpoint
  const contact = await f.contact(id)
  const win = f.data.window()
  const chat = ok(await win.api.conversation.apply({ op: 'create', expectedRev: 0, value: { kind: 'dm', contactId: contact.id } }))
  const input = { chatId: chat.id, expectedRev: chat.rev, clientMsgId: randomUUID(), parts: [{ kind: 'text' as const, text: '离线' }] }
  const review = vi.fn<ApiAdmission['review']>(async () => () => true)
  const service = new MessageService(f.s, f.docs, undefined, undefined, undefined, undefined, undefined,
    { readyApi: f.readyApi, review })
  return { ...f, id, service, input, review, win }
}

it('requires explicit admission, rejects active mutation, and never replays the same client message', async () => {
  const f = await prepare()
  const { id, service, input, review } = f
  expect((await f.win.api.message.send(input)).ok).toBe(false)
  expect(await service.send(input)).toMatchObject({ error: { code: 'ENDPOINT_UNAVAILABLE' } })
  ok(await f.endpoint.testApi({ endpointId: id, configRev: 1 }))
  const dispatch = ok(await service.send(input))
  expect(ok(await service.send(input))).toEqual(dispatch)
  expect(review).toHaveBeenCalledOnce()
  expect(review.mock.calls[0]![0].services[0]!.billingKind).toBe('local_model')
  const inUse = { error: { code: 'ENDPOINT_IN_USE' } }
  expect(await f.endpoint.apply({ op: 'update', id, expectedRev: 1, value: local })).toMatchObject(inUse)
  expect(await f.endpoint.deleteApi(deletion(ok(await f.endpoint.inspectDelete({ endpointId: id }))))).toMatchObject(inUse)
  await expect(f.data.ledger.claim(dispatch.inputId)).rejects.toThrow()
  const tickets = await f.data.ledger.claim(dispatch.inputId, (run, session) =>
    run === dispatch.targets[0]?.runId && session.endpointId === id && session.nativeId === null)
  expect(tickets[0]?.mode).toBe('read')
  f.win.dispose()
})

it('rejects revocation before commit and does not restore one-turn grants after restart', async () => {
  const f = await prepare()
  ok(await f.endpoint.testApi({ endpointId: f.id, configRev: 1 }))
  const permit = vi.fn().mockReturnValueOnce(true).mockReturnValue(false)
  f.review.mockResolvedValueOnce(permit)
  expect(await f.service.send(f.input)).toMatchObject({ error: { code: 'UNAUTHORIZED' } })
  expect(f.s.all('SELECT * FROM messages')).toHaveLength(0)
  const dispatch = ok(await f.service.send(f.input))
  f.data.ledger.recover()
  expect(await f.data.ledger.claim(dispatch.inputId, () => true)).toEqual([])
  expect(f.s.get('SELECT state FROM runs')).toEqual({ state: 'failed' })
  f.win.dispose()
})
