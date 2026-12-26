import { closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync,
  realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ErrorCode } from '@shared/contracts'
import { directorySync, owned } from '../platform/files'
import { physicalKey, requireSafe, sha256, textOnly, WorkspaceError, type FileRecord } from '../workspace'
import type { Metadata } from './exchange'

function inspect(path: string, links = 1n): Metadata | null {
  const entry = lstatSync(path, { bigint:true, throwIfNoEntry:false })
  if (!entry) return null
  requireSafe(entry.isFile() && entry.nlink === links && entry.size <= 262144n &&
    entry.ino && realpathSync.native(path) === path)
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd,{ bigint:true })
    requireSafe(stat.isFile() && stat.nlink === links && physicalKey(stat) === physicalKey(entry) &&
      stat.ctimeNs === entry.ctimeNs && stat.size === entry.size && !(stat.mode & 0o7111n))
    const bytes = readFileSync(fd)
    requireSafe(BigInt(bytes.length) === stat.size && fstatSync(fd,{ bigint:true }).ctimeNs === stat.ctimeNs &&
      physicalKey(lstatSync(path,{ bigint:true })) === physicalKey(stat))
    return { key:physicalKey(stat), size:bytes.length, mode:Number(stat.mode & 0o7777n),
      uid:Number(stat.uid), gid:Number(stat.gid), mtime:String(stat.mtimeNs), ctime:String(stat.ctimeNs), sha256:sha256(bytes) }
  } finally { closeSync(fd) }
}

function matches(actual: Metadata | null, expected: Metadata | null, namespaceChanged = false) {
  if (!actual || !expected) return actual === expected
  return (Object.keys(actual) as (keyof Metadata)[]).every(field =>
    (namespaceChanged && field === 'ctime') || actual[field] === expected[field])
}

// Distinguish a verified no-op from a generic lease failure during installation.
export class ReplacementLocked extends WorkspaceError {
  constructor() { super(ErrorCode.LOCK_CONFLICT) }
}

// NTFS: retain the displaced inode by hard link in the private journal before
// one atomic replace. Never rename the old target away to create a write gap.
// Node has no rename-exchange or compare-and-swap syscall. This depends on the
// exclusive workspace lease; recheck both entries and withhold settlement on
// any discrepancy. An interrupted step deliberately leaves recovery evidence.
export function nodeExchange(target: string, archive: string, parentKey: string, expected: FileRecord | null,
                             verify: () => void, operation?: { text:string | null; mode:number },
                             fault?: (stage:'staged'|'preserved'|'replacing'|'installed') => void) {
  const parent = dirname(target), stage = join(archive,'candidate'), saved = join(archive,'entry')
  const vaultKey = physicalKey(lstatSync(archive,{ bigint:true }))
  const checkDirs = () => {
    verify()
    for (const [path,key] of [[parent,parentKey],[archive,vaultKey]] as const) {
      const st = lstatSync(path,{ bigint:true })
      requireSafe(st.isDirectory() && physicalKey(st) === key && st.dev.toString() === parentKey.split(':')[0] &&
        realpathSync.native(path) === path)
    }
  }
  checkDirs()
  const old = inspect(target)
  requireSafe(matches(old,expected) && (!old || old.key.split(':')[0] === parentKey.split(':')[0] &&
    owned(target,lstatSync(target),0o7111)),ErrorCode.BASE_CHANGED)
  if (!operation) return null
  const { text,mode } = operation
  requireSafe(!lstatSync(saved,{ throwIfNoEntry:false }) && (text !== null || old))
  let candidate: Metadata | null = null
  if (text !== null) {
    requireSafe(textOnly(text) && (mode & ~0o666) === 0)
    const fd = openSync(stage,'wx+',mode)
    try {
      writeFileSync(fd,text)
      fsyncSync(fd)
    } finally { closeSync(fd) }
    directorySync(archive)
    candidate = inspect(stage)
    requireSafe(candidate && candidate.sha256 === sha256(text) &&
      (process.platform === 'win32' ? !!(candidate.mode & 0o200) : candidate.mode === mode))
  }
  fault?.('staged')
  checkDirs()
  requireSafe(matches(inspect(target),old) && matches(inspect(stage),candidate))
  if (!old) {
    linkSync(stage,target) // exclusive create, never overwrite an unexpected entry
    requireSafe(matches(inspect(target,2n),candidate,true) && matches(inspect(stage,2n),candidate,true))
    unlinkSync(stage)
  } else if (!candidate) {
    renameSync(target,saved) // undo an approved creation, retaining its bytes
  } else {
    linkSync(target,saved)
    directorySync(archive)
    fault?.('preserved')
    checkDirs()
    const linked = inspect(target,2n)
    requireSafe(matches(linked,old,true) && matches(inspect(saved,2n),linked) &&
      matches(inspect(stage),candidate),ErrorCode.PUBLICATION_UNCERTAIN)
    try {
      fault?.('replacing')
      renameSync(stage,target)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code !== 'EPERM' && code !== 'EBUSY') throw error
      // A sharing violation alone does not prove that the replace failed.
      // Pin both hard links (including post-link ctime) and the candidate
      // before removing only our journal entries. Never unlink the target.
      checkDirs()
      requireSafe(matches(inspect(target,2n),linked) && matches(inspect(saved,2n),linked) &&
        matches(inspect(stage),candidate),ErrorCode.PUBLICATION_UNCERTAIN)
      unlinkSync(saved)
      unlinkSync(stage)
      directorySync(archive)
      checkDirs()
      requireSafe(matches(inspect(target),old,true) && !inspect(saved) && !inspect(stage),
        ErrorCode.PUBLICATION_UNCERTAIN)
      throw new ReplacementLocked()
    }
  }
  fault?.('installed')
  directorySync(parent)
  directorySync(archive)
  checkDirs()
  const installed = inspect(target), displaced = inspect(saved)
  requireSafe(matches(installed,candidate,true) && matches(displaced,old,true),ErrorCode.PUBLICATION_UNCERTAIN)
  return { installed, saved:displaced }
}
