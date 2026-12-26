import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, realpathSync, unlinkSync, writeFileSync, type BigIntStats } from 'node:fs'
import { join } from 'node:path'
import type { SafeStorage } from 'electron'
import { ErrorCode, isId, type ApiConfig } from '@shared/contracts'
import { syncDir } from '../storage/documents'
import { check, fail } from '../storage/errors'
import type { YxinStore } from '../storage/store'

type Encryption = Pick<SafeStorage, 'isAsyncEncryptionAvailable' | 'encryptStringAsync' | 'decryptStringAsync'>
type Binding = Pick<ApiConfig, 'apiBase' | 'apiProtocol'> & { id: string; credentialRef: string }
type PrivateAcl = (path: string) => boolean

function unavailable(): never { fail(ErrorCode.KEYCHAIN_UNAVAILABLE, '系统密钥保护不可用。') }
function same(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino && a.ctimeNs === b.ctimeNs
}
function payload({ id, credentialRef, apiBase, apiProtocol }: Binding, key: string) {
  return JSON.stringify({ id, credentialRef, apiBase, apiProtocol, key })
}

// Construct after app.ready with Electron safeStorage. The test seam accepts
// only the async interface. Windows requires an owner + private DACL verifier.
export function systemCredentials(s: YxinStore, safeStorage: SafeStorage, privateAcl?: PrivateAcl) {
  return new CredentialVault(s, ['darwin', 'win32'].includes(process.platform) ? safeStorage : undefined, privateAcl)
}

export class CredentialVault {
  private readonly pending = new Set<string>()

  constructor(private readonly s: YxinStore, private readonly encryption: Encryption | undefined,
    private readonly privateAcl?: PrivateAcl) {}

  private inspect(path: string, directory: boolean) {
    const stat = lstatSync(path, { bigint: true })
    check(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1n && stat.size <= 65536n)
    check(realpathSync(path) === path && stat.dev === lstatSync(this.s.root, { bigint: true }).dev)
    if (process.platform === 'win32') check(this.privateAcl?.(path) === true)
    else check(Number(stat.uid) === process.getuid?.() && (stat.mode & 0o777n) === (directory ? 0o700n : 0o600n))
    return stat
  }

  private dir(create = false) {
    const root = this.s.root
    this.inspect(root, true)
    const path = join(root, 'credentials')
    if (create && !lstatSync(path, { throwIfNoEntry: false })) {
      mkdirSync(path, { mode: 0o700 })
      syncDir(root)
    }
    this.inspect(path, true)
    return path
  }

  private bytes(ref: string) {
    check(isId(ref))
    const path = join(this.dir(), ref + '.bin')
    const before = this.inspect(path, false)
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      check(same(before, fstatSync(fd, { bigint: true })))
      const data = readFileSync(fd)
      check(data.length && BigInt(data.length) === before.size && same(before, this.inspect(path, false)))
      return { data, path, before }
    } finally { closeSync(fd) }
  }

  private async backend() {
    check(this.encryption && await this.encryption.isAsyncEncryptionAvailable())
    return this.encryption
  }

  private async decrypt(bytes: Buffer, ref: string) {
    const crypto = await this.backend()
    const { result } = await crypto.decryptStringAsync(bytes)
    const value: Binding & { key: string } = JSON.parse(result)
    check(isId(value.id) && value.credentialRef === ref && typeof value.apiBase === 'string' &&
      ['openai-compatible', 'anthropic', 'gemini'].includes(value.apiProtocol) &&
      typeof value.key === 'string' && /^[!-~]{12,4096}$/.test(value.key) && result === payload(value, value.key))
    return value
  }

  async read(binding: Binding): Promise<string> {
    try {
      const { data } = this.bytes(binding.credentialRef)
      const value = await this.decrypt(data, binding.credentialRef)
      check(value.id === binding.id && value.apiBase === binding.apiBase && value.apiProtocol === binding.apiProtocol)
      return value.key
    } catch { unavailable() }
  }

  // No transaction or store queue is held while the OS may ask for access.
  private async encrypt(binding: Binding, key: string) {
    try {
      const crypto = await this.backend()
      const data = await crypto.encryptStringAsync(payload(binding, key))
      check(Buffer.isBuffer(data) && data.length && data.length <= 65536 && !data.includes(key))
      return data
    } catch { unavailable() }
  }

  async stage(binding: Binding, key: string, guard: () => void) {
    const data = await this.encrypt(binding, key)
    guard()
    const ref = binding.credentialRef
    let created = false
    try {
      check(isId(ref) && !this.pending.has(ref))
      const directory = this.dir(true)
      const path = join(directory, ref + '.bin')
      const fd = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600)
      try {
        created = true
        this.pending.add(ref)
        check(same(fstatSync(fd, { bigint: true }), this.inspect(path, false)))
        writeFileSync(fd, data)
        fsyncSync(fd)
      } finally { closeSync(fd) }
      syncDir(directory)
      check(await this.read(binding) === key)
      return {
        verify: () => {
          try { check(this.pending.has(ref) && this.bytes(ref).data.equals(data)) }
          catch { unavailable() }
        },
        finish: (committed: boolean) => {
          if (this.pending.delete(ref) && !committed) this.discard(ref)
        },
      }
    } catch {
      if (created && this.pending.delete(ref)) this.discard(ref)
      unavailable()
    }
  }

  // Run on the store queue after CAS. Never unlink a referenced file.
  discard(ref: string): boolean {
    try {
      check(isId(ref) && !this.s.get('SELECT 1 FROM endpoints WHERE credential_ref=?', ref))
      const directory = this.dir()
      const path = join(directory, ref + '.bin')
      this.inspect(path, false)
      unlinkSync(path)
      syncDir(directory)
      return true
    } catch { return false }
  }

  // Under the exclusive data-root lock, before accepting requests. Unknown
  // files remain isolated. Never try to decrypt a live or placeholder ref.
  reconcile() {
    return this.s.enqueue(async () => {
      let pending = 0
      if (!lstatSync(join(this.s.root, 'credentials'), { throwIfNoEntry: false })) return { pending }
      let names: string[]
      try { names = readdirSync(this.dir()) } catch { return { pending: 1 } }
      for (const name of names) {
        const ref = name.slice(0, -4)
        if (!name.endsWith('.bin') || !isId(ref)) { pending++; continue }
        if (this.pending.has(ref) || this.s.get('SELECT 1 FROM endpoints WHERE credential_ref=?', ref)) continue
        try {
          const { data, path, before } = this.bytes(ref)
          await this.decrypt(data, ref)
          check(same(before, this.inspect(path, false)) && this.discard(ref))
        } catch { pending++ }
      }
      return { pending }
    })
  }
}
