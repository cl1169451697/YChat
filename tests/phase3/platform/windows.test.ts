import { lockDataRoot } from '@main/platform/root-lock'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { drivePath, decodeCli, encodeCli, pathKey, nestedPaths, system32 } from '@main/platform/paths'
import { windowsCandidates, nativeCandidates } from '@main/platform/cli'
import { stopTree } from '@main/platform/windows'
import { createDetectCli, selectDataRoot } from '@main/platform'
import { physicalKey, relativeParts } from '@main/workspace'
import { EndpointStore } from '@main/storage/endpoints'
import { YxinStore } from '@main/storage/store'
import { ENGINE_COMMAND, type ModelEndpoint } from '@shared/contracts'
import { BackgroundTracker } from '@main/runner/background'
import * as windows from '@main/platform/windows'

const root = () => realpathSync.native(mkdtempSync(join(tmpdir(),'ychat-test-')))
const env = { SystemRoot:'D:\\Win', Path:'C:\\Tools;.;relative;C:\\a\\..\\b;"C:\\Program Files\\Example"',
  PATH:'C:\\TOOLS;E:\\bin', AppData:'C:\\Data', LOCALAPPDATA:'C:\\Local' }
afterEach(() => { vi.restoreAllMocks() })

it('round trips the legacy leading slash encoding', () => {
  expect(encodeCli('d:\\Program Files\\codex.exe')).toBe('/D:/Program Files/codex.exe')
  expect(decodeCli('/D:/Program Files/codex.exe')).toBe('D:\\Program Files\\codex.exe')
  expect(() => decodeCli('/C:/../codex.exe')).toThrow()
  expect(() => decodeCli('/mock/bin/codex')).toThrow()
})
it('persists a drive path through EndpointStore and the original SQLite CHECK', async () => {
  const dir = root()
  const s = new YxinStore(dir)
  try {
    const store = new EndpointStore(s)
    const id = s.one<{id:string}>("SELECT id FROM endpoints WHERE provider='codex'").id
    vi.spyOn(process,'platform','get').mockReturnValue('win32')
    const file = 'C:\\Tools\\codex.exe'
    expect((await store.configure(id,1,file)).cliPath).toBe(file)
    expect(s.one<{cliPath:string}>('SELECT cli_path FROM endpoints WHERE id=?',id).cliPath).toBe('/C:/Tools/codex.exe')
    expect(store.endpoint(id).cliPath).toBe(file)
    await expect(store.configure(id,2,'C:relative.exe')).rejects.toThrow()
  } finally { vi.restoreAllMocks(); await s.close(); rmSync(dir,{ recursive:true,force:true }) }
})
it.each(['C:relative','C:/','//server/share','\\\\?\\C:\\bin','C:/a/../x','C:/a/.','C:/x. ','D:/x:y','C:/nul.txt','C:/a//b'])
('rejects questionable drive path %s', value => expect(() => drivePath(value)).toThrow())
it.each(['.git\\x','lib\\.env','lib/..\\secret.md','C:\\keys','..\\file','a/b:stream','a/COM1.txt','a/.ssh/ok.txt'])
('rejects sensitive components %s', value => expect(() => relativeParts(value)).toThrow())
it('reserves case-insensitive overlap and exact 64-bit identifiers', () => {
  expect(pathKey('c:/Repo',true)).toBe(pathKey('C:\\repo',true))
  expect(nestedPaths('C:/Repo','c:\\repo\\src',true)).toBe(true)
  expect(nestedPaths('C:/Repo','C:/repo2',true)).toBe(false)
  expect(physicalKey({ dev:7n,ino:2n**62n+1n })).not.toBe(physicalKey({dev:7n,ino:2n**62n}))
})
it.each(Object.keys(ENGINE_COMMAND) as (keyof typeof ENGINE_COMMAND)[])('uses filtered PATH and fixed where for %s', engine => {
  const name = ENGINE_COMMAND[engine]
  const where = vi.fn(() => ({ status:0, stdout:'D:\\bad\\'+name+'.exe\r\nE:\\bin\\'+name+'.cmd\r\n' }))
  const candidates = windowsCandidates(engine,env,where as never)
  expect(where).toHaveBeenCalledWith('D:\\Win\\System32\\where.exe',[name],expect.objectContaining({shell:false}))
  expect(candidates[0]).toBe('E:\\bin\\'+name+'.cmd')
  expect(candidates).toContain('C:\\Data\\npm\\'+name+'.exe')
  expect(candidates).toContain('C:\\Local\\Programs\\'+name+'\\'+name+'.cmd')
  expect(candidates.some(p => p.startsWith('D:') || p.includes('relative'))).toBe(false)
  expect(candidates.filter(p => p.toLowerCase().startsWith('c:\\tools\\'))).toHaveLength(2)
  expect(nativeCandidates(candidates[0]!,engine).every(p => p.endsWith(name+'.exe'))).toBe(true)
  expect(nativeCandidates('C:\\bin\\bad.cmd',engine)).toEqual([])
})
it('rejects an untrusted relative SystemRoot', () => expect(() => system32({ SystemRoot:'.' })).toThrow())
it('only targets a current direct child, pins system taskkill and bounds execution', () => {
  const pid = process.pid + 50
  const snapshot = () => [{pid,parent:process.pid,birth:'123'}]
  const run = vi.fn(() => ({ status:0 }))
  for (const id of [pid+1,1,0,-1,NaN,process.pid]) expect(stopTree(id,'123',snapshot,run as never,env)).toBe(false)
  expect(stopTree(pid,'124',snapshot,run as never,env)).toBe(false)
  expect(run).not.toHaveBeenCalled()
  expect(stopTree(pid,'123',snapshot,run as never,env)).toBe(true)
  expect(run).toHaveBeenCalledWith('D:\\Win\\System32\\taskkill.exe',['/PID',String(pid),'/T','/F'],
    expect.objectContaining({ timeout:5000,shell:false,windowsHide:true }))
  run.mockReturnValue({status:1})
  expect(stopTree(pid,'123',snapshot,run as never,env)).toBe(false)
})
it('withholds exit proof for survivors, stale PIDs and inspection failures', () => {
  vi.spyOn(process,'platform','get').mockReturnValue('win32')
  const owner = {pid:process.pid,parent:0,birth:'1'}
  const pid = process.pid+2
  const tracker = new BackgroundTracker({runId:'test',generation:1})
  const rows = vi.spyOn(windows,'processes').mockReturnValue([owner,{pid,parent:process.pid,birth:'2'}])
  expect(tracker.scan(pid,false)).toBe(false)
  rows.mockReturnValue([owner,{pid:pid+1,parent:pid,birth:'3'}])
  expect(tracker.inspect(pid)).toBe('alive')
  rows.mockReturnValue([owner])
  expect(tracker.inspect(pid)).toBe('exited')
  rows.mockReturnValue([owner,{pid,parent:process.pid,birth:'4'}])
  expect(tracker.inspect(pid)).toBe('unknown')
  expect(tracker.birth(pid)).toBeUndefined()
  rows.mockImplementation(() => { throw Error() })
  expect(tracker.inspect(pid)).toBe('unknown')
})
it('discovers only the three migrated CLI IDs and never infers login', async () => {
  const rows = Object.keys(ENGINE_COMMAND).map((provider,i) => ({provider,id:String(i),configRev:7,model:'default'})) as ModelEndpoint[]
  const detect = createDetectCli(() => rows)
  const result = await detect(new AbortController().signal)
  if (!result.ok) throw Error()
  expect(result.data.items.map(item => [item.endpointId,item.auth])).toEqual([['0','unknown'],['1','unknown'],['2','unknown']])
  expect((await detect(AbortSignal.abort())).ok).toBe(false)
})
it('respects explicit roots, selects one old DB and refuses ambiguous roots', () => {
  const dir = root()
  try {
    const old = join(dir,'yxin','yxin-data'), fresh = join(dir,'YChat','yxin-data')
    for (const path of [old,fresh]) mkdirSync(path,{recursive:true,mode:0o700})
    writeFileSync(join(old,'yxin.sqlite'),'')
    expect(selectDataRoot(dir).root).toBe(old)
    writeFileSync(join(fresh,'yxin.sqlite'),'')
    expect(() => selectDataRoot(dir)).toThrow()
    expect(selectDataRoot(dir,old).root).toBe(old)
  } finally { rmSync(dir,{recursive:true,force:true}) }
})
it('excludes a second data-root owner and permits reacquisition after close', () => {
  const dir = root()
  try {
    const release = lockDataRoot(dir)
    try { expect(() => lockDataRoot(dir)).toThrow() } finally { release() }
    lockDataRoot(dir)()
  } finally { rmSync(dir,{recursive:true,force:true}) }
})
