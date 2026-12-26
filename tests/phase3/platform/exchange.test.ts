import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync,
  renameSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { nodeExchange } from '@main/security/node-exchange'
import { physicalKey, sha256, type FileRecord } from '@main/workspace'

function fixture() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(),'ychat-exchange-')))
  const path = join(dir,'x.md')
  const archive = join(dir,'journal')
  mkdirSync(archive,{mode:0o700})
  const key = physicalKey(lstatSync(dir,{bigint:true}))
  const update = { text:'next',mode:0o600 }
  const dispose = () => rmSync(dir,{recursive:true,force:true})
  const record = (): FileRecord => {
    const st = lstatSync(path,{bigint:true})
    return { path:'x.md', key:physicalKey(st), size:Number(st.size), mode:Number(st.mode & 0o7777n),
      ctime:String(st.ctimeNs),mtime:String(st.mtimeNs),uid:Number(st.uid),gid:Number(st.gid),
      sha256:sha256(readFileSync(path)),executable:false,gitBlob:null }
  }
  return {dir,path,archive,key,update,dispose,record}
}
it('replaces once, preserves the original descriptor and restores a preimage', () => {
  const {dir,path,archive,key,update,dispose,record} = fixture()
  writeFileSync(path,'old')
  const fd = openSync(path,'r+')
  try {
    const before = record()
    const result = nodeExchange(path,archive,key,before,()=>{},update)!
    expect(result.saved?.key).toBe(before.key)
    expect(readFileSync(path,'utf8')).toBe('next')
    const undo = join(dir,'undo')
    mkdirSync(undo,{mode:0o700})
    nodeExchange(path,undo,key,record(),()=>{},{...update,text:'old'})
    expect(readFileSync(path,'utf8')).toBe('old')
    writeSync(fd,'late')
    expect(readFileSync(join(archive,'entry'),'utf8')).toBe('late')
    expect(readFileSync(join(undo,'entry'),'utf8')).toBe('next')
  } finally { closeSync(fd);dispose() }
})
it('exclusive creation and rollback retain the displaced file', () => {
  const {dir,path,archive,key,update,dispose,record} = fixture()
  try {
    nodeExchange(path,archive,key,null,()=>{},update)
    const undo = join(dir,'undo')
    mkdirSync(undo,{mode:0o700})
    nodeExchange(path,undo,key,record(),()=>{},{...update,text:null})
    expect(existsSync(path)).toBe(false)
    expect(readFileSync(join(undo,'entry'),'utf8')).toBe('next')
  } finally { dispose() }
})
it.each(['staged','preserved','installed'])('retains evidence on interruption at %s', point => {
  const {path,archive,key,update,dispose,record} = fixture()
  try {
    writeFileSync(path,'old')
    expect(() => nodeExchange(path,archive,key,record(),()=>{},update,stage => { if (stage===point) throw Error() })).toThrow()
    expect(readFileSync(path,'utf8')).toBe(point==='installed'?'next':'old')
    if (point!=='staged') expect(readFileSync(join(archive,'entry'),'utf8')).toBe('old')
  } finally { dispose() }
})
it('blocks a replacement after preserving and refuses a different volume identity', () => {
  const {path,archive,key,update,dispose,record} = fixture()
  try {
    writeFileSync(path,'old')
    expect(() => nodeExchange(path,archive,'-1:0',record(),()=>{},update)).toThrow()
    expect(() => nodeExchange(path,archive,key,record(),()=>{},update,stage => {
      if (stage==='preserved') { renameSync(path,path+'.moved');writeFileSync(path,'external') }
    })).toThrow()
    expect(readFileSync(path,'utf8')).toBe('external')
    expect(readFileSync(join(archive,'entry'),'utf8')).toBe('old')
  } finally { dispose() }
})
