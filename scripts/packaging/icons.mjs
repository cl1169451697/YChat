// Original geometry, in a 100-unit square. Render from the same shapes for
// every scale so small icons get antialiased edges without a resizing library.
import { deflateSync, crc32 } from 'node:zlib'
import { writeFileSync, mkdtempSync, rmSync, copyFileSync, readdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'

const strokes = [[34, 34, 50, 50], [66, 34, 50, 50], [50, 50, 50, 64]]
writeFileSync('build/icon.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <rect x="3" y="3" width="94" height="94" rx="22" fill="#07b76a"/>
  <g fill="white">
    <rect x="16" y="21" width="68" height="54" rx="22"/>
    <path d="M30 64L29 84L49 71Z"/>
  </g>
  <path d="${strokes.map(([x,y,a,b]) => 'M'+x+' '+y+'L'+a+' '+b).join('')}" fill="none" stroke="#07b76a" stroke-width="9" stroke-linecap="round"/>
</svg>
`)
const u32 = n => { const buf = Buffer.alloc(4); buf.writeUInt32BE(n); return buf }
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data])
  return Buffer.concat([u32(data.length), body, u32(crc32(body))])
}
function pixel(x, y) {
  const rect = (cy, w, h) => Math.max(0, Math.abs(x - 50) - w) ** 2 +
    Math.max(0, Math.abs(y - cy) - h) ** 2 <= 22 ** 2
  if (!rect(50, 25, 25)) return 0
  if (!rect(48, 12, 5) && !(x >= 29 + (84-y)/20 && y <= 84 - (x-29)*13/20 && y >= 64 + (x-30)*7/19)) return 1
  for (const [a,b,c,d] of strokes) {
    const t = Math.min(1, Math.max(0, ((x-a)*(c-a)+(y-b)*(d-b))/((c-a)**2+(d-b)**2)))
    if ((x-a-t*(c-a))**2 + (y-b-t*(d-b))**2 <= 4.5**2) return 1
  }
  return 2
}
function png(n) {
  const image = Buffer.alloc((4*n+1)*n)
  const samples = n > 256 ? 2 : 5
  for (let y=0; y<n; y++) for (let x=0; x<n; x++) {
    let white=0, hits=0
    for (let i=0; i<samples; i++) for (let j=0; j<samples; j++) {
      const color = pixel((x+(i+.5)/samples)*100/n,(y+(j+.5)/samples)*100/n)
      if (color) hits++
      if (color === 2) white++
    }
    const offset = (4*n+1)*y+4*x+1
    image.set([7,183,106].map(v => Math.round(v+(255-v)*white/(hits||1))), offset)
    image[offset+3] = Math.round(255*hits/samples**2)
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',Buffer.concat([u32(n),u32(n),Buffer.from([8,6,0,0,0])])),
    chunk('IDAT',deflateSync(image)),chunk('IEND',Buffer.alloc(0))])
}
const sizes = [16,24,32,48,64,128,256]
const header = Buffer.alloc(6+16*sizes.length)
header.writeUInt16LE(1,2)
header.writeUInt16LE(sizes.length,4)
let offset=header.length
const entries = sizes.map((n,i) => {
  const data=png(n), pos=6+16*i
  header[pos]=header[pos+1]=n%256
  header.writeUInt16LE(1,pos+4)
  header.writeUInt16LE(32,pos+6)
  header.writeUInt32LE(data.length,pos+8)
  header.writeUInt32LE(offset,pos+12)
  offset+=data.length
  return data
})
writeFileSync('build/icon.ico',Buffer.concat([header,...entries]))
writeFileSync('build/icon.png',png(1024))
if (process.platform === 'darwin') {
  const temp=mkdtempSync(join(tmpdir(),'ychat-icons-'))
  const set=join(temp,'app.iconset'), check=join(temp,'check.iconset')
  try {
    const { mkdirSync } = await import('node:fs')
    mkdirSync(set)
    for (const n of [16,32,128,256,512]) for (const scale of [1,2]) {
      const file=join(set,`icon_${n}x${n}${scale===2?'@2x':''}.png`)
      if (n*scale===1024) copyFileSync('build/icon.png',file)
      else writeFileSync(file,png(n*scale))
    }
    execFileSync('iconutil',['-c','icns',set,'-o','build/icon.icns'])
    execFileSync('iconutil',['-c','iconset','build/icon.icns','-o',check])
    assert.deepEqual(readdirSync(check).sort(),readdirSync(set).sort())
  } finally { rmSync(temp,{ recursive:true, force:true }) }
}
