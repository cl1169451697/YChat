import type { Readable, Writable } from 'node:stream'
import { DriverError, driverError } from './errors'

export type Frame = Record<string, unknown>
export function object(value: unknown): Frame {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new DriverError('PROTOCOL_ERROR')
  return value as Frame
}

export function parseFrame(bytes: Buffer): Frame {
  try {
    const line = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    const frame = object(JSON.parse(line))
    // JSON.parse silently keeps the last duplicate. Check decoded member names,
    // including escaped spellings, at each object depth after syntax validation.
    const keys: Set<string>[] = []
    for (const match of line.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?|[{}]/g)) {
      if (match[0] === '{') keys.push(new Set())
      else if (match[0] === '}') keys.pop()
      else if (match[1]) {
        const key = JSON.parse(match[0].slice(0, -match[1].length)) as string
        const set = keys.at(-1)!
        if (set.has(key)) throw new Error()
        set.add(key)
      }
      if (keys.length > 128) throw new Error()
    }
    return frame
  } catch { throw new DriverError('PROTOCOL_ERROR') }
}

export function redact(text: string): string {
  return text
    .replace(/(?:authorization|(?:[a-z_-]*token|[a-z_-]*key|password|secret))["']?\s*[:=]\s*[^\r\n]*/gi, '[redacted]')
    .replace(/(?:bearer\s+|sk-|gh[pousr]_|AIza|eyJ)[^\s,"]+/gi, '[redacted]')
}

export interface Pipes { stdin: Writable; stdout: Readable; stderr: Readable }
export class JsonLineTransport {
  private diagnostics = Buffer.alloc(0)
  private tail = Promise.resolve()
  private failed = false
  private queued = 0
  readonly drained: Promise<void>

  constructor(private readonly pipes: Pipes,
              receive: (frame: Frame) => void | Promise<void>,
              private readonly onFailure: (error: DriverError) => void,
              readonly maxFrameBytes = 1024 * 1024, readonly maxStderrBytes = 8192) {
    if (!Number.isSafeInteger(maxFrameBytes) || maxFrameBytes < 1 || maxStderrBytes < 0)
      throw new DriverError('FRAME_LIMIT')
    pipes.stdin.on('error', err => this.fail(err))
    pipes.stderr.on('error', err => this.fail(err))
    pipes.stderr.on('data', (chunk: Buffer) => {
      // Keep a prefix so truncation never drops the key and leaves its unlabelled value.
      const remaining = maxStderrBytes - this.diagnostics.length
      if (remaining > 0) this.diagnostics = Buffer.concat([this.diagnostics, chunk.subarray(0, remaining)])
    })
    this.drained = this.read(receive).catch(error => this.fail(error))
  }

  get stderr(): string { return redact(this.diagnostics.toString('utf8')).slice(0, this.maxStderrBytes) }

  private fail(error: unknown) {
    if (this.failed) return
    this.failed = true
    this.onFailure(driverError(error))
  }

  private async read(receive: (frame: Frame) => void | Promise<void>) {
    const chunks: Buffer[] = []
    let length = 0
    for await (const chunk of this.pipes.stdout as AsyncIterable<Buffer>) {
      if (this.failed) continue
      let start = 0
      while (start < chunk.length) {
        const newline = chunk.indexOf(10, start)
        const part = chunk.subarray(start, newline < 0 ? chunk.length : newline)
        length += part.length
        if (length > this.maxFrameBytes) {
          this.fail(new DriverError('FRAME_LIMIT'))
          break
        }
        chunks.push(part)
        if (newline < 0) break
        if (length) {
          try { await receive(parseFrame(Buffer.concat(chunks, length))) }
          catch (error) { this.fail(error); break }
        }
        chunks.length = 0
        length = 0
        start = newline + 1
      }
    }
    if (length) this.fail(new DriverError('PROTOCOL_ERROR'))
  }

  send(frame: Frame): Promise<void> {
    const line = JSON.stringify(frame) + '\n'
    const bytes = Buffer.byteLength(line)
    if (bytes - 1 > this.maxFrameBytes || this.queued + bytes > 4 * (this.maxFrameBytes + 1))
      return Promise.reject(new DriverError('FRAME_LIMIT'))
    this.queued += bytes
    const next = this.tail.then(() => new Promise<void>((resolve, reject) => {
      const input = this.pipes.stdin
      if (this.failed || !input.writable) return reject(new DriverError('RUN_FAILED'))
      // Wait for the stream's write callback even when the high-water mark is hit.
      input.write(line, error => error ? reject(driverError(error)) : resolve())
    })).finally(() => { this.queued -= bytes })
    this.tail = next.catch(error => this.fail(error))
    return next
  }
}
