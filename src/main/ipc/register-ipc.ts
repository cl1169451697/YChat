import { apiResult } from './api-results'
import type { WebFrameMain } from 'electron'
import { z } from 'zod'
import { ErrorCode, IPC, MENU_ACTIONS, type Result } from '@shared/contracts'
import { failure, type MainServices } from './services'
import { request, validPayload } from './requests'

type Frame = Pick<WebFrameMain, 'origin' | 'url' | 'detached' | 'send'>
type Sender = { sender: unknown; senderFrame: Frame | null }
type Handler = (event: Sender, ...args: unknown[]) => Promise<unknown>

// WebContents.ipc is scoped to this window, including its subframes.
interface WindowContents {
  readonly mainFrame: Frame
  readonly ipc: {
    handle(channel: string, listener: Handler): void
    removeHandler(channel: string): void
  }
  isDestroyed(): boolean
  on(event: 'did-start-navigation' | 'render-process-gone' | 'destroyed', listener: () => void): void
}

type Guard = () => boolean
type Subscription = { active: boolean; stop?: () => void }

export function registerIpc(contents: WindowContents, trustedUrl: string, services: MainServices,
  resetWindow?: () => MainServices): void {
  const { ipc } = contents
  const trusted = new URL(trustedUrl)
  const origin = `${trusted.protocol}//${trusted.host}`
  const unauthorized = failure(ErrorCode.UNAUTHORIZED, '未获得操作授权。')
  const invalid = failure(ErrorCode.INVALID, '请检查输入格式。')
  const internal = failure(ErrorCode.INTERNAL, '操作未完成。')
  const channels: string[] = []
  const subscriptions = new Map<number, Subscription>()
  let epoch = 0

  function handle<T extends unknown[]>(channel: string, schema: z.ZodType<T>,
    action: (valid: Guard, ...args: T) => Promise<Result<unknown>>) {
    channels.push(channel)
    ipc.handle(channel, async (event, ...args) => {
      const current = epoch
      const frame = event.senderFrame
      const valid = () => current === epoch && !contents.isDestroyed() && event.sender === contents &&
        frame !== null && !frame.detached && frame === contents.mainFrame && event.senderFrame === frame &&
        frame.origin === origin && frame.url === trusted.href
      try {
        if (!valid()) return unauthorized
        if (!validPayload(args)) return invalid
        const parsed = schema.safeParse(args)
        if (!parsed.success) return invalid
        const result = await action(valid, ...parsed.data)
        return valid() ? apiResult(channel, result, parsed.data) : unauthorized
      } catch {
        return internal
      }
    })
  }

  handle(IPC.contacts.apply, z.tuple([request.contact]), (_, input) =>
    input.op === 'delete' ? services.contacts.apply(input) : services.contacts.apply(input))
  handle(IPC.contacts.readMemory, z.tuple([request.readMemory]), (_, input) => services.contacts.readMemory(input))
  handle(IPC.contacts.writeMemory, z.tuple([request.writeMemory]), (_, input) => services.contacts.writeMemory(input))
  handle(IPC.avatar.presets, z.tuple([]), () => services.avatar.presets())
  handle(IPC.avatar.pick, z.tuple([]), () => services.avatar.pick())
  handle(IPC.groups.apply, z.tuple([request.group]), (_, input) => services.groups.apply(input))
  handle(IPC.directory.pick, z.tuple([request.pick]), (_, input) => services.directory.pick(input))
  handle(IPC.directory.reveal, z.tuple([request.reveal]), (_, input) => services.directory.reveal(input))
  handle(IPC.conversation.apply, z.tuple([request.conversation]), (_, input) => services.conversation.apply(input))
  handle(IPC.onboarding.read, z.tuple([]), () => services.onboarding.read())
  handle(IPC.onboarding.detectCli, z.tuple([request.detectCli]), (_, input) => services.onboarding.detectCli(input))
  handle(IPC.onboarding.complete, z.tuple([request.complete]), (_, input) => services.onboarding.complete(input))
  handle(IPC.endpoint.listApi, z.tuple([]), () => services.endpoint.listApi())
  handle(IPC.endpoint.apply, z.tuple([request.applyApi]), (_, input) => services.endpoint.apply(input))
  handle(IPC.endpoint.testApi, z.tuple([request.testApi]), (_, input) => services.endpoint.testApi(input))
  handle(IPC.endpoint.inspectDelete, z.tuple([request.inspectDelete]), (_, input) => services.endpoint.inspectDelete(input))
  handle(IPC.endpoint.deleteApi, z.tuple([request.deleteApi]), (_, input) => services.endpoint.deleteApi(input))
  handle(IPC.messages.listBefore, z.tuple([request.listBefore]), (_, input) => services.messages.listBefore(input))
  handle(IPC.messages.loadAround, z.tuple([request.loadAround]), (_, input) => services.messages.loadAround(input))
  handle(IPC.app.info, z.tuple([]), () => services.app.info())
  handle(IPC.window.minimize, z.tuple([]), () => services.window.minimize())
  handle(IPC.window.toggleMaximize, z.tuple([]), () => services.window.toggleMaximize())
  handle(IPC.window.close, z.tuple([]), () => services.window.close())
  handle(IPC.endpoint.check, z.tuple([request.check]), (_, input) => services.endpoint.check(input))
  handle(IPC.message.send, z.tuple([request.send]), (_, input) => services.message.send(input))
  handle(IPC.run.cancel, z.tuple([request.cancel]), (_, input) => services.run.cancel(input))
  handle(IPC.snapshot, z.tuple([request.snapshot]), (_, input) => services.snapshot(input))

  handle(IPC.announcement.read, z.tuple([request.announcementRead]), (_, input) => services.announcement.read(input))
  handle(IPC.announcement.update, z.tuple([request.announcementUpdate]), (_, input) => services.announcement.update(input))
  handle(IPC.asset.pick, z.tuple([request.assetPick]), (_, input) => services.asset.pick(input))
  handle(IPC.asset.preview, z.tuple([request.assetPreview]), (_, input) => services.asset.preview(input))
  handle(IPC.asset.saveAs, z.tuple([request.assetSaveAs]), (_, input) => services.asset.saveAs(input))
  handle(IPC.groupFile.list, z.tuple([request.groupFileList]), (_, input) => services.groupFile.list(input))
  handle(IPC.groupFile.apply, z.tuple([request.groupFileApply]), (_, input) => services.groupFile.apply(input))
  handle(IPC.run.getTrace, z.tuple([request.getTrace]), (_, input) => services.run.getTrace(input))
  handle(IPC.run.verifyStop, z.tuple([request.verifyStop]), (_, input) => services.run.verifyStop(input))
  handle(IPC.diff.getDetail, z.tuple([request.getDetail]), (_, input) => services.diff.getDetail(input))
  handle(IPC.diff.checkRollback, z.tuple([request.checkRollback]), (_, input) => services.diff.checkRollback(input))
  handle(IPC.diff.rollback, z.tuple([request.rollback]), (_, input) => services.diff.rollback(input))
  handle(IPC.workspace.inspectBlock, z.tuple([request.inspectBlock]), (_, input) => services.workspace.inspectBlock(input))
  handle(IPC.contacts.decideSuggestion, z.tuple([request.decideSuggestion]), (_, input) => services.contacts.decideSuggestion(input))
  handle(IPC.contacts.resolveMemoryConflict, z.tuple([request.resolveMemoryConflict]), (_, input) => services.contacts.resolveMemoryConflict(input))

  function stop(id: number) {
    const sub = subscriptions.get(id)
    if (!sub) return
    subscriptions.delete(id)
    sub.active = false
    try { sub.stop?.() } catch { /* A broken disposer must not retain other subscriptions. */ }
  }

  async function start(id: number, valid: Guard,
    open: (live: Guard) => Promise<Result<() => void>>): Promise<Result<void>> {
    if (subscriptions.has(id)) return invalid
    const sub: Subscription = { active: true }
    subscriptions.set(id, sub)
    const live = () => sub.active && valid()
    try {
      const result = await open(live)
      if (!result.ok) return result
      if (!live()) {
        result.data()
        return unauthorized
      }
      sub.stop = result.data
      return { ok: true, data: undefined }
    } finally {
      if (sub.active && !sub.stop) stop(id)
    }
  }

  handle(IPC.subscribe, z.tuple([request.subscribe]), (valid, { subscriptionId, chatId, afterEventSeq }) =>
    start(subscriptionId, valid, live => services.subscribe(chatId, afterEventSeq, next => {
      if (live() && (!next.ok || next.data.chatId === chatId)) {
        contents.mainFrame.send(IPC.runEvent, subscriptionId, next)
      }
    })))
  handle(IPC.subscribeChats, z.tuple([request.subscription]), (valid, { subscriptionId }) =>
    start(subscriptionId, valid, live => services.subscribeChats(() => {
      if (live()) contents.mainFrame.send(IPC.chatsChanged, subscriptionId)
    })))
  handle(IPC.app.onMenuAction, z.tuple([request.subscription]), (valid, { subscriptionId }) =>
    start(subscriptionId, valid, live => services.app.onMenuAction(action => {
      if (live() && MENU_ACTIONS.includes(action)) contents.mainFrame.send(IPC.menuAction, subscriptionId, action)
    })))
  handle(IPC.window.onStateChanged, z.tuple([request.subscription]), (valid, { subscriptionId }) =>
    start(subscriptionId, valid, live => services.window.onStateChanged(({ isMaximized }) => {
      if (live() && typeof isMaximized === 'boolean')
        contents.mainFrame.send(IPC.windowState, subscriptionId, { isMaximized })
    })))
  handle(IPC.unsubscribe, z.tuple([request.subscription]), async (_, { subscriptionId }) => {
    stop(subscriptionId)
    return { ok: true, data: undefined }
  })

  function reset() {
    epoch++
    for (const id of subscriptions.keys()) stop(id)
    if (resetWindow && !contents.isDestroyed()) services = resetWindow()
  }
  contents.on('did-start-navigation', reset)
  contents.on('render-process-gone', reset)
  contents.on('destroyed', () => {
    reset()
    for (const channel of channels) ipc.removeHandler(channel)
  })
}
