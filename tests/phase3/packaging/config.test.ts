import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const config = createRequire(import.meta.url)('../../../electron-builder.config.cjs')
it('limits package resources and keeps historical userData identity', () => {
  expect(config).toMatchObject({ appId:'io.github.coderwhy.ychat', productName:'YChat',
    extraMetadata:{ productName:'Y信' }, asar:true, npmRebuild:false, publish:null })
  expect(config.asarUnpack).toBeUndefined()
  expect(config.files.filter((s:string) => !s.startsWith('!'))).toEqual(['out/main/**','out/preload/**','out/renderer/**','package.json'])
})
it('ships original multi-scale native icons and architecture-specific targets', () => {
  const png = readFileSync('build/icon.png')
  expect(png.readUInt32BE(16)).toBe(1024)
  const ico = readFileSync(config.win.icon)
  expect(ico.readUInt16LE(4)).toBe(7)
  expect(Array.from({length:7},(_,i)=>ico[6+16*i] || 256)).toEqual([16,24,32,48,64,128,256])
  expect(readFileSync(config.mac.icon).subarray(0,4).toString()).toBe('icns')
  expect(config.win.target).toEqual([{target:'nsis',arch:['x64']},{target:'portable',arch:['x64']}])
  expect(config.mac).toMatchObject({identity:'-',notarize:false,target:[{target:'dmg',arch:['arm64']}]})
})
it('requires both native workflows, without an automatic release', () => {
  const workflow=readFileSync('.github/workflows/release.yml','utf8')
  expect(workflow).toContain('runs-on: macos-15')
  expect(workflow).toContain('needs: mac')
  expect(workflow).toContain('tests/e2e/stage3.test.ts')
  expect(workflow).toContain('windows-latest')
  expect(workflow).not.toMatch(/contents: write|gh release|--publish always/)
  for (const gate of ['npm ci','npm run typecheck','npm test','npm run verify:electron-sqlite','npm run build\n','node scripts/packaging/smoke.mjs','actions/upload-artifact'])
    expect(workflow.replaceAll('\r','').split(gate)).toHaveLength(3)
})
