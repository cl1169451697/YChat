import type { IpcRenderer } from 'electron'
import {
  ErrorCode, IPC, MENU_ACTIONS, type ApiV3, type MenuAction, type ArchivedContactView, type ContactChange, type ContactViewV3,
  type Failure, type Remove, type Result, type RunEvent,
} from '@shared/contracts'

type PushListener = (event: unknown, id: number, next: unknown) => void
interface Transport extends Pick<IpcRenderer, 'invoke'> {
  on(channel: string, listener: PushListener): void
  removeListener(channel: string, listener: PushListener): void
}
const invalid: Failure = {
  ok: false, error: { code: ErrorCode.INVALID, message: '请检查输入格式。', retryable: false },
}

export function createApi(ipc: Transport): ApiV3 {
  let sequence = 0

  async function invoke<T>(channel: string, ...args: unknown[]): Promise<Result<T>> {
    try {
      return await ipc.invoke(channel, ...args)
    } catch {
      return { ok: false, error: { code: ErrorCode.INTERNAL, message: '连接已中断。', retryable: false } }
    }
  }

  function apply(input: ContactChange): Promise<Result<ContactViewV3>>
  function apply(input: Remove): Promise<Result<ArchivedContactView>>
  function apply(...args: [ContactChange | Remove]): Promise<Result<ContactViewV3 | ArchivedContactView>> {
    return invoke(IPC.contacts.apply, ...args)
  }

  async function listen(channel: typeof IPC.subscribe | typeof IPC.subscribeChats |
    typeof IPC.app.onMenuAction | typeof IPC.window.onStateChanged, push: string,
    params: { chatId: string; afterEventSeq: number } | Record<string, never>,
    callback: (next: unknown) => void): Promise<Result<() => void>> {
    const subscriptionId = ++sequence
    let active = true
    const listener = (_event: unknown, id: number, next: unknown) => {
      if (active && id === subscriptionId) callback(next)
    }
    // Register before invoking so the service can replay frames during setup.
    ipc.on(push, listener)
    const result = await invoke<void>(channel, { subscriptionId, ...params })
    if (!result.ok) {
      active = false
      ipc.removeListener(push, listener)
      return result
    }
    return {
      ok: true,
      data: () => {
        if (!active) return
        active = false
        ipc.removeListener(push, listener)
        void invoke(IPC.unsubscribe, { subscriptionId })
      },
    }
  }

  return {
    contacts: {
      apply,
      decideSuggestion: (...args) => invoke(IPC.contacts.decideSuggestion, ...args),
      resolveMemoryConflict: (...args) => invoke(IPC.contacts.resolveMemoryConflict, ...args),
      readMemory: (...args) => invoke(IPC.contacts.readMemory, ...args),
      writeMemory: (...args) => invoke(IPC.contacts.writeMemory, ...args),
    },
    avatar: {
      presets: (...args) => invoke(IPC.avatar.presets, ...args),
      pick: (...args) => invoke(IPC.avatar.pick, ...args),
    },
    groups: { apply: (...args) => invoke(IPC.groups.apply, ...args) },
    directory: {
      pick: (...args) => invoke(IPC.directory.pick, ...args),
      reveal: (...args) => invoke(IPC.directory.reveal, ...args),
    },
    conversation: { apply: (...args) => invoke(IPC.conversation.apply, ...args) },
    onboarding: {
      read: (...args) => invoke(IPC.onboarding.read, ...args),
      detectCli: (...args) => invoke(IPC.onboarding.detectCli, ...args),
      complete: (...args) => invoke(IPC.onboarding.complete, ...args),
    },
    endpoint: {
      check: (...args) => invoke(IPC.endpoint.check, ...args),
      listApi: (...args) => invoke(IPC.endpoint.listApi, ...args),
      apply: (...args) => invoke(IPC.endpoint.apply, ...args),
      testApi: (...args) => invoke(IPC.endpoint.testApi, ...args),
      inspectDelete: (...args) => invoke(IPC.endpoint.inspectDelete, ...args),
      deleteApi: (...args) => invoke(IPC.endpoint.deleteApi, ...args),
    },
    messages: {
      listBefore: (...args) => invoke(IPC.messages.listBefore, ...args),
      loadAround: (...args) => invoke(IPC.messages.loadAround, ...args),
    },
    app: {
      info: (...args) => invoke(IPC.app.info, ...args),
      onMenuAction: async listener => {
        if (typeof listener !== 'function') return invalid
        return listen(IPC.app.onMenuAction, IPC.menuAction, {}, action => {
          if (MENU_ACTIONS.includes(action as MenuAction)) listener(action as MenuAction)
        })
      },
    },
    window: {
      minimize: (...args) => invoke(IPC.window.minimize, ...args),
      toggleMaximize: (...args) => invoke(IPC.window.toggleMaximize, ...args),
      close: (...args) => invoke(IPC.window.close, ...args),
      onStateChanged: async listener => {
        if (typeof listener !== 'function') return invalid
        return listen(IPC.window.onStateChanged, IPC.windowState, {}, data => {
          if (data && typeof data === 'object' && 'isMaximized' in data && typeof data.isMaximized === 'boolean')
            listener({ isMaximized: data.isMaximized })
        })
      },
    },
    message: { send: (...args) => invoke(IPC.message.send, ...args) },
    run: {
      cancel: (...args) => invoke(IPC.run.cancel, ...args),
      getTrace: (...args) => invoke(IPC.run.getTrace, ...args),
      verifyStop: (...args) => invoke(IPC.run.verifyStop, ...args),
    },
    announcement: {
      read: (...args) => invoke(IPC.announcement.read, ...args),
      update: (...args) => invoke(IPC.announcement.update, ...args),
    },
    asset: {
      pick: (...args) => invoke(IPC.asset.pick, ...args),
      preview: (...args) => invoke(IPC.asset.preview, ...args),
      saveAs: (...args) => invoke(IPC.asset.saveAs, ...args),
    },
    groupFile: {
      list: (...args) => invoke(IPC.groupFile.list, ...args),
      apply: (...args) => invoke(IPC.groupFile.apply, ...args),
    },
    diff: {
      getDetail: (...args) => invoke(IPC.diff.getDetail, ...args),
      checkRollback: (...args) => invoke(IPC.diff.checkRollback, ...args),
      rollback: (...args) => invoke(IPC.diff.rollback, ...args),
    },
    workspace: {
      inspectBlock: (...args) => invoke(IPC.workspace.inspectBlock, ...args),
    },
    snapshot: (...args) => invoke(IPC.snapshot, ...args),
    subscribe: async (chatId, afterEventSeq, onEvent) => {
      if (typeof onEvent !== 'function') return invalid
      return listen(IPC.subscribe, IPC.runEvent, { chatId, afterEventSeq }, next => onEvent(next as Result<RunEvent>))
    },
    subscribeChats: async onChanged => {
      if (typeof onChanged !== 'function') return invalid
      return listen(IPC.subscribeChats, IPC.chatsChanged, {}, () => onChanged())
    },
  }
}
