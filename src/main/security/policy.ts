import { owned } from '../platform/files'
import { randomUUID } from 'node:crypto'
import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { ErrorCode, type Engine, type Workspace, type PathRequest, type Proposal, type CodeVersion } from '@shared/contracts'
import { materialText } from '../drivers/attachments'
import { parseFrame } from '../drivers/transport'
import type { RunKey } from '../runner'
import { authorized, type Baseline, relativeParts, requireSafe, sha256, textOnly,
  withParent, WorkspaceSnapshotService } from '../workspace'

export type WriteScope = RunKey & {
  workspace: Workspace
  baseline: Baseline
  providerCode: Engine
  mode: 'read' | 'write'
  createPath: string | null
}
export type CreateProposal = { operation: 'create'; relativePath: string; content: string }

export type ApprovalToken = Readonly<RunKey & {
  approvalId: string; workspaceId: string; relativePath: string; contentSha256: string
  baselineId: string; providerCode: Engine; expiresAt: number
}>

export interface NativeApprovalPrompter {
  review?(request: Readonly<BatchReview>): Promise<boolean>
  confirm(request: ApprovalToken, displayPath: string, content: string): Promise<boolean>
}

export function validateCreatePath(path: string) {
  const name = relativeParts(path).at(-1)!
  requireSafe(/\.(?:txt|md|ts|tsx|js|jsx|css|html|py|rs|go|java|c|cpp|h|swift|json|csv)$/i.test(name))
}

// A trusted dispatch + active gesture grant are required. Group announcements,
// agent messages and repository content never constitute a grant or confirmation.
export class WritePolicyGate {
  constructor(readonly snapshots: WorkspaceSnapshotService,
              private readonly current: (scope: Readonly<WriteScope>) => boolean = () => false) {}

  assertCurrent(scope: BatchScope) { requireSafe(this.current(scope), ErrorCode.UNAUTHORIZED) }

  validateBatch(scope: BatchScope, proposal: Proposal) {
    requireSafe(this.current(scope) && scope.mode === 'write' && scope.fence > 0 &&
      ['codex', 'antigravity', 'claude-code'].includes(scope.providerCode), ErrorCode.UNAUTHORIZED)
    const files = normalizeScope(scope.files)
    requireSafe(proposal && Object.keys(proposal).join() === 'files' && Array.isArray(proposal.files) &&
      proposal.files.length === files.length, ErrorCode.PATCH_INVALID)
    const root = authorized(this.snapshots.grants, scope.workspace, 'write')
    const before = this.snapshots.evidence(scope.workspace, scope.baseline, modified(files))
    let total = 0
    const rows = files.map(({ path, op }) => {
      const candidate = proposal.files.find(item => item?.path === path)
      const old = before.files.find(file => file.path === path)
      requireSafe(candidate && Object.keys(candidate).sort().join() === 'op,path,text' && candidate.op === op &&
        materialText(candidate.text) && candidate.text.trim().length && candidate.text !== old?.text &&
        (!old || materialText(old.text)) && (total += Buffer.byteLength(candidate.text)) <= 262144,
      ErrorCode.PATCH_INVALID)
      const mode = withParent(root, path, (parent, file) => {
        const stat = lstatSync(join(parent, file), { throwIfNoEntry: false })
        const aliases = readdirSync(parent).filter(name => pathKey(name) === pathKey(file))
        requireSafe(op === 'create' ? !aliases.length : aliases.length === 1 && aliases[0] === file)
        requireSafe(op === 'create' ? !stat : stat?.isFile() && stat.nlink === 1 && owned(join(parent,file),stat,0o7111))
        return stat ? stat.mode & 0o777 : 0o600
      })
      return { op, path, mode, before: old?.text ?? null, after: candidate.text,
        expectedBeforeSha256: old?.sha256 ?? null, afterSha256: sha256(candidate.text) }
    })
    return { root, rows, allFilesHash: hashRows(rows) }
  }

