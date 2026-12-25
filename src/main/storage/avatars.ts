import { randomUUID } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'
import { avatarUrl, ErrorCode, isId, type Api } from '@shared/contracts'
import { authorized, check, fail, result, sha256 } from './errors'
import type { YxinStore } from './store'

const ids = Array.from({ length: 6 }, (_, i) => '00000000-0000-4000-8000-0000000000' + (33 + i))
const signature = Buffer.from('89504e470d0a1a0a', 'hex')
export interface PickedImage { mime: 'image/png' | 'image/jpeg'; bytes: Uint8Array }
export type Decoder = (source: Buffer, width: number, height: number) => Promise<Uint8Array>

export function checkPng(b: Buffer) {
  check(b.subarray(0, 8).equals(signature))
  let pixels = false
  let pos = 8
  while (pos + 12 <= b.length) {
    const size = b.readUInt32BE(pos)
    const end = pos + 8 + size
    check(end + 4 <= b.length && b.readUInt32BE(end) === crc32(b.subarray(pos + 4, end)))
    const name = b.toString('latin1', pos + 4, pos + 8)
    if (pos === 8) check(name === 'IHDR' && size === 13)
    else check(!['IHDR', 'acTL', 'fcTL', 'fdAT'].includes(name))
    if (name === 'IDAT') pixels = true
    if (name === 'IEND') {
      check(pixels && size === 0 && end + 4 === b.length)
      return [b.readUInt32BE(16), b.readUInt32BE(20)] as const
    }
    pos = end + 4
  }
  return fail(ErrorCode.INVALID, 'PNG 文件不完整。')
}

export function checkJpeg(b: Buffer) {
  check(b.readUInt16BE(0) === 0xffd8 && b.readUInt16BE(b.length - 2) === 0xffd9)
  let pos = 2
  let dimensions: readonly [number, number] | undefined
  while (pos + 4 <= b.length) {
    check(b[pos++] === 0xff)
    while (b[pos] === 0xff) pos++
    const tag = b[pos++]
    const size = b.readUInt16BE(pos)
    check(size >= 2 && pos + size <= b.length && tag !== 0xd8)
    if (tag === 0xda) {
      check(dimensions && b.indexOf(Buffer.from([0xff, 0xd9]), pos + size) === b.length - 2)
      return dimensions
    }
    if (tag === 0xe2) check(b.toString('latin1', pos + 2, pos + 6) !== 'MPF\0')
    if (tag === 0xc0 || tag === 0xc1 || tag === 0xc2) {
      check(!dimensions && size >= 8)
      dimensions = [b.readUInt16BE(pos + 5), b.readUInt16BE(pos + 3)]
    }
    pos += size
  }
  return fail(ErrorCode.INVALID, 'JPEG 文件不完整。')
}

// The decoder returns raw BGRA. Encode only pixels, never metadata or source chunks.
async function decode(b: Buffer, width: number, height: number) {
  const { nativeImage } = await import('electron')
  const img = nativeImage.createFromBuffer(b)
  check(!img.isEmpty() && img.getSize().width === width && img.getSize().height === height)
  const side = Math.min(width, height)
  return img.crop({ x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2),
    width: side, height: side }).resize({ width: 256, height: 256, quality: 'best' }).toBitmap()
}

