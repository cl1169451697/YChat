import { describe, expect, it } from 'vitest'
import { ErrorCode, type RunEvent } from '@shared/contracts'
import { validateGroupName } from '@renderer/lib/format'
import { MockYxinClient } from '@renderer/lib/mock-yxin-client'
import {
  applyRunEventToTimeline,
  mergeLeftSnapshot,
  type TimelineData,
} from '@renderer/lib/timeline-sync'

describe('timeline event stream replay & deduplication (contracts.md §5.2)', () => {
  it('replays duplicate frame 4 -> 5 -> 5 -> 6 appending delta exactly once', () => {
    const chatId = '00000000-0000-4000-8000-000000000001'
    const replyId = '00000000-0000-4000-8000-000000000052'
    const runId = '00000000-0000-4000-8000-000000000061'
    const dispatchId = '00000000-0000-4000-8000-000000000071'

    let timeline: TimelineData = {
      chat: {
        id: chatId,
        kind: 'project',
        title: '限额样例',
        dmContactId: null,
        workspaceId: '00000000-0000-4000-8000-000000000002',
        memberRev: 1,
        rev: 1,
        nextMsgSeq: 3,
        nextEventSeq: 5,
        lastReadMsgSeq: 1,
      },
      workspace: {
        id: '00000000-0000-4000-8000-000000000002',
        displayPath: '…/demo',
        bindingRev: 1,
        lockState: 'writing',
      },
      announcement: null,
      groupFileCount: 0,
      members: [],
      messages: [
        {
          id: replyId,
          chatId,
          msgSeq: 2,
          clientMsgId: null,
          authorContactId: '00000000-0000-4000-8000-000000000031',
          authorName: '老张',
          createdAt: 1797926401000,
          rev: 1,
          state: 'pending',
          parts: [],
          quote: null,
          attachments: [],
          quotedAttachments: [],
          executionSummary: null,
          diffSummary: null,
          suggestion: null,
        },
      ],
      dispatches: [
        {
          id: dispatchId,
          chatId,
          inputId: '00000000-0000-4000-8000-000000000051',
          contactId: '00000000-0000-4000-8000-000000000031',
          joinedSeq: 1,
          replyId,
          cutSeq: 0,
          mode: 'write',
          createPath: 'limit.ts',
          personaRev: 1,
          memberRev: 1,
          workspaceId: '00000000-0000-4000-8000-000000000002',
          bindingRev: 1,
          rev: 1,
          patch: false,
        },
      ],
      runs: [
        {
          id: runId,
          dispatchId,
          generation: 1,
          state: 'running',
          outputVersionId: null,
          error: null,
          manuallyReviewed: false,
        },
      ],
      throughEventSeq: 4,
      hasMoreBefore: false,
      hasMoreAfter: false,
      oldestLoadedMsgSeq: 2,
      newestLoadedMsgSeq: 2,
    }

    const frame5: RunEvent = {
      v: 1,
      chatId,
      eventSeq: 5,
      at: 1797926405000,
      runId,
      generation: 1,
      sourceSeq: 4,
      kind: 'reply.delta',
      payload: { replyId, pos: 0, append: '已创建 limit.ts。@小林 请复核。', rev: 2 },
    }
    const frame6: RunEvent = {
      v: 1,
      chatId,
      eventSeq: 6,
      at: 1797926406000,
      runId,
      generation: 1,
      sourceSeq: 5,
      kind: 'run.finished',
      payload: {
        replyId,
        state: 'succeeded',
        rev: 3,
        error: null,
        outputVersionId: '00000000-0000-4000-8000-000000000082',
      },
    }

    let cursor = 4
    const r1 = applyRunEventToTimeline(timeline, cursor, frame5)
    expect(r1.status).toBe('applied')
    if (r1.status === 'applied') {
      timeline = r1.timeline
      cursor = r1.lastAppliedEventSeq
    }

    // Duplicate frame 5 must be ignored
    const rDup = applyRunEventToTimeline(timeline, cursor, frame5)
    expect(rDup.status).toBe('ignored')

    // Frame 6 completes the message
    const r2 = applyRunEventToTimeline(timeline, cursor, frame6)
    expect(r2.status).toBe('applied')
    if (r2.status === 'applied') {
      timeline = r2.timeline
      cursor = r2.lastAppliedEventSeq
    }

    expect(cursor).toBe(6)
    expect(timeline.messages[0]?.state).toBe('complete')
    expect(timeline.messages[0]?.rev).toBe(3)
    expect(timeline.messages[0]?.parts).toEqual([
      { kind: 'text', text: '已创建 limit.ts。@小林 请复核。' },
    ])
    expect(timeline.runs[0]?.outputVersionId).toBe('00000000-0000-4000-8000-000000000082')

    // Gap triggers resync
    const gapEvent: RunEvent = { ...frame6, eventSeq: 8 }
    expect(applyRunEventToTimeline(timeline, cursor, gapEvent)).toEqual({
      status: 'resync',
      reason: 'gap',
    })
  })

  it('syncs ChatSummary.lockState onto active timeline workspace without clobbering messages', async () => {
    const client = new MockYxinClient()
    const snapRes = await client.snapshot({ chatId: '00000000-0000-4000-8000-000000000001' })
    expect(snapRes.ok).toBe(true)
    if (!snapRes.ok || !snapRes.data.timeline) return

    const leftRes = await client.snapshot({})
    expect(leftRes.ok).toBe(true)
    if (!leftRes.ok) return

    const updatedLeft = {
      ...leftRes.data,
      chats: leftRes.data.chats.map((c) =>
        c.chat.id === snapRes.data.timeline!.chat.id ? { ...c, lockState: 'blocked' as const } : c,
      ),
    }

    const merged = mergeLeftSnapshot(snapRes.data.timeline, updatedLeft)
    expect(merged?.workspace?.lockState).toBe('blocked')
    expect(merged?.messages).toBe(snapRes.data.timeline.messages)
  })
})

