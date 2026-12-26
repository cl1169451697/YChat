import { spawnSync } from 'node:child_process'
import { lstatSync } from 'node:fs'
import { win32 } from 'node:path'
import { ENGINE_COMMAND, type Engine } from '@shared/contracts'
import { drivePath, pathKey, system32, systemRoot } from './paths'
import { publisher } from './windows'
import { canonicalWindowsPath } from './windows-path'

// Discovery paths and launch environments are deliberately separate, as in
// stablyai/orca d8f7192 windows-command-paths and windows-discovery-path.
export function windowsCandidates(engine: Engine, env = process.env, where = spawnSync) {
  const name = ENGINE_COMMAND[engine]
  const dirs = new Map<string,string>()
  const add = (raw: string, ...suffix: string[]) => {
    try {
      const path = win32.join(drivePath(raw.trim().replace(/^"(.*)"$/, '$1').replace(/[\\/]$/, '')), ...suffix)
      dirs.set(path.toLowerCase(), path)
    } catch { /* ignore relative, device and malformed PATH entries */ }
  }
  for (const [k,value] of Object.entries(env)) {
    if (!value) continue
    switch (k.toLowerCase()) {
      case 'path': for (const entry of value.split(';')) add(entry); break
      case 'appdata': add(value,'npm'); break
      case 'userprofile': add(value,'.local','bin'); add(value,'.antigravity','bin'); break
      case 'localappdata':
        add(value,'Programs','Antigravity','bin')
        add(value,'Programs','Antigravity','resources','app','bin')
        add(value,'Programs',name)
        add(value,'Microsoft','WinGet','Links')
        add(value,'npm')
    }
  }
  const paths = [...dirs.values()].flatMap(dir => ['.exe','.cmd'].map(ext => win32.join(dir, name+ext)))
  const byKey = new Map(paths.map(p => [pathKey(p,true),p]))
  const ordered = new Set<string>()
  const sys = system32(env)
  const result = where(win32.join(sys,'where.exe'), [name], { windowsHide:true, shell:false, cwd:sys,
    env:{ SystemRoot:systemRoot(env), PATH:[...dirs.values()].join(';'), PATHEXT:'.EXE;.CMD' },
    timeout:2000, encoding:'utf8', maxBuffer:65536 })
  if (result.status === 0) for (const line of String(result.stdout).split(/\r?\n/)) {
    const path = byKey.get(pathKey(line,true))
    if (path) ordered.add(path)
  }
  return [...new Set([...ordered,...paths])]
}

// A .cmd is only a locator. Never run cmd.exe, interpret script text, or
// accept arbitrary JS. Resolve just the known sibling/vendor PE instead.
export function nativeCandidates(raw: string, engine: Engine) {
  const path = drivePath(raw)
  const name = ENGINE_COMMAND[engine], base = win32.basename(path).toLowerCase()
  if (base === name+'.exe') return [path]
  if (base !== name+'.cmd') return []
  const dir = win32.dirname(path)
  const targets = [win32.join(dir,name+'.exe')]
  if (engine === 'codex') {
    const root = win32.join(dir,'node_modules','@openai','codex')
    for (const pkg of [root,win32.join(root,'node_modules','@openai','codex-win32-x64')])
      targets.push(win32.join(pkg,'vendor','x86_64-pc-windows-msvc','codex','codex.exe'))
  }
  if (engine === 'claude-code') targets.push(win32.join(dir,'node_modules','@anthropic-ai','claude-code','claude.exe'))
  return targets
}
const signers = {
  codex: /^OpenAI(?:,? (?:LLC|Inc\.|OpCo,? LLC))?$/i,
  antigravity: /^Google LLC$/i,
  'claude-code': /^Anthropic(?:,? PBC)?$/i,
}
export function windowsExecutable(raw: string, engine?: Engine, verify = true) {
  const path = canonicalWindowsPath(raw)
  const provider = engine ?? (Object.keys(ENGINE_COMMAND) as Engine[]).find(e =>
    win32.basename(path).toLowerCase() === ENGINE_COMMAND[e]+'.exe')
  if (!provider) throw Error()
  const ordinary = (name: string) => {
    const stat = lstatSync(name,{ bigint:true })
    if (!stat.isFile() || stat.nlink !== 1n || !stat.ino || !stat.dev ||
      pathKey(canonicalWindowsPath(name)) !== pathKey(name)) throw Error()
    return [stat.dev,stat.ino,stat.ctimeNs,stat.size,stat.mtimeNs].join(':')
  }
  ordinary(path)
  for (const candidate of nativeCandidates(path,provider)) {
    try {
      const fingerprint = ordinary(candidate)
      if (verify && !signers[provider].test(publisher(candidate))) continue
      if (ordinary(candidate) === fingerprint) return Object.freeze({ path:candidate,fingerprint })
    } catch { /* try next fixed native target */ }
  }
  throw Error('No trusted native entry')
}