  validate(scope: WriteScope, proposal: CreateProposal) {
    requireSafe(scope.mode === 'write' && this.current(scope) === true &&
      (scope.providerCode === 'codex' || scope.providerCode === 'antigravity' || scope.providerCode === 'claude-code') &&
      proposal?.operation === 'create' && proposal.relativePath === scope.createPath &&
      Object.keys(proposal).sort().join(',') === 'content,operation,relativePath' &&
      textOnly(proposal.content), ErrorCode.UNAUTHORIZED)
    const path = proposal.relativePath
    validateCreatePath(path)
    const root = authorized(this.snapshots.grants, scope.workspace, 'write')
    requireSafe(this.snapshots.unchanged(scope.workspace, scope.baseline), ErrorCode.BASE_CHANGED)
    withParent(root, path, (parent, file) => {
      requireSafe(!lstatSync(join(parent, file), { throwIfNoEntry: false }))
    })
    return root
  }
}

function binding(scope: WriteScope, proposal: CreateProposal) {
  return { runId: scope.runId, generation: scope.generation, workspaceId: scope.workspace.id,
    relativePath: proposal.relativePath, contentSha256: sha256(proposal.content),
    baselineId: scope.baseline.id, providerCode: scope.providerCode }
}

const keyOf = (key: RunKey) => JSON.stringify([key.runId, key.generation])

export class ApprovalGate {
  private readonly live = new Map<string, ApprovalToken>()
  private readonly batches = new Map<string, BatchToken>()
  private readonly revoked = new Set<string>()

  constructor(readonly policy: WritePolicyGate, private readonly native: NativeApprovalPrompter,
              private readonly now = Date.now, private readonly ttlMs = 60_000) {}

  revoke(key: RunKey) {
    for (const [id, token] of this.batches) if (keyOf(token) === keyOf(key)) this.batches.delete(id)
    this.revoked.add(keyOf(key))
    for (const [id, token] of this.live) if (keyOf(token) === keyOf(key)) this.live.delete(id)
  }

  async requestBatch(scope: BatchScope, proposal: Proposal): Promise<BatchToken> {
    const { rows, allFilesHash } = this.policy.validateBatch(scope, proposal)
    const token = Object.freeze({ approvalId: randomUUID(), runId: scope.runId, generation: scope.generation,
      binding: batchBinding(scope, allFilesHash), expiresAt: this.now() + this.ttlMs,
      deadline: performance.now() + this.ttlMs })
    requireSafe(!this.revoked.has(keyOf(scope)) && await this.native.review?.({
      purpose: 'publish', displayPath: scope.workspace.displayPath, files: rows, expiresAt: token.expiresAt,
    }) === true, ErrorCode.UNAUTHORIZED)
    this.recheckBatch(token, scope, proposal)
    this.batches.set(token.approvalId, token)
    return token
  }

  private recheckBatch(token: BatchToken, scope: BatchScope, proposal: Proposal) {
    const result = this.policy.validateBatch(scope, proposal)
    requireSafe(!this.revoked.has(keyOf(scope)) && token.binding === batchBinding(scope, result.allFilesHash),
      ErrorCode.UNAUTHORIZED)
    requireSafe(token.expiresAt > this.now() && token.deadline > performance.now(), ErrorCode.APPROVAL_EXPIRED)
    return result
  }

  consumeBatch(token: BatchToken, scope: BatchScope, proposal: Proposal) {
    const issued = this.batches.get(token.approvalId)
    this.batches.delete(token.approvalId)
    requireSafe(issued === token, ErrorCode.APPROVAL_EXPIRED)
    return this.recheckBatch(token, scope, proposal)
  }

  async request(scope: WriteScope, proposal: CreateProposal): Promise<ApprovalToken> {
    this.policy.validate(scope, proposal)
    requireSafe(!this.revoked.has(keyOf(scope)), ErrorCode.UNAUTHORIZED)
    const token = Object.freeze({ ...binding(scope, proposal), approvalId: randomUUID(),
      expiresAt: this.now() + this.ttlMs })
    requireSafe(await this.native.confirm(token, scope.workspace.displayPath, proposal.content) === true,
      ErrorCode.UNAUTHORIZED)
    this.revalidate(token, scope, proposal)
    this.live.set(token.approvalId, token)
    return token
  }

  private matches(token: ApprovalToken, scope: WriteScope, proposal: CreateProposal) {
    const expected = binding(scope, proposal)
    return !this.revoked.has(keyOf(token)) && token.expiresAt > this.now() &&
      (Object.keys(expected) as (keyof typeof expected)[]).every(key => token[key] === expected[key])
  }

