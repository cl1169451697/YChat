import { ErrorCode, type DiffLine, type DiffPage } from '@shared/contracts'
import { check } from '../storage/errors'

// Preserve terminators while comparing: a changed CRLF or missing final LF is an edit.
// Strip equal edges first. Refuse pathological work instead of inventing statistics.
export function unified(before: string, candidate: string) {
  const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/gu) ?? []
  const a = lines(before), b = lines(candidate)
  let start = 0, x = a.length, y = b.length
  while (start < x && start < y && a[start] === b[start]) start++
  while (x > start && y > start && a[x - 1] === b[y - 1]) { x--; y-- }
  const old = new Set(a.slice(start, x))
  const shared = b.slice(start, y).some(line => old.has(line))
  const width = y - start + 1
  const cells = shared ? (x - start + 1) * width : 0
  check(cells <= 4_000_000, ErrorCode.CONTEXT_LIMIT, '改动过大，请缩小本轮范围。')
  const lengths = new Uint32Array(cells)
  const at = (i: number, j: number) => (i - start) * width + j - start
  if (shared) for (let i = x - 1; i >= start; i--) for (let j = y - 1; j >= start; j--) {
    const k = at(i, j)
    lengths[k] = a[i] === b[j] ? lengths[k + width + 1]! + 1 : Math.max(lengths[k + width]!, lengths[k + 1]!)
  }
  let i = Math.max(0, start - 3), j = i, added = 0, deleted = 0
  const spans: DiffLine[][] = []
  let pending: DiffLine[] = []
  const push = (kind: Exclude<DiffLine['kind'], 'omitted'>) => {
    const text = (kind === 'add' ? b[j]! : a[i]!).replace(/\r?\n$/u, '')
    const line: DiffLine = { kind, oldLine: kind === 'add' ? null : ++i, newLine: kind === 'remove' ? null : ++j, text }
    if (Buffer.byteLength(text) > 4096) { line.kind = 'omitted'; line.text = '…' }
    if (kind === 'context') { pending.push(line); return }
    if (kind === 'remove') deleted++
    else added++
    if (!spans.length || pending.length > 6) {
      spans.at(-1)?.push(...pending.slice(0, 3))
      spans.push(pending.slice(-3))
    } else spans.at(-1)!.push(...pending)
    pending = []
    spans.at(-1)!.push(line)
  }
  while (i < start) push('context')
  while (i < x || j < y) {
    if (i < x && j < y && a[i] === b[j]) push('context')
    else if (j === y || (i < x && (!shared || lengths[at(i + 1, j)]! >= lengths[at(i, j + 1)]!))) push('remove')
    else push('add')
  }
  while (i < a.length && pending.length < 3) push('context')
  spans.at(-1)?.push(...pending.slice(0, 3))
  return { added, deleted, spans }
}

export function page(index: number, rev: number, spans: DiffLine[][], offset: number): DiffPage {
  const total = spans.reduce((sum, lines) => sum + lines.length, 0)
  check(offset < total || (!total && !offset))
  const hunks: DiffPage['hunks'] = []
  let used = 0, consumed = 0, bytes = 128
  outer: for (const span of spans) {
    if (consumed + span.length <= offset) { consumed += span.length; continue }
    const lines: DiffLine[] = []
    const start = Math.max(0, offset - consumed)
    bytes += 64
    for (let i = start; i < span.length; i++) {
      const line = span[i]!
      bytes += Buffer.byteLength(JSON.stringify(line)) + 1
      if (bytes > 16_384 || used === 120) break outer
      if (!lines.length) hunks.push({ oldStart: span.find(l => l.oldLine !== null)?.oldLine ?? 0,
        newStart: span.find(l => l.newLine !== null)?.newLine ?? 0, lines })
      lines.push(line)
      used++
    }
    consumed += span.length
  }
  const next = offset + used < total ? offset + used : null
  return { index, rev, isBinary: false, next, hunks,
    truncated: next !== null || hunks.some(h => h.lines.some(line => line.kind === 'omitted')) }
}