export function png(pixels: Uint8Array, width = 256, height = 256) {
  check(pixels.length === width * height * 4)
  const chunk = (type: string, data: Buffer) => {
    const buf = Buffer.alloc(12 + data.length)
    buf.writeUInt32BE(data.length)
    buf.write(type, 4)
    data.copy(buf, 8)
    buf.writeUInt32BE(crc32(buf.subarray(4, -4)), buf.length - 4)
    return buf
  }
  const header = Buffer.from('00000100000001000806000000', 'hex')
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  const rows = Buffer.alloc(height * (width * 4 + 1))
  for (let i = 0; i < pixels.length; i += 4) {
    const j = i + Math.floor(i / (width * 4)) + 1
    const alpha = pixels[i + 3]!
    for (let k = 0; k < 3; k++) {
      rows[j + k] = alpha ? Math.min(255, Math.round(255 * pixels[i + 2 - k]! / alpha)) : 0
    }
    rows[j + 3] = alpha
  }
  return Buffer.concat([signature, chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

// The six 64-unit portraits share the renderer palette. Rasterize once at
// 4x into the same metadata-free PNG encoder used for imported portraits.
function preset(index: number) {
  const [bg, hair, shirt, skin] = ([
    [0xddf0e6, 0x2f3e38, 0x4b8a72, 0xffdec6],
    [0xdde8f5, 0x2d3a4f, 0x4c76a8, 0xf2c6a5],
    [0xf4e5d8, 0x59372b, 0xb27652, 0xffe1be],
    [0xe6e2f3, 0x312c45, 0x7669a3, 0xffddca],
    [0xe5efe1, 0x37442c, 0x6f9363, 0xeab38b],
    [0xf2e1e4, 0x582f3c, 0xb5707e, 0xffdfca],
  ] as const)[index]!
  const pixels = Buffer.alloc(256 * 256 * 4)
  const oval = (cx: number, cy: number, rx: number, ry: number, color: number) => {
    const bgra = (color & 255) * 0x1000000 + (color & 0xff00) * 256 + (color >> 16) * 256 + 255
    for (let y = Math.max(0, Math.floor((cy - ry) * 4)); y < Math.min(256, (cy + ry) * 4); y++)
      for (let x = Math.max(0, Math.floor((cx - rx) * 4)); x < Math.min(256, (cx + rx) * 4); x++)
        if (((x / 4 - cx) / rx) ** 2 + ((y / 4 - cy) / ry) ** 2 <= 1)
          pixels.writeUInt32BE(bgra, (y * 256 + x) * 4)
  }
  oval(32, 32, 48, 48, bg)
  if (index === 3) oval(33, 12, 9, 8, hair)
  if (index === 5) for (const x of [16, 48]) oval(x, 19, 7, 7, hair)
  if (index === 2 || index === 5) oval(32, 33, 19, 21, hair)
  oval(32, 65, 23, 18, shirt)
  oval(32, 49, 7, 5, 0xfffaf1)
  oval(32, 46, 5, 6, skin)
  oval(32, 27, 17, 17, hair)
  for (const x of [17, 47]) oval(x, 33, 3, 4, skin)
  oval(32, 31, 14, 15, skin)
  if (index === 1 || index === 5) oval(32, 19, 14, 6, hair)
  else {
    oval(25, 20, 9, 6, hair)
    oval(39, 18, 9, 5, hair)
  }
  if (index === 1) {
    oval(32, 17, 16, 10, shirt)
    oval(38, 22, 15, 2.5, 0x334f73)
  }
  if (index === 4) {
    for (const x of [19, 25, 32, 39, 45]) oval(x, 18 + Math.abs(x - 32) / 3, 5, 6, hair)
  }
  for (const x of [26, 38]) {
    if (index === 0 || index === 3) {
      oval(32, 31, 3, 0.7, hair)
      oval(x, 31, 5.4, 5.1, hair)
      oval(x, 31, 4.2, 3.9, skin)
    }
    oval(x, 31, 1.2, 1.8, 0x302d2b)
    oval(x < 32 ? 23 : 41, 36.5, 2.2, 1.2, 0xeaa48d)
  }
  oval(32, 38, 3.6, 2.2, 0x975f50)
  oval(32, 36.5, 4, 2.1, skin)
  return png(pixels)
}

const presets = ids.map((id, i) => ({ id, url: avatarUrl(id), bytes: preset(i) }))

/** Per-window preview grants. Stage 3 owns native gestures, descriptor checks
 * (no links, regular local file, <=8 MiB), window lifecycle and protocol ACLs. */
export class AvatarStore {
  private readonly picked = new Set<string>()
  private closed = false
  constructor(private readonly s: YxinStore, private readonly pickImage?: () => Promise<PickedImage | null>,
    private readonly decoder: Decoder = decode) {}

  catalog() { return presets.map(({ id, url }) => ({ id, url })) }
  readonly presets: Api['avatar']['presets'] = () => result(() => [...ids])
  readonly pick: Api['avatar']['pick'] = () => result(async () => {
    authorized(this.pickImage && !this.closed)
    const source = await this.pickImage()
    check(source)
    return this.importImage(source)
  })

  async importImage(source: PickedImage) {
    check(source.bytes.byteLength <= 8 * 1024 * 1024 && source.bytes.byteLength >= 16)
    const b = Buffer.from(source.bytes)
    check(source.mime === 'image/png' || source.mime === 'image/jpeg')
    const [width, height] = source.mime === 'image/png' ? checkPng(b) : checkJpeg(b)
    check(width > 0 && height > 0 && width <= 4096 && height <= 4096)
    const data = png(await this.decoder(b, width, height))
    check(data.length <= 512 * 1024)
    const digest = sha256(data)
    return this.s.write(() => {
      authorized(!this.closed)
      const prior = this.s.get<{ assetId: string }>('SELECT asset_id FROM avatar_hashes WHERE sha256=?', digest)
      const avatarAssetId = prior?.assetId ?? randomUUID()
      if (!prior) {
        this.s.run("INSERT INTO avatar_assets VALUES(?,'picked',?)", avatarAssetId, data)
        this.s.run('INSERT INTO avatar_hashes VALUES(?,?)', digest, avatarAssetId)
      }
      this.picked.add(avatarAssetId)
      return { avatarAssetId }
    })
  }

  allowed(id: string, visibleHistory = false) {
    return !this.closed && isId(id) && (ids.includes(id) || this.picked.has(id) ||
      !!this.s.get('SELECT 1 FROM contacts WHERE avatar_asset_id=? AND (archived_at IS NULL OR ?)', id, Number(visibleHistory)))
  }

  resolve(id: string, visibleHistory = false) {
    if (!this.allowed(id, visibleHistory)) return null
    const row = this.s.get<{ kind: string; png: Uint8Array | null; sha256: string | null }>(
      'SELECT kind,png,sha256 FROM avatar_assets LEFT JOIN avatar_hashes ON asset_id=id WHERE id=?', id)
    if (!row) return null
    const bytes = row.kind === 'preset' ? presets.find(p => p.id === id)?.bytes :
      row.png && sha256(row.png) === row.sha256 ? row.png : null
    return bytes ? { mime: 'image/png', url: avatarUrl(id), bytes: Buffer.from(bytes) } : null
  }

  bound(id: string | null) { if (id) this.picked.delete(id) }
  dispose() { this.closed = true; this.picked.clear() }
}
