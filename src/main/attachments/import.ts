import { directorySync } from '../platform/files'
import { canonicalWindowsPath } from '../platform/windows-path'
import { drivePath } from '../platform/paths'
import { constants, openSync, closeSync, fstatSync, lstatSync, readSync, fsyncSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { ErrorCode, type FileMeta } from '@shared/contracts'
import { checkJpeg, checkPng, png } from '../storage/avatars'
import { protectedContent, protectedName } from '../storage/content'
import { check, DataError, fail } from '../storage/errors'
import type { YxinStore } from '../storage/store'
import { physicalKey, WorkspaceIdentity } from '../workspace/identity'

export const maxBytes = 512 * 1024
export const extensions = new Set('txt md csv json ts tsx js jsx css html py rs go java cpp c h swift'.split(' '))

export function limit(ok: unknown): asserts ok {
  check(ok, ErrorCode.ASSET_LIMIT, '附件超出大小、数量或容量限制。')
}
function safe(ok: unknown): asserts ok {
  check(ok, ErrorCode.ASSET_REJECTED, '不支持此文件或可能含有敏感信息。')
}
function pathSafe(ok: unknown): asserts ok {
  check(ok, ErrorCode.UNSAFE_PATH, '请选择本机普通文件。')
}

function parent(s: YxinStore, path: string, save = false) {
  if (process.platform === 'win32') {
    pathSafe(drivePath(path) === path)
    if (save) pathSafe(!/^[a-z]:[\\/](?:Windows|Program Files(?: \(x86\))?|ProgramData)(?:[\\/]|$)/i.test(path))
  }
  pathSafe(resolve(path) === path && !path.split(/[\\/]/).slice(1).some(protectedName))
  const dir = WorkspaceIdentity.resolve(dirname(path))
  pathSafe(!dir.aliases && dir.canonicalPath === dirname(path))
  const library = WorkspaceIdentity.resolve(s.root)
  pathSafe(![dir.physicalKey, ...dir.ancestors].includes(library.physicalKey))
  if (save) {
    pathSafe(!/^\/(?:System|Library|Applications|usr|bin|sbin|etc|private\/(?:etc|var\/db))(?:\/|$)/i.test(path))
    pathSafe(!dir.overlaps(library))
    for (const root of s.all<{ canonicalPath: string; physicalKey: string }>('SELECT * FROM workspaces')) {
      const other = WorkspaceIdentity.resolve(root.canonicalPath)
      pathSafe(other.physicalKey === root.physicalKey && !dir.overlaps(other))
    }
  }
  return dir
}

function load(s: YxinStore, path: string, max: number) {
  const dir = parent(s, path)
  const stat = lstatSync(path, { bigint: true })
  pathSafe(stat.isFile() && stat.nlink === 1n && stat.dev.toString() === dir.physicalKey.split(':')[0])
  limit(stat.size > 0n && stat.size <= BigInt(max))
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const same = (entry: typeof stat) => pathSafe(physicalKey(stat) === physicalKey(entry) && entry.nlink === 1n &&
      entry.isFile() && entry.size === stat.size && entry.ctimeNs === stat.ctimeNs && entry.mtimeNs === stat.mtimeNs)
    same(fstatSync(fd, { bigint: true }))
    const bytes = Buffer.alloc(Number(stat.size))
    let pos = 0
    while (pos < bytes.length) {
      const n = readSync(fd, bytes, pos, bytes.length - pos, pos)
      pathSafe(n > 0)
      pos += n
    }
    same(fstatSync(fd, { bigint: true }))
    same(lstatSync(path, { bigint: true }))
    dir.verify()
    return bytes
  } finally { closeSync(fd) }
}

export function install(s: YxinStore, path: string, ext: string, bytes: Buffer) {
  try {
    if (process.platform === 'win32') {
      drivePath(path)
      path = join(canonicalWindowsPath(dirname(path)), basename(path))
    }
    const dir = parent(s, path, true)
    pathSafe(extname(path).toLowerCase() === '.' + ext)
    const fd = process.platform === 'win32' ? null : openSync(dir.canonicalPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY)
    try {
      pathSafe(physicalKey(fd === null ? lstatSync(dir.canonicalPath,{ bigint:true }) : fstatSync(fd, { bigint: true })) === dir.physicalKey)
      dir.verify()
      const out = openSync(path, constants.O_EXCL | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_RDWR, 0o600)
      try {
        dir.verify()
        const file = fstatSync(out, { bigint: true })
        pathSafe(file.isFile() && file.nlink === 1n && physicalKey(file) === physicalKey(lstatSync(path, { bigint: true })))
        writeFileSync(out, bytes)
        fsyncSync(out)
        if (fd === null) directorySync(dir.canonicalPath)
        else fsyncSync(fd)
        dir.verify()
        const entry = lstatSync(path, { bigint: true })
        pathSafe(entry.nlink === 1n && entry.size === BigInt(bytes.length) && physicalKey(file) === physicalKey(entry))
        pathSafe(load(s, path, maxBytes).equals(bytes))
      } finally { closeSync(out) }
    } finally { if (fd !== null) closeSync(fd) }
  } catch { fail(ErrorCode.UNSAFE_PATH, '无法安全另存，请选择新的文件名和位置。') }
}

