import { execFileSync } from 'node:child_process'
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw Error('macOS arm64 required')
process.env.YCHAT_MAC_RELEASE = '1'
await import('../../electron-builder.config.cjs')
execFileSync('npm',['run','build:mac'],{stdio:'inherit'})
execFileSync('xcrun',['stapler','validate','dist/mac-arm64/YChat.app'],{stdio:'inherit'})
