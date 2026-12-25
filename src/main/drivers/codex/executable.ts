import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'
import { basename } from 'node:path'
import { executable, fingerprint, type Executable } from '../process'

const bundled = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'

// Based on stablyai/orca@391e4c9 codex-cli-static-executable.ts. Only inspect
// the header of the pinned regular file. Never evaluate a wrapper to find a path.
function classify(file: Executable) {
  const fd = openSync(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd, { bigint: true })
    if (!stat.isFile() || fingerprint(stat) !== file.fingerprint) return 'unknown'
    const header = Buffer.alloc(16)
    const bytes = readSync(fd, header)
    if (header[0] === 0x23 && header[1] === 0x21) return 'script'
    if (bytes < header.length || !/^(?:codex|\.codex-wrapped|codex-(?:aarch64|arm64|x86_64|x64)-(?:apple-)?darwin)$/i
      .test(basename(file.path))) return 'unknown'
    const magic = header.readUInt32BE()
    if ([0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe].includes(magic)) return 'native'
    // Universal Mach-O and Java class files can both begin with CAFEBABE.
    const little = magic === 0xbebafeca || magic === 0xbfbafeca
    if (little || magic === 0xcafebabe || magic === 0xcafebabf) {
      const count = little ? header.readUInt32LE(4) : header.readUInt32BE(4)
      if (count > 0 && count <= 16) return 'native'
    }
    return 'unknown'
  } finally { closeSync(fd) }
}

export function nativeMacCodex(file: Executable) {
  try { return classify(file) === 'native' } catch { return false }
}

export function discoverMacCodex(paths: string[], bundlePath = bundled) {
  for (const candidate of paths) {
    try {
      const kind = classify(executable(candidate, 'codex'))
      if (kind === 'native') return candidate
      if (kind === 'script') {
        // The sandbox cannot run a shell. Only the known app bundle may
        // replace a script, never a path supplied by its contents or PATH.
        const binary = executable(bundlePath, 'codex')
        if (binary.path === bundlePath && nativeMacCodex(binary)) return bundlePath
      }
    } catch { /* continue searching the fixed locations */ }
  }
  return null
}
