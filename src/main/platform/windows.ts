import { spawnSync } from 'node:child_process'
import { win32 } from 'node:path'
import { drivePath, system32, systemRoot } from './paths'

// Only fixed system commands. Paths are data in a dedicated environment slot,
// never concatenated into the command. Drop the user profile and module path.
function systemQuery(script: string, path = '') {
  const dir = system32()
  const shell = win32.join(dir, 'WindowsPowerShell', 'v1.0')
  const result = spawnSync(win32.join(shell, 'powershell.exe'),
    ['-NoLogo','-NoProfile','-NonInteractive','-Command', "$ErrorActionPreference='Stop';" + script], {
      windowsHide: true, shell: false, cwd: dir, timeout: 5000, encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 2 ** 20,
      env: { SystemRoot: systemRoot(), PATH: dir, PSModulePath: win32.join(shell,'Modules'), YCHAT_TARGET: path },
    })
  if (result.error || result.status !== 0) throw Error('Windows inspection failed')
  return result.stdout.trim()
}

export function privateAcl(path: string) {
  const result = systemQuery(`
    $acl=Get-Acl -LiteralPath $env:YCHAT_TARGET
    $me=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $sid=[Security.Principal.SecurityIdentifier]
    if ($acl.GetOwner($sid).Value -ne $me) {exit 1}
    $mine=$false
    foreach ($ace in $acl.GetAccessRules($true,$true,$sid)) {
      if ($ace.AccessControlType -ne 'Allow') {continue}
      $who=$ace.IdentityReference.Value
      if ($who -eq $me) {$mine=$true}
      if ($who -notin @($me,'S-1-5-18','S-1-5-32-544','S-1-3-0')) {exit 1}
    }
    if ($mine) {'ok'}`, drivePath(path))
  return result === 'ok'
}

export function localVolume(path: string) {
  const drive = drivePath(path).slice(0,3)
  return systemQuery(`
    $d=[IO.DriveInfo]::new($env:YCHAT_TARGET)
    if ($d.DriveType -eq 'Fixed' -and $d.DriveFormat -eq 'NTFS') {'ok'}`, drive) === 'ok'
}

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