export function describe(name: string, mime: FileMeta['mime'], content: Buffer): FileMeta {
  const ext = extname(name).slice(1).toLowerCase(), bytes = content.length
  safe(!protectedName(name) && [...name].length <= 96 && Buffer.from(name).toString() === name)
  if (mime === 'text/plain') {
    const text = content.toString('utf8')
    safe(extensions.has(ext) && bytes > 0 && bytes <= 65536 && Buffer.from(text).equals(content) &&
      !protectedContent(text) && !/^(?:%PDF-|MZ|#!.*(?:bash|sh)\b)|<svg[\s>]/iu.test(text))
    return { kind: 'file', name, ext, bytes, mime }
  }
  const [width, height] = checkPng(content)
  safe(ext === 'png' && width > 0 && height > 0 && Math.max(width, height) <= 1536 && bytes <= maxBytes)
  return { kind: 'image', name, ext, bytes, mime, width, height }
}

// Extract only IFD0 orientation. Remove metadata before decode to avoid double rotation.
function orientation(tiff: Buffer) {
  const le = tiff.toString('latin1', 0, 2) === 'II'
  safe(le || tiff.toString('latin1', 0, 2) === 'MM')
  const short = (at: number) => le ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at)
  const long = (at: number) => le ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at)
  safe(short(2) === 42)
  const start = long(4), count = short(start)
  safe(start + 2 + count * 12 <= tiff.length)
  for (let i = 0; i < count; i++) {
    const offset = start + 2 + i * 12
    if (short(offset) === 274) {
      safe(short(offset + 2) === 3 && long(offset + 4) === 1)
      const angle = short(offset + 8)
      safe(angle >= 1 && angle <= 8)
      return angle
    }
  }
  return 1
}

function cleanImage(bytes: Buffer, jpeg: boolean) {
  const [w, h] = jpeg ? checkJpeg(bytes) : checkPng(bytes)
  limit(w > 0 && h > 0 && w <= 4096 && h <= 4096 && w * h <= 16_000_000)
  let angle = 1, pos = jpeg ? 2 : 8
  const parts = [bytes.subarray(0, pos)]
  while (pos < bytes.length) {
    if (jpeg) {
      safe(bytes[pos] === 255 && bytes[pos + 1] !== 255)
      const marker = bytes[pos + 1]!
      if (marker === 218) { parts.push(bytes.subarray(pos)); break }
      const end = pos + 2 + bytes.readUInt16BE(pos + 2)
      if (marker === 225 && bytes.toString('latin1', pos + 4, pos + 10) === 'Exif\0\0')
        angle = orientation(bytes.subarray(pos + 10, end))
      else if (marker < 224 || marker === 238) parts.push(bytes.subarray(pos, end))
      pos = end
    } else {
      const end = pos + 12 + bytes.readUInt32BE(pos)
      const kind = bytes.toString('latin1', pos + 4, pos + 8)
      if (kind === 'eXIf') angle = orientation(bytes.subarray(pos + 8, end - 4))
      if (['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS'].includes(kind)) parts.push(bytes.subarray(pos, end))
      pos = end
    }
  }
  return { bytes: Buffer.concat(parts), w, h, angle }
}

// Trusted native decoder returns raw premultiplied BGRA, never encoded source metadata.
export type AttachmentDecoder = (bytes: Buffer, w: number, h: number) => Promise<Uint8Array>
const decode: AttachmentDecoder = async (bytes, w, h) => {
  const { nativeImage } = await import('electron')
  const image = nativeImage.createFromBuffer(bytes)
  safe(!image.isEmpty() && image.getSize().width === w && image.getSize().height === h)
  return image.toBitmap()
}

export async function resize(bytes: Buffer, side: number, decoder = decode, jpeg = false) {
  const image = cleanImage(bytes, jpeg)
  const { w, h, angle } = image
  const source = await decoder(image.bytes, w, h)
  safe(source.length === w * h * 4)
  const scale = Math.min(1, side / Math.max(w, h))
  const width = Math.max(1, Math.round((angle >= 5 ? h : w) * scale))
  const height = Math.max(1, Math.round((angle >= 5 ? w : h) * scale))
  const pixels = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let u = Math.floor(angle >= 5 ? y * w / height : x * w / width)
    let v = Math.floor(angle >= 5 ? x * h / width : y * h / height)
    if ([2, 3, 7, 8].includes(angle)) u = w - u - 1
    if ([3, 4, 6, 7].includes(angle)) v = h - v - 1
    const offset = (v * w + u) * 4
    pixels.set(source.subarray(offset, offset + 4), (y * width + x) * 4)
  }
  const data = png(pixels, width, height)
  limit(data.length <= maxBytes)
  return data
}

export async function importFile(s: YxinStore, path: string, kind: 'text' | 'image', decoder?: AttachmentDecoder) {
  try {
    // Check the expanded spelling too, so an 8.3 alias cannot hide a protected name.
    if (process.platform === 'win32') path = canonicalWindowsPath(path)
    let name = basename(path).normalize('NFKC')
    const ext = extname(name).toLowerCase()
    safe(kind === 'image' ? ['.png', '.jpg', '.jpeg'].includes(ext) : extensions.has(ext.slice(1)))
    const bytes = load(s, path, kind === 'image' ? 8 * 1024 * 1024 : 65536)
    if (kind === 'text') return { content: bytes, meta: describe(name, 'text/plain', bytes) }
    const content = await resize(bytes, 1536, decoder, ext !== '.png')
    name = name.slice(0, -ext.length) + '.png'
    return { content, meta: describe(name, 'image/png', content) }
  } catch (err) {
    if (err instanceof DataError && err.detail.code !== ErrorCode.INVALID) throw err
    fail(ErrorCode.ASSET_REJECTED, '无法安全读取或解码附件。')
  }
}
