import { phase3Input } from '@shared/contracts/phase3-input'
import { z } from 'zod'
import { isId, MEMORY_PHRASES } from '@shared/contracts'
import { validateCreatePath } from '../security/policy'

// Check the original graph before Zod reconstructs objects. Reject sparse
// arrays, accessors, exotic prototypes, cycles and explicit undefined.
export function validPayload(args: unknown[]): boolean {
  let remaining = 16384
  let bytes = 4 * 1024 * 1024
  function visit(value: unknown, depth: number): boolean {
    if (--remaining < 0 || depth > 6) return false
    if (typeof value === 'string') return (bytes -= Buffer.byteLength(value)) >= 0
    if (typeof value !== 'object' || value === null) return value === null || Number.isSafeInteger(value)
    const prototype = Object.getPrototypeOf(value)
    const array = Array.isArray(value)
    if (array ? prototype !== Array.prototype || value.length > 4096
              : prototype !== Object.prototype && prototype !== null) return false
    const keys = Reflect.ownKeys(value)
    if (array ? keys.length !== value.length + 1 : keys.length > 32) return false
    return keys.every((key, i) => {
      if (array && key === 'length') return true
      if (typeof key !== 'string' || key.length > 64 || (array && String(i) !== key)) return false
      const entry = Object.getOwnPropertyDescriptor(value, key)
      return !!entry?.enumerable && 'value' in entry && visit(entry.value, depth + 1)
    })
  }
  return visit(args, 0)
}

const object = z.strictObject
// Empty and all-optional shapes also need a prototype check: structured clone
// can transport a Date or Map with no enumerable own fields.
const plain = z.unknown().refine(value => {
  if (typeof value !== 'object' || value === null) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
})
const id = z.string().refine(isId)
const text = z.string()
const rev = z.int().positive()
const cursor = z.int().nonnegative()
const create = <T extends z.ZodType>(value: T) =>
  object({ op: z.literal('create'), expectedRev: z.literal(0), value })
const update = <T extends z.ZodType>(value: T) =>
  object({ op: z.literal('update'), id, expectedRev: rev, value })
const remove = object({ op: z.literal('delete'), id, expectedRev: rev })
const contact = object({
  endpointId: id, groupId: id.nullable(), displayName: text, avatarAssetId: id.nullable(),
  sortKey: z.int(), instructions: text,
})
const group = object({ name: text, sortKey: z.int() })
const project = { title: text, memberIds: z.array(id) }
const part = z.discriminatedUnion('kind', [
  object({ kind: z.literal('text'), text }),
  object({ kind: z.literal('mention'), contactId: id }),
  object({ kind: z.literal('code'), language: text, text }),
])

const utf8 = (maxBytes: number) => text.max(maxBytes).refine(value =>
  !value.includes('\0') && Buffer.byteLength(value) <= maxBytes && Buffer.from(value).toString() === value)
const chat = { chatId: id }
const run = { runId: id, generation: rev }
const root = { workspaceId: id, expectedBindingRev: rev }
const diff = { ...chat, ...run, diffId: id, expectedRev: rev, expectedBindingRev: rev }
const picked = { kind: z.literal('picked'), pickId: id }
const message = { kind: z.literal('message'), attachmentId: id }
const groupRef = { kind: z.literal('group'), groupFileId: id, expectedRev: rev }
const preview = { ...chat, variant: z.enum(['thumb', 'full', 'text']) }
const suggestion = { contactId: id, suggestionId: id, expectedRev: rev, expectedPersonaRev: rev }
const conflict = { contactId: id, conflictId: id, expectedRev: rev }
const path = utf8(1024).refine(value => {
  try { validateCreatePath(value); return true } catch { return false }
})
const files = z.array(object({ op: z.enum(['create', 'modify']), path })).min(1).max(8)
  .refine(items => new Set(items.map(item => item.path.normalize('NFKC').toLowerCase())).size === items.length)
