import { randomBytes } from 'node:crypto'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'electron-vite'
import { alias } from './aliases.ts'

// Vite injects CSS in development. Authorize those style tags only, never inline JS.
const nonce = randomBytes(24).toString('base64')
// Sandboxed preloads must be a single CommonJS file.
const output = { format: 'cjs', entryFileNames: '[name].cjs' } as const
export default defineConfig({
  main: { resolve: { alias }, build: { rolldownOptions: { output, external: ['node:sqlite'] } } },
  preload: { resolve: { alias }, build: { rolldownOptions: { output } } },
  renderer: {
    resolve: { alias },
    plugins: [tailwindcss()],
    html: process.env.NODE_ENV_ELECTRON_VITE === 'development' ? { cspNonce: nonce } : {},
    server: {
      host: '127.0.0.1',
      headers: {
        'Content-Security-Policy': `default-src 'none'; script-src 'self'; style-src 'self' 'nonce-${nonce}'; font-src 'self'; img-src 'self' yxin-asset:; connect-src 'self' ws://127.0.0.1:*; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      },
    },
    build: { assetsInlineLimit: 0 },
  },
})
