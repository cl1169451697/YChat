import { spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { windowsAccess } from '@main/platform/windows'
import { canonicalWindowsPath } from '@main/platform/windows-path'
import { system32 } from '@main/platform/paths'

vi.mock('node:child_process', async importOriginal => {
  const original = await importOriginal<typeof import('node:child_process')>()
  return { ...original, spawnSync:vi.fn(original.spawnSync) }
})
const run = vi.mocked(spawnSync)
const ok = (stdout: string) => ({ status:0, stdout, stderr:'' }) as never
const target = "D:\\资料 目录\\用户's [1] & $test"
const sid = 'S-1-5-21-1-2-3-1001'
const admin = 'S-1-5-32-544'
const token = sid+'|'+admin
const stamp = (path = target) => ({ id:'7:9:1', change:1n, canonical:path })
afterEach(() => { run.mockClear() })

it('passes Unicode paths as data, caches the SID and checks the inherited root only once', () => {
  run.mockReturnValueOnce(ok(token+'\r\n')).mockReturnValueOnce(ok('ok')).mockReturnValueOnce(ok('ok'))
  const access = windowsAccess(undefined,stamp)
  expect(access.initializeRoot(target)).toBe(true)
  for (let i=0;i<100;i++) expect(access.privateAcl(target.toLowerCase().replaceAll('\\','/'))).toBe(true)
  expect(access.privateAcl(target+'\\文件')).toBe(true)
  expect(run).toHaveBeenCalledTimes(3)
  const [exe,args,options] = run.mock.calls[1]!
  expect(exe).toBe(system32()+'\\WindowsPowerShell\\v1.0\\powershell.exe')
  expect(options).toMatchObject({ shell:false, windowsHide:true, timeout:5000,
    stdio:['ignore','pipe','pipe'], env:{ YCHAT_TARGET:target,YCHAT_SID:sid,YCHAT_OWNER_SID:admin } })
  const script = (args as string[]).at(-1)!
  expect(script).toContain('GetAccessRules($true,$true,$sid)')
  expect(script).toContain('GetOwner($sid).Value -notin $owners')
  expect(script).toContain('$owners=@($userSid,$ownerSid)')
  expect(script).toContain("$allowed=$owners+@('S-1-5-18','S-1-5-32-544')")
  expect(script).toContain('if ($who -notin $allowed)')
  expect(script).toContain('[IO.FileAttributes]::ReparsePoint')
  expect(run.mock.calls[0]![1]!.toString()).toContain("$id.User.Value+'|'+$id.Owner.Value")
  expect(script).toContain('D:P(A;OICI;FA;;;')
  expect(script).toContain('S-1-5-18')
  expect(script).not.toMatch(/Get-Acl|Administrators|NTAccount/)
  expect(script).not.toContain(target)
  expect(run.mock.calls[2]![1]!.toString()).not.toContain('SetAccessControl')
})

it('revalidates file changes, replacements and denied paths without caching failed ACL results', () => {
  const inspect = vi.fn(stamp)
  const query = vi.fn().mockReturnValueOnce(token).mockReturnValueOnce('ok').mockReturnValueOnce('denied')
    .mockReturnValue('ok')
  const access = windowsAccess(query, inspect)
  expect(access.privateAcl(target)).toBe(true)
  inspect.mockReturnValue({canonical:target,id:'7:9:1',change:2n})
  expect(access.privateAcl(target)).toBe(false)
  expect(access.privateAcl(target)).toBe(true)
  inspect.mockReturnValue({canonical:target,id:'7:10:2',change:2n})
  expect(access.privateAcl(target)).toBe(true)
  expect(query).toHaveBeenCalledTimes(5)
  inspect.mockReturnValueOnce({canonical:target,id:'7:11:3',change:3n})
  expect(access.privateAcl(target)).toBe(false)
  expect(() => access.privateAcl('D:/outside/../file')).toThrow('Unsafe drive path')
  expect(() => windowsAccess(() => 'not a SID',stamp).privateAcl(target)).toThrow('Invalid Windows token SID')
})

it('reports timeout and localized stderr without echoing a path or SID', () => {
  run.mockReturnValueOnce(ok(token)).mockReturnValueOnce({status:null, error:{code:'ETIMEDOUT'},
    stderr:'拒绝访问 '+target+' '+sid} as never).mockReturnValueOnce({status:1,stderr:'Unexpected owner SID'} as never)
  const access = windowsAccess(undefined,stamp)
  expect(() => access.privateAcl(target)).toThrow(/inspect ACL, ETIMEDOUT, status=null.*拒绝访问 <target> <sid>/)
  expect(() => access.privateAcl(target)).toThrow(/inspect ACL, exit, status=1.*Unexpected owner SID/)
})

it('checks the volume per drive, never caching a failed probe', () => {
  const query = vi.fn().mockReturnValueOnce('').mockReturnValue('ok')
  const access = windowsAccess(query,stamp)
  expect(access.localVolume('c:/one')).toBe(false)
  expect(access.localVolume('C:/one')).toBe(true)
  expect(access.localVolume('c:/two')).toBe(true)
  expect(access.localVolume(target)).toBe(true)
  expect(query.mock.calls.map(call => call[1])).toEqual(['C:\\','C:\\','D:\\'])
})

// No mocks of the Windows API on a Windows host. On macOS exercise the same
// real-file setup and cleanup, plus the path guard against a non-drive path.
it('covers the native private root and a new child using a Unicode path', () => {
  const raw = mkdtempSync(join(tmpdir(),'应用 数据-'))
  const dir = realpathSync.native(raw)
  try {
    const access = windowsAccess()
    if (process.platform !== 'win32') {
      expect(() => access.initializeRoot(dir)).toThrow('Unsafe drive path')
      return
    }
    expect(access.initializeRoot(raw)).toBe(true)
    expect(access.privateAcl(dir)).toBe(true)
    const file = join(dir,'凭据.bin')
    writeFileSync(file,'test')
    expect(access.privateAcl(file)).toBe(true)
    expect(windowsAccess().privateAcl(dir)).toBe(true)
  } finally { rmSync(dir,{recursive:true,force:true}) }
})

const short = 'D:\\Profiles\\RUNNER~1\\Temp\\CHATDA~1'
const full = 'D:\\Profiles\\Runner Account\\Temp\\Chat Data'
const entry = (path: string) => ({
  dev: 1n, ino: BigInt(path.split('\\').length), isSymbolicLink: () => false, isDirectory: () => true,
})

it('expands short ancestors and a short leaf only for matching identities and reuses the ACL cache', () => {
  const resolve = (path: string) => path.replace('RUNNER~1','Runner Account').replace('CHATDA~1','Chat Data')
  const inspect = (path: string) => stamp(canonicalWindowsPath(path,resolve,entry))
  expect(inspect(short).canonical).toBe(full)
  expect(inspect(short+'\\db.sqlite').canonical).toBe(full+'\\db.sqlite')
  const query = vi.fn().mockReturnValueOnce(sid+'|'+sid).mockReturnValue('ok')
  const access = windowsAccess(query, inspect)
  expect(access.privateAcl(short)).toBe(true)
  expect(access.privateAcl(full)).toBe(true)
  expect(query).toHaveBeenCalledTimes(2)
  expect(query.mock.calls[1]![2]).toEqual({user:sid,owner:sid})
})

it('refuses an alias with a junction ancestor, changed file ID, different volume or extra path component', () => {
  for (const override of [{ isSymbolicLink: () => true }, { ino: 42n }, { dev: 2n }]) {
    const inspect = (path: string) => path.endsWith('RUNNER~1') ? { ...entry(path), ...override } : entry(path)
    expect(() => canonicalWindowsPath(short, () => full, inspect)).toThrow('Unexpected Windows path identity')
  }
  expect(() => canonicalWindowsPath(short, () => full+'\\more', entry)).toThrow()
  expect(() => canonicalWindowsPath(short, () => full.replace('D:', 'E:'), entry)).toThrow()
})

it.each(['S-1-1-0','S-1-5-32-545','S-1-5-11','S-1-5-7','S-1-3-0','',sid+'|'+admin])(
  'refuses an invalid or broad token owner %s before ACL mutation', owner => {
    const query = vi.fn(() => sid+'|'+owner)
    expect(() => windowsAccess(query,stamp).initializeRoot(target)).toThrow('Invalid Windows token SID')
    expect(query).toHaveBeenCalledOnce()
  })
