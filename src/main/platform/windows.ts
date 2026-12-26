import { spawnSync } from 'node:child_process'
import { lstatSync, realpathSync } from 'node:fs'
import { win32 } from 'node:path'
import { drivePath, pathKey, system32, systemRoot } from './paths'
import { canonicalWindowsPath } from './windows-path'

export class WindowsInspectionError extends Error {}
type Token = { user: string; owner: string }

// PowerShell gets a fixed script. Keep user data out of command text, paths
// out of diagnostics and account names out of all security decisions.
function systemQuery(script: string, path = '', token?: Token, operation = 'query') {
  const dir = system32()
  const shell = win32.join(dir, 'WindowsPowerShell', 'v1.0')
  const root = systemRoot()
  const command = "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);" + script
  const result = spawnSync(win32.join(shell, 'powershell.exe'),
    ['-NoLogo','-NoProfile','-NonInteractive','-Command',command], {
      windowsHide: true, shell: false, cwd: dir, timeout: 5000, encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 2 ** 20,
      env: { SystemRoot: root, WINDIR: root, SystemDrive: root.slice(0, 2), PATH: dir,
        PSModulePath: win32.join(shell,'Modules'), YCHAT_TARGET: path,
        YCHAT_SID: token?.user ?? '', YCHAT_OWNER_SID: token?.owner ?? '' },
    })
  if (result.error || result.status !== 0) {
    const diagnostic = (result.stderr || result.error?.message || 'no stderr')
      .replaceAll(path || '\0', '<target>').replace(/[a-z]:[\\/][^\r\n'"]*/gi,'<path>')
      .replace(/S-1-[0-9-]+/gi, '<sid>').trim().slice(0, 600)
    const reason = (result.error as NodeJS.ErrnoException | undefined)?.code || result.signal || 'exit'
    throw new WindowsInspectionError(`Windows inspection failed (${operation}, ${reason}, status=${result.status}): ${diagnostic}`)
  }
  return result.stdout.trim()
}

// Use the .NET Framework security APIs directly. Get-Acl also constructs
// provider objects and can trigger module discovery and name resolution.
const identity = `
  $PSModuleAutoLoadingPreference='None'
  $id=[Security.Principal.WindowsIdentity]::GetCurrent()
  $id.User.Value+'|'+$id.Owner.Value`

function parseToken(value: string): Token {
  const [user,owner,...extra] = value.split('|')
  const valid = (sid: string) => /^S-1-\d+(?:-\d+)+$/.test(sid) &&
    !['S-1-1-0','S-1-5-32-545','S-1-5-11','S-1-5-7','S-1-3-0'].includes(sid)
  if (!user || !owner || extra.length || !valid(user) || !valid(owner))
    throw new WindowsInspectionError('Invalid Windows token SID')
  return { user, owner }
}

const restrict = `
  if (-not $directory -or [IO.Directory]::GetFileSystemEntries($path).Length) {throw 'Expected new empty data root'}
  $rules=[Security.AccessControl.DirectorySecurity]::new()
  $rules.SetSecurityDescriptorSddlForm(('D:P(A;OICI;FA;;;'+$userSid+')(A;OICI;FA;;;S-1-5-18)'),$access)
  $rules.SetAccessRuleProtection($true,$false)
  [IO.Directory]::SetAccessControl($path,$rules)
  $acl=[IO.Directory]::GetAccessControl($path,$sections)
  if (-not $acl.AreAccessRulesProtected) {throw 'Data root inheritance not protected'}
`
function aclScript(create: boolean) {
  return `
    $PSModuleAutoLoadingPreference='None'
    $path=$env:YCHAT_TARGET
    $userSid=$env:YCHAT_SID
    $ownerSid=$env:YCHAT_OWNER_SID
    $owners=@($userSid,$ownerSid)
    $allowed=$owners+@('S-1-5-18','S-1-5-32-544')
    for ($p=$path; $p; $p=[IO.Path]::GetDirectoryName($p)) {
      if ([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) {throw 'Unexpected reparse point'}
    }
    $sid=[Security.Principal.SecurityIdentifier]
    $access=[Security.AccessControl.AccessControlSections]::Access
    $sections=$access -bor [Security.AccessControl.AccessControlSections]::Owner
    $directory=[IO.Directory]::Exists($path)
    $acl=if ($directory) {[IO.Directory]::GetAccessControl($path,$sections)} else {[IO.File]::GetAccessControl($path,$sections)}
    if ($acl.GetOwner($sid).Value -notin $owners) {throw 'Unexpected owner SID'}
    ${create ? restrict : ''}
    $mine=$false
    foreach ($ace in $acl.GetAccessRules($true,$true,$sid)) {
      if ($ace.AccessControlType -ne 'Allow') {continue}
      $who=$ace.IdentityReference.Value
      $inheritOnly=$ace.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly
      if ($inheritOnly -and $who -eq 'S-1-3-0') {continue}
      if ($who -notin $allowed) {throw 'Unexpected allow SID'}
      if ($who -in $owners -and -not $inheritOnly) {$mine=$true}
    }
    if (-not $mine) {throw 'No token allow rule'}
    'ok'`
}

function stamp(path: string) {
  const st = lstatSync(path, { bigint:true })
  if (st.isSymbolicLink() || (!st.isDirectory() && !(st.isFile() && st.nlink === 1n)) || !st.ino)
    throw Error('Unsafe ACL target')
  const root = path === win32.parse(path).root
  const canonical = root ? realpathSync.native(path) : canonicalWindowsPath(path)
  if (root && pathKey(canonical,true) !== pathKey(path,true)) throw Error('Unexpected volume root')
  return { id: [st.dev, st.ino, st.birthtimeNs].join(':'), change: st.ctimeNs, canonical }
}

export function windowsAccess(query = systemQuery, inspect = stamp) {
  let token: Token | undefined
  const checked = new Map<string, ReturnType<typeof stamp>>()
  const volumes = new Map<string,string>()
  function checkAcl(raw: string, create = false) {
    const path = drivePath(raw)
    const before = inspect(path)
    const key = pathKey(before.canonical,true)
    const cached = checked.get(key)
    if (!create && cached?.id === before.id && cached.change === before.change) return true
    token ??= parseToken(query(identity, '', undefined, 'token SIDs'))
    if (query(aclScript(create), path, token, create ? 'initialize data ACL' : 'inspect ACL') !== 'ok') return false
    const after = inspect(path)
    if (key !== pathKey(after.canonical,true) || before.id !== after.id || (!create && before.change !== after.change)) return false
    if (checked.size >= 2048) checked.clear()
    checked.set(key, after)
    return true
  }
  function volume(raw: string) {
    const drive = drivePath(raw).slice(0,3)
    const volumeId = inspect(drive).id
    if (volumes.get(drive) === volumeId) return true
    if (query(`
      $d=[IO.DriveInfo]::new($env:YCHAT_TARGET)
      if ($d.DriveType -eq 'Fixed' -and $d.DriveFormat -eq 'NTFS') {'ok'}`, drive, undefined, 'volume') !== 'ok') return false
    if (inspect(drive).id !== volumeId) return false
    volumes.set(drive,volumeId)
    return true
  }
  return { privateAcl: (path: string) => checkAcl(path), initializeRoot: (path: string) => checkAcl(path,true), localVolume: volume }
}

const access = windowsAccess()
export const { privateAcl, initializeRoot, localVolume } = access

export function publisher(path: string) {
  return systemQuery(`
    $s=Get-AuthenticodeSignature -LiteralPath $env:YCHAT_TARGET
    if ($s.Status -eq 'Valid') {$s.SignerCertificate.GetNameInfo('SimpleName',$false)}`, drivePath(path))
}

// A signed binary's version is only diagnostic. Reading version resources
// does not execute entry flags or imply an authenticated native session.
export function fileVersion(path: string) {
  const value = systemQuery('(Get-Item -LiteralPath $env:YCHAT_TARGET).VersionInfo.ProductVersion', drivePath(path))
  return /^v?(\d+\.\d+\.\d+)(?:\.\d+)?$/.exec(value)?.[1] ?? null
}

export type ProcessRow = { pid: number; parent: number; birth: string }
export function processes(): ProcessRow[] {
  const rows = systemQuery(`
    Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate | ForEach-Object {
      if ($_.ProcessId -gt 0) {
        '{0},{1},{2}' -f $_.ProcessId,$_.ParentProcessId,$_.CreationDate.ToUniversalTime().Ticks
      }
    }`)
  return rows.split(/\r?\n/).map(line => {
    if (!/^\d+,\d+,\d+$/.test(line)) throw new Error('Unknown process identity')
    const [pid,parent,birth] = line.split(',')
    return { pid:Number(pid), parent:Number(parent), birth:birth! }
  })
}

export function stopTree(pid: number, expectedBirth: string | undefined, snapshot = processes,
                         run = spawnSync, env = process.env) {
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid || !expectedBirth) return false
  try {
    const root = snapshot().find(row => row.pid === pid)
    if (!root || root.parent !== process.pid || root.birth !== expectedBirth) return false
    const result = run(win32.join(system32(env), 'taskkill.exe'), ['/PID',String(pid),'/T','/F'], {
      shell: false, windowsHide: true, timeout: 5000, stdio: 'ignore', cwd: system32(env),
      env: { SystemRoot: systemRoot(env), PATH: system32(env) },
    })
    return !result.error && result.status === 0
  } catch { return false }
}
