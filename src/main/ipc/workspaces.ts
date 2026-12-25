import { randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { basename, join } from 'node:path'
import { ErrorCode, isId, type Api, type Workspace } from '@shared/contracts'
import type { Redeem } from '../conversations'
import { validateCreatePath } from '../security'
import { authorized, check, fail, parse, result, type YxinData } from '../storage'
import { revealWorkspaceInFinder, withParent, WorkspaceError, WorkspaceIdentity, type Grants } from '../workspace'
import { request } from './requests'

function checked<T>(action: () => T): T {
  try { return action() }
  catch (error) {
    if (error instanceof WorkspaceError) fail(error.code, '无法确认目录或文件授权。')
    throw error
  }
}

export interface DirectoryPort {
  pickDirectory(): Promise<string | null>
  reveal(path: string): void
  gesture(endpointId?: string): boolean
}

export class WorkspaceAccess {
  private readonly privateRoot: WorkspaceIdentity

  constructor(private readonly data: YxinData) {
    this.privateRoot = WorkspaceIdentity.resolve(data.store.root)
  }

  bound(id: string) {
    authorized(isId(id) && this.data.store.get('SELECT 1 FROM bound_roots WHERE id=?', id))
    const workspace = this.data.workspaces.get(id)
    authorized(isId(workspace.grantRef))
    const identity = WorkspaceIdentity.resolve(workspace.canonicalPath)
    check(identity.canonicalPath === workspace.canonicalPath && identity.physicalKey === workspace.physicalKey &&
      !identity.overlaps(this.privateRoot), ErrorCode.BASE_CHANGED)
    return { workspace, identity }
  }

  blockedKeys() {
    return new Set(this.data.store.all<{ physicalKey: string }>(`SELECT DISTINCT w.physical_key FROM leases l
      JOIN workspaces w ON w.id=l.workspace_id WHERE l.status='blocked'`).map(row => row.physicalKey))
  }

  readonly grants: Grants = (id, purpose) => {
    if (purpose === 'reveal') return null
    const binding = this.bound(id)
    if (purpose === 'write') binding.identity.exclude(this.blockedKeys())
    return binding
  }

  checkCreate(workspaceId: string, path: string) {
    checked(() => {
      validateCreatePath(path)
      const { identity } = this.bound(workspaceId)
      const blocked = this.blockedKeys()
      identity.exclude(blocked)
      withParent(identity, path, (parent, file) =>
        check(!lstatSync(join(parent, file), { throwIfNoEntry: false }), ErrorCode.UNSAFE_PATH), blocked)
    })
  }

  window(port: DirectoryPort, live: () => boolean, blockedKeys = () => this.blockedKeys()) {
    const picks = new Map<string, { identity: WorkspaceIdentity; expiresAt: number }>()
    const s = this.data.store
    const validate = (identity: WorkspaceIdentity) => checked(() => {
      identity.exclude(blockedKeys())
      check(!identity.overlaps(this.privateRoot), ErrorCode.UNSAFE_PATH)
      const roots = s.all<Workspace>('SELECT * FROM workspaces')
      // An unplugged, unrelated project must not prevent new groups. Keep
      // its physical and canonical reservations even while unavailable.
      for (const root of roots) {
        check(!identity.ancestors.includes(root.physicalKey), ErrorCode.LOCK_CONFLICT)
        const path = identity.canonicalPath
        if (identity.physicalKey === root.physicalKey || path === root.canonicalPath ||
          path.startsWith(root.canonicalPath + '/') || root.canonicalPath.startsWith(path + '/'))
          identity.checkBinding([this.bound(root.id).identity])
      }
      identity.verify()
      const name = basename(identity.canonicalPath)
      check(!/[\\\x00-\x1f\u202a-\u202e\u2066-\u2069]/u.test(name), ErrorCode.UNSAFE_PATH)
      return '…/' + name
    })

    const directory: Api['directory'] = {
      pick: input => result(async () => {
        parse(request.pick, input)
        authorized(live() && port.gesture())
        const path = await port.pickDirectory()
        authorized(live())
        check(path)
        const identity = checked(() => WorkspaceIdentity.resolve(path))
        const displayPath = validate(identity)
        const pickId = randomUUID()
        const expiresAt = s.now() + 5 * 60_000
        for (const [id, pick] of picks) if (pick.expiresAt <= s.now()) picks.delete(id)
        picks.set(pickId, { identity, expiresAt })
        return { pickId, expiresAt, displayPath }
      }),
      reveal: input => result(() => {
        const { workspaceId } = parse(request.reveal, input)
        authorized(live() && port.gesture())
        checked(() => revealWorkspaceInFinder(this.bound(workspaceId).workspace,
          id => live() && id === workspaceId ? this.bound(id) : null, path => port.reveal(path)))
      }),
    }
    const redeem: Redeem = async id => {
      const pick = picks.get(id)
      picks.delete(id)
      authorized(live() && pick && pick.expiresAt > s.now())
      const { identity } = pick
      return { displayPath: validate(identity), revalidate: () => validate(identity), physicalKey: identity.physicalKey,
        canonicalPath: identity.canonicalPath, grantRef: randomUUID() }
    }
    return { directory, redeem, dispose: () => picks.clear() }
  }
}