const attachments = z.array(z.discriminatedUnion('kind', [object(picked), object(message), object(groupRef)])).max(4)
const send = object({
  chatId: id, clientMsgId: id, parts: z.array(part).max(1024), expectedRev: rev,
  replyToMessageId: id.exactOptional(), attachments: attachments.exactOptional(),
  write: z.union([object({ createPath: text }), object({ files })]).exactOptional(),
}).refine(input => !!(input.parts.length || input.attachments?.length) &&
  (input.replyToMessageId !== undefined || !input.attachments?.some(a => a.kind === 'message')))

// Strict structural checks only. Passing this boundary never grants object or file access.
export const request = {
  ...phase3Input,
  contact: z.union([create(contact.extend({ initialMemory: text.exactOptional() })), update(contact), remove]),
  readMemory: object({ contactId: id }),
  writeMemory: object({ contactId: id, expectedRev: rev, memory: text }),
  group: z.union([create(group), update(group), remove]),
  pick: plain.pipe(object({})).transform((): Record<string, never> => ({})),
  reveal: object({ workspaceId: id }),
  conversation: z.union([
    create(z.discriminatedUnion('kind', [
      object({ kind: z.literal('dm'), contactId: id }),
      object({ kind: z.literal('project'), ...project, pickId: id }),
    ])),
    update(object({ ...project, expectedMemberRev: rev })),
    object({ op: z.literal('read'), id, throughMsgSeq: cursor }),
  ]),
  check: object({ endpointId: id, configRev: rev }),
  send,
  announcementRead: object({ ...chat, seenRev: rev.exactOptional() }),
  announcementUpdate: object({ ...chat, expectedChatRev: rev, expectedRev: cursor, content: utf8(4096) }),
  assetPick: object({ ...chat, kind: z.enum(['image', 'text']) }),
  assetPreview: z.discriminatedUnion('kind', [
    object({ ...preview, ...picked }), object({ ...preview, ...message }), object({ ...preview, ...groupRef }),
  ]),
  assetSaveAs: z.discriminatedUnion('kind', [object({ ...chat, ...message }), object({ ...chat, ...groupRef })]),
  groupFileList: object({ ...chat, filter: z.enum(['all', 'image', 'file']),
    query: utf8(256).refine(value => [...value].length <= 64).exactOptional(), afterId: id.exactOptional() }),
  groupFileApply: z.discriminatedUnion('op', [
    object({ ...chat, op: z.literal('save'), attachmentId: id }),
    object({ ...chat, op: z.literal('remove'), groupFileId: id, expectedRev: rev }),
  ]),
  getTrace: object({ ...chat, ...run, afterStep: cursor, expectedRev: rev }),
  verifyStop: z.union([
    object({ ...chat, ...run, ...root, reviewId: id }), object({ ...chat, ...run, workspaceId: z.null() }),
  ]),
  getDetail: object({ ...diff, index: cursor.max(7), offset: cursor }),
  checkRollback: object(diff),
  rollback: object({ ...diff, checkId: id }),
  inspectBlock: z.discriminatedUnion('mode', [
    object({ ...chat, ...root, mode: z.literal('inspect') }), object({ ...chat, ...root, ...run, mode: z.literal('recheck') }),
  ]),
  decideSuggestion: z.discriminatedUnion('action', [
    object({ ...suggestion, action: z.literal('dismiss') }),
    object({ ...suggestion, action: z.literal('remember'), editedContent: z.enum(Object.values(MEMORY_PHRASES).flat()).exactOptional() }),
  ]),
  resolveMemoryConflict: z.union([
    object({ ...conflict, choice: z.enum(['keep', 'external']) }),
    object({ ...conflict, choice: z.literal('merge'), memory: utf8(1024 * 1024) }),
  ]),
  cancel: object({ runId: id, generation: rev }),
  snapshot: plain.pipe(phase3Input.snapshot),
  subscribe: object({ subscriptionId: rev, chatId: id, afterEventSeq: cursor }),
  subscription: object({ subscriptionId: rev }),
}