describe('MockYxinClient groups, memory optimistic locks, and write confirmation', () => {
  it('moves group contacts to 未分组 (groupId=null) on group delete without losing memory or chat history', async () => {
    const client = new MockYxinClient()
    const before = await client.snapshot({ chatId: '00000000-0000-4000-8000-000000000001' })
    expect(before.ok).toBe(true)
    if (!before.ok) return

    const devGroup = before.data.groups.find((g) => g.name === '研发组')
    expect(devGroup).toBeDefined()
    const devContactsBefore = before.data.contacts.filter((c) => c.groupId === devGroup!.id)
    expect(devContactsBefore.length).toBeGreaterThan(0)

    const delRes = await client.groups.apply({
      op: 'delete',
      id: devGroup!.id,
      expectedRev: devGroup!.rev,
    })
    expect(delRes.ok).toBe(true)

    const after = await client.snapshot({ chatId: '00000000-0000-4000-8000-000000000001' })
    expect(after.ok).toBe(true)
    if (!after.ok) return

    expect(after.data.groups.some((g) => g.id === devGroup!.id)).toBe(false)
    for (const oldContact of devContactsBefore) {
      const moved = after.data.contacts.find((c) => c.id === oldContact.id)
      expect(moved).toBeDefined()
      expect(moved?.groupId).toBeNull()
      expect(moved?.rev).toBe(oldContact.rev + 1)
    }

    // Chat messages and memory remain intact
    expect(after.data.timeline?.messages.length).toBe(before.data.timeline?.messages.length)
    const memRes = await client.contacts.readMemory({ contactId: devContactsBefore[0]!.id })
    expect(memRes.ok).toBe(true)
    if (memRes.ok) {
      expect(memRes.data.memory).toContain('老张的长期记忆')
    }
  })

  it('rejects reserved and duplicate group names', () => {
    const keys = new Set(['研发组'])
    expect(validateGroupName('', keys)).not.toBeNull()
    expect(validateGroupName('未分组', keys)).not.toBeNull()
    expect(validateGroupName('  研发组  ', keys)).not.toBeNull()
    expect(validateGroupName('设计组', keys)).toBeNull()
  })

  it('enforces Persona.rev optimistic locking on memory.md writes', async () => {
    const client = new MockYxinClient()
    const contactId = '00000000-0000-4000-8000-000000000031'
    const read1 = await client.contacts.readMemory({ contactId })
    expect(read1.ok).toBe(true)
    if (!read1.ok) return

    // Simulate concurrent edit advancing Persona.rev
    client.bumpMemoryRevForTest(contactId, '# 并发更新后的最新记忆')

    const conflict = await client.contacts.writeMemory({
      contactId,
      expectedRev: read1.data.rev,
      memory: '# 旧版本草稿',
    })
    expect(conflict.ok).toBe(false)
    if (!conflict.ok) {
      expect(conflict.error.code).toBe(ErrorCode.REV_CONFLICT)
      expect(conflict.error.currentRev).toBe(read1.data.rev + 1)
    }

    // Reloading gets the latest text and succeeds on retry
    const read2 = await client.contacts.readMemory({ contactId })
    expect(read2.ok).toBe(true)
    if (!read2.ok) return
    expect(read2.data.memory).toBe('# 并发更新后的最新记忆')

    const writeOk = await client.contacts.writeMemory({
      contactId,
      expectedRev: read2.data.rev,
      memory: '# 合并后的记忆',
    })
    expect(writeOk.ok).toBe(true)
  })

  it('enforces Conversation.rev optimistic lock on message.send and handles cancelled write confirmation', async () => {
    const client = new MockYxinClient({ streamDelayMs: 10 })
    const chatId = '00000000-0000-4000-8000-000000000001'
    const laoZhangId = '00000000-0000-4000-8000-000000000031'

    const snap = await client.snapshot({ chatId })
    expect(snap.ok).toBe(true)
    if (!snap.ok || !snap.data.timeline) return
    const staleRev = snap.data.timeline.chat.rev

    // Simulate concurrent member change
    client.bumpChatRevForTest(chatId)

    const conflictRes = await client.message.send({
      chatId,
      clientMsgId: '00000000-0000-4000-8000-000000000901',
      parts: [{ kind: 'mention', contactId: laoZhangId }, { kind: 'text', text: ' 试发一条' }],
      expectedRev: staleRev,
    })
    expect(conflictRes.ok).toBe(false)
    if (!conflictRes.ok) {
      expect(conflictRes.error.code).toBe(ErrorCode.REV_CONFLICT)
      expect(conflictRes.error.currentRev).toBe(staleRev + 1)
    }

    // Cancelled write confirmation returns UNAUTHORIZED without mutating timeline
    client.setWriteConfirmHandler(async () => false)
    const msgCountBefore = (await client.snapshot({ chatId }))
    const denied = await client.message.send({
      chatId,
      clientMsgId: '00000000-0000-4000-8000-000000000902',
      parts: [{ kind: 'mention', contactId: laoZhangId }, { kind: 'text', text: ' 写新文件' }],
      write: { createPath: 'new-file.ts' },
      expectedRev: staleRev + 1,
    })
    expect(denied.ok).toBe(false)
    if (!denied.ok) {
      expect(denied.error.code).toBe(ErrorCode.UNAUTHORIZED)
    }
    const msgCountAfter = (await client.snapshot({ chatId }))
    if (msgCountBefore.ok && msgCountAfter.ok) {
      expect(msgCountAfter.data.timeline?.messages.length).toBe(
        msgCountBefore.data.timeline?.messages.length,
      )
    }
  })
})
