import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { extractFile, listPackage } from '@electron/asar'

const mac = process.argv[2] === 'mac'
assert(mac || process.argv[2] === 'win')
const app = 'dist/mac-arm64/YChat.app'
const resources = mac ? app+'/Contents/Resources' : 'dist/win-unpacked/resources'
const archive = resources+'/app.asar'
const list = listPackage(archive).map(p => p.replaceAll('\\','/'))
assert(!existsSync(archive+'.unpacked'))
assert(!list.some(path => /\.(?:map|ts|db|sqlite|pem|key|node)$|\/(?:tests?|scripts|\.env|credentials)(?:\/|$)/i.test(path)))
assert.deepEqual(list.filter(p => p.startsWith('/out/preload/')),['/out/preload/index.cjs'])
for (const file of ['out/main/index.cjs','out/renderer/index.html','node_modules/zod/index.cjs'])
  assert(list.includes('/'+file),file)
// @electron/asar splits the lookup directory with the host's path.sep.
const html = extractFile(archive,join('out','renderer','index.html')).toString()
const refs = [...html.matchAll(/assets\/[\w.-]+\.(?:css|js)/g)]
assert(refs.length >= 2)
for (const [asset] of refs) assert(list.includes('/out/renderer/'+asset))
const manifest = JSON.parse(extractFile(archive,'package.json'))
assert.equal(manifest.productName,'Y信')
assert.equal(manifest.main,'./out/main/index.cjs')
const main = extractFile(archive,join('out','main','index.cjs')).toString()
for (const flag of ['node:sqlite','CREATE TABLE endpoints(', 'CREATE TABLE avatar_assets_v2(',
  'CREATE TABLE run_contexts(', 'CREATE TABLE app_state(', 'yxin-ui','preload/index.cjs'])
  assert(main.includes(flag),flag)
const exec = (file,...args) => execFileSync(file,args,{encoding:'utf8'}).trim()
function pe(file, arch) {
  const ico = readFileSync('build/icon.ico')
  const offset = ico.readUInt32LE(18+6*16)
  const bytes = readFileSync(file)
  assert.equal(bytes.readUInt16LE(0),0x5a4d)
  const nt = bytes.readUInt32LE(60)
  assert.equal(bytes.readUInt32LE(nt),0x4550)
  assert.equal(bytes.readUInt16LE(nt+4),arch)
  assert(bytes.includes(ico.subarray(offset,offset+ico.readUInt32LE(14+6*16))), 'Missing 256px YChat icon')
}
if (mac) {
  assert.equal(exec('lipo','-archs',app+'/Contents/MacOS/YChat'),'arm64')
  assert.equal(exec('plutil','-extract','CFBundleIdentifier','raw',app+'/Contents/Info.plist'),'io.github.coderwhy.ychat')
  assert(readFileSync(resources+'/icon.icns').equals(readFileSync('build/icon.icns')))
  exec('codesign','--verify','--deep','--strict',app)
  exec('codesign','--verify','--strict','dist/YChat-arm64.dmg')
  exec('hdiutil','verify','dist/YChat-arm64.dmg')
} else {
  pe('dist/win-unpacked/YChat.exe',0x8664)
  pe('dist/YChat-Install-x64.exe',0x14c)
  pe('dist/YChat-Portable-x64.exe',0x14c)
}
const files = mac ? ['YChat-arm64.dmg'] : ['YChat-Install-x64.exe','YChat-Portable-x64.exe']
const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex')
const checksums = files.map(file => sha('dist/'+file)+'  '+file+'\n').join('')
writeFileSync('dist/'+process.argv[2]+'-SHA256SUMS', checksums)
console.log({ host:process.platform, node:process.version, arch:process.arch,
  lock:sha('package-lock.json'), commit:exec('git','rev-parse','HEAD'), entries:list.length })
console.log(checksums)
