import { spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import electron from 'electron'
import { build } from 'vite'

// Use the same TS driver, migration and ?raw SQL as the app, in a real browser process.
const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'yxin-electron-')))
try {
  await build({
    configFile: false,
    logLevel: 'error',
    publicDir: false,
    build: {
      ssr: resolve('scripts/electron-sqlite.ts'),
      outDir: dir,
      emptyOutDir: false,
      rolldownOptions: {
        external: ['electron', 'node:sqlite'],
        output: { format: 'cjs', entryFileNames: 'probe.cjs' },
      },
    },
  })
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawnSync(electron, [`--user-data-dir=${join(dir, 'profile')}`, join(dir, 'probe.cjs')], {
    env, stdio: 'inherit', timeout: 30000,
  })
  if (child.error) throw child.error
  if (child.status !== 0) throw new Error(`Electron probe failed (${child.signal ?? child.status})`)
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
}
