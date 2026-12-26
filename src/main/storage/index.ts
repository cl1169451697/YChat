import { ErrorCode, type ApiV2 } from '@shared/contracts'
import { AnnouncementService } from '../announcements'
import { AttachmentService, GroupFileService, type AttachmentPorts } from '../attachments'
import { MemorySuggestionService } from '../memory'
import { recoverResolutions } from '../memory/conflicts'
import { DiffLedgerService } from '../conversations/diff-ledger'
import { RunTraceService } from '../conversations/trace'
import { ContactService } from '../contacts/contacts'
import { ContactGroupService } from '../contacts/groups'
import { ConversationService, WorkspaceStore, type Redeem } from '../conversations/conversations'
import { EventJournal, type Visibility } from '../conversations/events'
import { RunLedger } from '../conversations/ledger'
import type { RunKey } from '../conversations/leases'
import { MessageService, type ApiAdmission, type CheckDispatch, type ConfirmPatch, type ConfirmWrite } from '../conversations/send'
import { SnapshotService } from '../conversations/snapshot'
import { ContextPackBuilder } from '../router/context'
import { AvatarStore, type Decoder, type PickedImage } from './avatars'
import { DocumentStore } from './documents'
import { fail, result } from './errors'
import { EndpointStore } from './endpoints'
import { YxinStore, type StoreOptions } from './store'

export * from './store'
export * from './avatars'
export * from './documents'
export * from './endpoints'
export * from './errors'

export * from '../announcements'
export * from '../attachments'
export * from '../conversations/trace'
export * from '../conversations/diff-ledger'
export * from '../memory'

export interface WindowPorts extends AttachmentPorts {
  /** Enable v2 conflict comparison even for interrupted legacy mirror installations. */
  phase2?: boolean
  verifyStop?: ApiV2['run']['verifyStop']
  confirmPatch?: ConfirmPatch
  visible?: Visibility
  redeem?: Redeem
  confirmWrite?: ConfirmWrite
  admission?: ApiAdmission
  checkDispatch?: CheckDispatch
  pickImage?: () => Promise<PickedImage | null>
  decoder?: Decoder
}

export type DataServices = Omit<ApiV2, 'directory' | 'endpoint' | 'diff' | 'workspace'> & {
  diff: Pick<ApiV2['diff'], 'getDetail'>
}

/** Construct once at main-process startup. Compose window.api with trusted
 * directory and endpoint IPC ports. Never expose the other objects via IPC. */
export class YxinData {
  readonly store: YxinStore
  readonly documents: DocumentStore
  readonly endpoints: EndpointStore
  readonly workspaces: WorkspaceStore
  readonly context: ContextPackBuilder
  readonly ledger: RunLedger
  readonly trace: RunTraceService
  readonly diffs: DiffLedgerService
  readonly groups: ContactGroupService

  constructor(root: string, options: StoreOptions = {}) {
    this.store = new YxinStore(root, options)
    this.documents = new DocumentStore(this.store)
    this.endpoints = new EndpointStore(this.store)
    this.workspaces = new WorkspaceStore(this.store)
    this.context = new ContextPackBuilder(this.store, this.documents)
    this.ledger = new RunLedger(this.store, this.context)
    this.groups = new ContactGroupService(this.store)
    this.trace = new RunTraceService(this.store)
    this.diffs = new DiffLedgerService(this.store, this.documents)
    this.ledger.recover()
    recoverResolutions(this.store, this.documents)
    this.documents.recoverPrevious()
    this.documents.repairPending()
  }

  onStop(listener: (key: RunKey) => void) {
    const receive = ({ stop }: { stop: RunKey[] }) => {
      for (const key of stop) listener(key)
    }
    this.store.listeners.add(receive)
    return () => { this.store.listeners.delete(receive) }
  }

  window(ports: WindowPorts = {}) {
    const s = this.store
    let closed = false
    const visible: Visibility = id => !closed && (ports.visible?.(id) ?? true)
    const assets = new AttachmentService(s, visible, ports)
    const groupFiles = new GroupFileService(s, visible)
    const announcements = new AnnouncementService(s, this.documents, visible, ports.epoch)
    const memory = new MemorySuggestionService(s, this.documents, visible)
    const trace = new RunTraceService(s, visible)
    const avatars = new AvatarStore(s, ports.pickImage, ports.decoder)
    const journal = new EventJournal(s, visible)
    const messages = new MessageService(s, this.documents, ports.phase2 ? undefined : ports.confirmWrite,
      visible, ports.checkDispatch, assets, ports.confirmPatch, ports.admission)
    const contacts = new ContactService(s, this.documents, avatars, ports.phase2, ports.epoch)
    const snapshots = new SnapshotService(s, this.documents, this.endpoints, visible)
    const conversations = new ConversationService(s, ports.redeem, visible)
    const api: DataServices = {
      diff: { getDetail: new DiffLedgerService(s, this.documents, visible).getDetail },
      announcement: { read: announcements.read, update: announcements.update },
      asset: { pick: assets.pick, preview: assets.preview, saveAs: assets.saveAs },
      groupFile: { list: groupFiles.list, apply: groupFiles.apply },
      contacts: { decideSuggestion: memory.decideSuggestion, resolveMemoryConflict: contacts.conflicts.resolve,
        apply: contacts.apply, readMemory: contacts.readMemory, writeMemory: contacts.writeMemory },
      groups: { apply: this.groups.apply }, conversation: { apply: conversations.apply },
      message: { send: messages.send },
      run: { getTrace: trace.getTrace, ...this.ledger.cancellation(visible),
        // A standalone data window cannot attest to process exit.
        verifyStop: ports.verifyStop ?? (() => result(() => fail(ErrorCode.UNAUTHORIZED, '未获得核实授权。'))) },
      avatar: { presets: avatars.presets, pick: avatars.pick },
      snapshot: async input => {
        const res = await snapshots.snapshot(input)
        if (res.ok && res.data.timeline && !ports.activeChat) assets.selectChat(res.data.timeline.chat.id)
        return res
      }, subscribe: journal.subscribe, subscribeChats: journal.subscribeChats,
    }
    return { api, contacts, avatars, resolveAttachment: assets.resolveAttachment, selectChat: assets.selectChat,
      dispose: () => {
        closed = true
        journal.dispose()
        avatars.dispose()
        assets.dispose()
        contacts.conflicts.dispose()
      } }
  }

  close() { return this.store.close() }
}
