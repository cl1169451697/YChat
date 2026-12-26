import { spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { windowsAccess } from '@main/platform/windows'
import { system32 } from '@main/platform/paths'

vi.mock('node:child_process', async importOriginal => {
  const original = await importOriginal<typeof import('node:child_process')>()
  return { ...original, spawnSync:vi.fn(original.spawnSync) }
})
const run = vi.mocked(spawnSync)
const ok = (stdout: string) => ({ status:0, stdout, stderr:'' }) as never
const target = "D:\\资料 目录\\用户's [1] & $test"
const sid = 'S-1-5-21-1-2-3-1001'
const stamp = () => ({ id:'7:9:1', change:1n })
afterEach(() => { run.mockClear() })

it('passes Unicode paths as data, caches the SID and checks the inherited root only once', () => {
  run.mockReturnValueOnce(ok(sid+'\r\n')).mockReturnValueOnce(ok('ok')).mockReturnValueOnce(ok('ok'))
  const access = windowsAccess(undefined,stamp)
  expect(access.initializeRoot(target)).toBe(true)
  for (let i=0;i<100;i++) expect(access.privateAcl(target.toLowerCase().replaceAll('\\','/'))).toBe(true)
  expect(access.privateAcl(target+'\\文件')).toBe(true)
  expect(run).toHaveBeenCalledTimes(3)
  const [exe,args,options] = run.mock.calls[1]!
  expect(exe).toBe(system32()+'\\WindowsPowerShell\\v1.0\\powershell.exe')
  expect(options).toMatchObject({ shell:false, windowsHide:true, timeout:5000,
    stdio:['ignore','pipe','pipe'], env:{ YCHAT_TARGET:target,YCHAT_SID:sid } })
  const script = (args as string[]).at(-1)!
  expect(script).toContain('GetAccessRules($true,$true,$sid)')
  expect(script).toContain('GetOwner($sid)')
  expect(script).toContain('D:P(A;OICI;FA;;;')
  expect(script).toContain('S-1-5-18')
  expect(script).not.toMatch(/Get-Acl|Administrators|NTAccount/)
  expect(script).not.toContain(target)
  expect(run.mock.calls[2]![1]!.toString()).not.toContain('SetAccessControl')
})

it('revalidates file changes, replacements and denied paths without caching failed ACL results', () => {
  const inspect = vi.fn(stamp)
  const query = vi.fn().mockReturnValueOnce(sid).mockReturnValueOnce('ok').mockReturnValueOnce('denied')
    .mockReturnValue('ok')
  const access = windowsAccess(query, inspect)
  expect(access.privateAcl(target)).toBe(true)
  inspect.mockReturnValue({id:'7:9:1',change:2n})
  expect(access.privateAcl(target)).toBe(false)
  expect(access.privateAcl(target)).toBe(true)
  inspect.mockReturnValue({id:'7:10:2',change:2n})
  expect(access.privateAcl(target)).toBe(true)
  expect(query).toHaveBeenCalledTimes(5)
  inspect.mockReturnValueOnce({id:'7:11:3',change:3n})
  expect(access.privateAcl(target)).toBe(false)
  expect(() => access.privateAcl('D:/outside/../file')).toThrow('Unsafe drive path')
  expect(() => windowsAccess(() => 'not a SID',stamp).privateAcl(target)).toThrow('Invalid Windows user SID')
})

it('reports timeout and localized stderr without echoing a path or SID', () => {
  run.mockReturnValueOnce(ok(sid)).mockReturnValueOnce({status:null, error:{code:'ETIMEDOUT'},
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
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(),'应用 数据-')))
  try {
    const access = windowsAccess()
    if (process.platform !== 'win32') {
      expect(() => access.initializeRoot(dir)).toThrow('Unsafe drive path')
      return
    }
    expect(access.initializeRoot(dir)).toBe(true)
    const file = join(dir,'凭据.bin')
    writeFileSync(file,'test')
    expect(access.privateAcl(file)).toBe(true)
    expect(windowsAccess().privateAcl(dir)).toBe(true)
  } finally { rmSync(dir,{recursive:true,force:true}) }
})
