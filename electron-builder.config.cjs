const release = process.env.YCHAT_MAC_RELEASE === '1'
if (release) {
  for (const name of ['CSC_NAME', 'CSC_LINK', 'CSC_KEY_PASSWORD', 'APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'])
    if (!process.env[name]?.trim()) throw new Error('Missing signing input ' + name)
  if (!/^Developer ID Application: .+ \([A-Z0-9]{10}\)$/.test(process.env.CSC_NAME))
    throw new Error('Expected Developer ID Application identity')
} else process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false'

module.exports = {
  appId: 'io.github.coderwhy.ychat',
  productName: 'YChat',
  directories: { output: 'dist', buildResources: 'build' },
  // Keep Electron's runtime name/profile stable across the binary rename.
  extraMetadata: { productName: 'Y信' },
  asar: true,
  npmRebuild: false,
  files: ['out/main/**', 'out/preload/**', 'out/renderer/**', 'package.json',
    '!**/*.map', '!**/*.ts', '!**/src/**', '!**/test/**', '!**/tests/**'],
  publish: null,
  forceCodeSigning: release,
  mac: {
    icon: 'build/icon.icns', target: [{ target: 'dmg', arch: ['arm64'] }],
    identity: release ? process.env.CSC_NAME.replace(/^Developer ID Application: /, '') : '-',
    hardenedRuntime: release, notarize: release,
    ...(release && { entitlements: 'build/entitlements.mac.plist', entitlementsInherit: 'build/entitlements.mac.plist' }),
  },
  // Builder creates update metadata before the completion hook. Never emit a
  // blockmap for the unsigned intermediate image in local builds.
  dmg: { artifactName: 'YChat-${arch}.${ext}', sign: release, writeUpdateInfo: release },
  artifactBuildCompleted({ file }) {
    if (!release && file.endsWith('.dmg'))
      require('node:child_process').execFileSync('codesign', ['--force', '--sign', '-', file])
  },
  win: {
    icon: 'build/icon.ico', signExecutable: false,
    target: ['nsis', 'portable'].map(target => ({ target, arch: ['x64'] })),
  },
  nsis: { artifactName: 'YChat-Install-${arch}.${ext}', installerIcon: 'build/icon.ico', uninstallerIcon: 'build/icon.ico' },
  portable: { artifactName: 'YChat-Portable-${arch}.${ext}' },
}
