import { resolve } from 'node:path'
import config from './tsconfig.json' with { type: 'json' }

export const alias = Object.fromEntries(
  Object.entries(config.compilerOptions.paths).map(([key, [path]]) => {
    if (!path) throw new Error(`No target for ${key}`)
    return [key.slice(0, -2), resolve(path.slice(0, -2))]
  }),
)