  revalidate(token: ApprovalToken, scope: WriteScope, proposal: CreateProposal) {
    const root = this.policy.validate(scope, proposal)
    requireSafe(this.matches(token, scope, proposal), ErrorCode.UNAUTHORIZED)
    return root
  }

  consume(token: ApprovalToken, scope: WriteScope, proposal: CreateProposal) {
    const issued = this.live.get(token.approvalId)
    // Burn even a failed attempt. Tokens stay in process and never cross IPC.
    this.live.delete(token.approvalId)
    requireSafe(issued && issued === token && this.matches(issued, scope, proposal), ErrorCode.UNAUTHORIZED)
    return this.revalidate(issued, scope, proposal)
  }
}

export type BatchScope = WriteScope & {
  owner: string; windowEpoch: string; chatId: string; inputId: string; contactId: string
  endpointId: string; configRev: number; patchId: string; fence: number; files: PathRequest[]
}
export type CandidateRow = PathRequest & {
  mode: number; before: string | null; after: string; expectedBeforeSha256: string | null; afterSha256: string
}
export type BatchReview = { purpose: 'publish'; displayPath: string; files: CandidateRow[]; expiresAt: number }
export type BatchToken = Readonly<RunKey & { approvalId: string; binding: string; expiresAt: number; deadline: number }>

export const pathKey = (path: string) => path.normalize('NFKC').toUpperCase().toLowerCase()
export function normalizeScope(input: unknown): PathRequest[] {
  requireSafe(Array.isArray(input) && input.length >= 1 && input.length <= 8, ErrorCode.PATCH_INVALID)
  const keys = new Set<string>()
  const files = input.map(item => {
    requireSafe(item && Object.keys(item).sort().join() === 'op,path' &&
      (item.op === 'create' || item.op === 'modify'), ErrorCode.PATCH_INVALID)
    validateCreatePath(item.path)
    const key = pathKey(item.path)
    requireSafe(!keys.has(key), ErrorCode.PATCH_INVALID)
    keys.add(key)
    return { op: item.op, path: item.path }
  })
  return files.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)))
}

export function parseProposal(text: string, files: PathRequest[], response: 'singleText' | 'proposal'): Proposal {
  if (response === 'singleText') {
    requireSafe(files.length === 1 && files[0]?.op === 'create', ErrorCode.PATCH_INVALID)
    return { files: [{ ...files[0], text }] }
  }
  requireSafe(Buffer.byteLength(text) <= 1024 * 1024, ErrorCode.PATCH_INVALID)
  try {
    const value = parseFrame(Buffer.from(text))
    requireSafe(Object.keys(value).join() === 'files' && Array.isArray(value.files) &&
      value.files.length === files.length && value.files.every(item => item &&
      Object.keys(item).sort().join() === 'op,path,text' && typeof item.text === 'string' &&
      files.some(f => f.op === item.op && f.path === item.path)) &&
      new Set(value.files.map(item => item.path)).size === files.length)
    return { files: value.files }
  } catch { requireSafe(false, ErrorCode.PATCH_INVALID) }
}

export const modified = (files: PathRequest[]) => files.filter(f => f.op === 'modify').map(f => f.path)
export function scopeHash(files: PathRequest[], evidence: CodeVersion) {
  return sha256(JSON.stringify(normalizeScope(files).map(({ op, path }) =>
    [op, path, evidence.files.find(f => f.path === path)?.sha256 ?? null])))
}
export function hashRows(rows: CandidateRow[]) {
  return sha256(JSON.stringify(['patch-v1', ...rows.map(f =>
    [f.op, f.path, f.expectedBeforeSha256, f.afterSha256, f.mode])]))
}
function batchBinding(s: BatchScope, allFilesHash: string) {
  return sha256(JSON.stringify(['publish', s.owner, s.windowEpoch, s.chatId, s.inputId, s.contactId,
    s.endpointId, s.configRev, s.providerCode, s.runId, s.generation, s.workspace.id, s.workspace.physicalKey,
    s.workspace.bindingRev, s.workspace.grantRef, s.fence, s.baseline.id, s.baseline.fingerprint, s.patchId, allFilesHash]))
}
