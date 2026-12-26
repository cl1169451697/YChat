// External-only, disposable profile and app data. No switches or hooks in YChat.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'

const temp = realpathSync.native(mkdtempSync(join(tmpdir(),'YChat smoke ')))
const mac = process.platform === 'darwin'

function seedLegacy(root) {
  const db = new DatabaseSync(join(root,'yxin.sqlite'),{allowExtension:false})
  const sql = name => readFileSync('src/main/storage/schema/'+name+'.sql','utf8')
  try {
    db.exec(sql('001_initial'))
    db.exec('PRAGMA foreign_keys=OFF')
    db.exec(sql('002_preset_avatars'))
    db.exec('PRAGMA foreign_keys=ON')
    db.exec(sql('003_phase2'))
    db.exec("INSERT INTO assets VALUES('offline',hex(zeroblob(32)),'text/plain',1,x'61')")
    db.exec(`INSERT INTO workspaces(id,canonical_path,display_path,physical_key,grant_ref)
      VALUES('00000000-0000-4000-8000-000000000080','offline','fixture','offline','offline');
      INSERT INTO conversations(id,kind,title,workspace_id)
      VALUES('00000000-0000-4000-8000-000000000081','project','fixture','00000000-0000-4000-8000-000000000080')`)
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,3)
  } finally { db.close() }
}

