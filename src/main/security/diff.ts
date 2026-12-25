import { ErrorCode, type DiffLine, type DiffPage } from '@shared/contracts'
import { requireSafe } from '../workspace'

const split = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? []

// Compare whole lines including their terminators. Cap quadratic work on
// adversarial input; a coarse replacement still reconstructs the exact bytes.
export function unifiedDiff(before: string, after: string) {
  const a = split(before), b = split(after)
  const lines: DiffLine[] = []
  let i = 0, j = 0, added = 0, deleted = 0
  function emit(kind: 'add' | 'remove' | 'context') {
    const text = kind === 'add' ? b[j]! : a[i]!
    if (kind === 'add') added++
    if (kind === 'remove') deleted++
    lines.push({ kind, text, oldLine: kind === 'add' ? null : ++i, newLine: kind === 'remove' ? null : ++j })
  }
  while (i < a.length && a[i] === b[j]) emit('context')
  let n = a.length, m = b.length
  while (n > i && m > j && a[n - 1] === b[m - 1]) { n--; m-- }
  const offset = i, stride = m - j + 1
  const index = (x: number, y: number) => (x - offset) * stride + y - offset
  if ((n - i + 1) * stride <= 4_000_000) {
    const lcs = new Uint32Array((n - i + 1) * stride)
    for (let x = n - 1; x >= i; x--) for (let y = m - 1; y >= j; y--) {
      lcs[index(x, y)] = a[x] === b[y] ? 1 + lcs[index(x + 1, y + 1)]! :
        Math.max(lcs[index(x + 1, y)]!, lcs[index(x, y + 1)]!)
    }
    while (i < n && j < m) emit(a[i] === b[j] ? 'context' :
      lcs[index(i + 1, j)]! >= lcs[index(i, j + 1)]! ? 'remove' : 'add')
  }
  while (i < n) emit('remove')
  while (j < m) emit('add')
  while (i < a.length) emit('context')
  const ranges: [number, number][] = []
  lines.forEach((line, pos) => {
    if (line.kind === 'context') return
    const prev = ranges.at(-1)
    if (prev && prev[1] >= pos - 3) prev[1] = pos + 4
    else ranges.push([Math.max(0, pos - 3), pos + 4])
  })
  return { added, deleted, hunks: ranges.map(([start, end]) => lines.slice(start, end)) }
}

export function diffPage(before: string, after: string, index: number, rev: number, offset: number): DiffPage {
  const hunks = unifiedDiff(before, after).hunks
  const page: DiffPage = { index, rev, isBinary: false, truncated: false, next: null, hunks: [] }
  let pos = 0, count = 0, bytes = 150
  for (const hunk of hunks) {
    let current: DiffPage['hunks'][number] | undefined
    for (const raw of hunk) {
      if (pos++ < offset) continue
      let line = raw
      if (Buffer.byteLength(JSON.stringify(line)) > 4096) {
        line = { ...raw, text: '…', kind: 'omitted' }
        page.truncated = true
      }
      bytes += Buffer.byteLength(JSON.stringify(line)) + (current ? 1 : 80)
      if (count === 120 || bytes > 16384) {
        page.next = offset + count
        page.truncated = true
        return page
      }
      if (!current) {
        current = { oldStart: line.oldLine ?? 0, newStart: line.newLine ?? 0, lines: [] }
        page.hunks.push(current)
      }
      current.oldStart ||= line.oldLine ?? 0
      current.newStart ||= line.newLine ?? 0
      current.lines.push(line)
      count++
    }
  }
  requireSafe(count > 0 || offset === 0, ErrorCode.INVALID)
  return page
}