async function launch(binary, name, legacy=false) {
  const root = join(temp,name)
  mkdirSync(root,{mode:0o700})
  if (legacy) seedLegacy(root)
  const env = { YXIN_DATA_DIR: root, HOME:temp, PATH:mac?'/usr/bin:/bin':process.env.SystemRoot+'\\System32' }
  for (const key of ['SystemRoot','TEMP','TMP','USERPROFILE','APPDATA','LOCALAPPDATA','ProgramFiles','WINDIR'])
    if (process.env[key]) env[key]=process.env[key]
  const child = spawn(binary,['--user-data-dir='+join(temp,name+' profile'),'--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1','--disable-background-networking',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'], {env,cwd:temp,stdio:['ignore','ignore','pipe']})
  const exit = once(child,'close')
  let port, failed=false, ws
  child.stderr.on('data',chunk => {
    const text=chunk.toString()
    const diagnostic = /Windows inspection failed [^\r\n]*/.exec(text)
    if (diagnostic) console.error(diagnostic[0])
    port ??= /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(text)?.[1]
    if (/Could not load|无法打开|Uncaught|UnhandledPromiseRejection|Unable to load preload/.test(text)) failed=true
  })
  try {
    let page
    for (let i=0; i<(mac ? 300 : 600) && !page && child.exitCode===null; i++) {
      await delay(150)
      if (!port) {
        try {
          port = /^(\d+)/.exec(readFileSync(join(temp,name+' profile','DevToolsActivePort'),'utf8'))?.[1]
        } catch { /* the portable bootstrap may not forward stderr */ }
        if (!port) continue
      }
      // Portable unpacking and Chromium startup may overlap port discovery.
      const response=await fetch('http://127.0.0.1:'+port+'/json/list',
        { signal:AbortSignal.timeout(2000) }).catch(() => null)
      if (!response?.ok) continue
      const targets=await response.json()
      page=targets.find(t => t.type==='page' && t.url==='yxin-app://ui/index.html')
    }
    assert(page && !failed,'Packaged UI did not start')
    ws=new WebSocket(page.webSocketDebuggerUrl)
    await once(ws,'open',{signal:AbortSignal.timeout(5000)})
    let id=0
    const evaluate = async expression => {
      const signal=AbortSignal.timeout(10000)
      ws.send(JSON.stringify({id:++id,method:'Runtime.evaluate',params:{
        expression,awaitPromise:true,returnByValue:true,
      }}))
      for (;;) {
        const [reply]=await once(ws,'message',{signal})
        const message=JSON.parse(reply.data)
        if (message.id===id) return message.result?.result?.value
      }
    }
    // Target discovery can precede the navigation commit, and the load
    // event can precede React's first commit. Wait on both, without IPC.
    let ready=false
    for (let attempt=0; attempt<100 && !ready; attempt++) {
      ready=await evaluate(`location.href==='yxin-app://ui/index.html' &&
        document.readyState==='complete' && !!window.yxin?.app && document.querySelector('#root')?.childElementCount>0`)
      if (!ready) await delay(100)
    }
    assert(ready,'UI or preload did not become ready')
    const value=await evaluate(`(async () => ({info:await window.yxin.app.info(),
      isolated: typeof require==='undefined' && typeof process==='undefined'}))()`)
    assert(value?.isolated && value.info.ok && value.info.data.packaged &&
      value.info.data.platform===process.platform,'Packaged preload or window verification failed')
    const state=await evaluate('(async () => (await window.yxin.onboarding.read()).data.required)()')
    assert.equal(state,!legacy)
    const db=new DatabaseSync(join(root,'yxin.sqlite'),{readOnly:true,allowExtension:false})
    try {
      assert.equal(db.prepare('PRAGMA user_version').get().user_version,4)
      assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode,'wal')
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
      assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0)
      if (legacy) {
        assert.equal(db.prepare("SELECT count(*) n FROM assets WHERE id='offline'").get().n,1)
        const saved = readdirSync(root).filter(path => path.startsWith('pre-phase3-'))
        assert.equal(saved.length,1)
        const backup = new DatabaseSync(join(root,saved[0],'yxin.sqlite'),{readOnly:true})
        try { assert.equal(backup.prepare('PRAGMA user_version').get().user_version,3) }
        finally { backup.close() }
      }
    } finally { db.close() }
    assert(!failed)
    console.log(name,'production URL, sandbox, preload, packaged platform and SQLite v4 WAL OK')
    ws.send(JSON.stringify({id:++id,method:'Page.close'}))
    const outcome=await Promise.race([exit,delay(mac ? 10000 : 30000, null, {ref:false})])
    assert.deepEqual(outcome,[0,null], 'Packaged process must exit cleanly')
    if (mac) {
      for (let i=0; i<50; i++) {
        const list=execFileSync('/bin/ps',['-axo','command='],{encoding:'utf8',maxBuffer:32*1024*1024})
        if (!list.includes(temp)) break
        assert(i < 49, 'Packaged process remains')
        await delay(100)
      }
    }
    console.log(name,'onboarding',state,'exit 0',mac ? 'no remaining processes' : '')
  } finally {
    ws?.close()
    if (child.exitCode===null && !child.signalCode) child.kill()
    await exit
  }
}
try {
  if (mac) {
    const mount=join(temp,'image'), app=join(temp,'Test App.app')
    execFileSync('hdiutil',['attach','-readonly','-nobrowse','-mountpoint',mount,'dist/YChat-arm64.dmg'])
    try { execFileSync('ditto',[join(mount,'YChat.app'),app]) }
    finally { execFileSync('hdiutil',['detach',mount]) }
    execFileSync('codesign',['--verify','--deep','--strict',app])
    await launch(join(app,'Contents/MacOS/YChat'),'DMG copy')
    await launch(join(app,'Contents/MacOS/YChat'),'DMG v3 upgrade',true)
  } else {
    assert.equal(process.platform,'win32')
    await launch(resolve('dist/win-unpacked/YChat.exe'),'Windows unpacked')
    await launch(resolve('dist/YChat-Portable-x64.exe'),'Portable',true)
    // Only install on an ephemeral hosted runner.
    if (process.env.GITHUB_ACTIONS==='true') {
      const dir=join(temp,'Installed')
      // NSIS parses /D= through the end of the raw command line, unquoted.
      // Keep argv[0] quoted independently when the checkout contains spaces.
      const installer=resolve('dist/YChat-Install-x64.exe')
      execFileSync(installer,['/S','/D='+dir],{
        timeout:120000, windowsVerbatimArguments:true, argv0:'"'+installer+'"',
      })
      await launch(join(dir,'YChat.exe'),'NSIS')
    }
  }
} finally { rmSync(temp,{recursive:true,force:true,maxRetries:5}) }
