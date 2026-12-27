// Test only: the desktop app's own installer config with the Microsoft Store package (appx) as its target.
// The identity is a placeholder. A real one comes from Partner Center.
const base = require('../../wrapper/electron-builder.config.cjs')

module.exports = {
  ...base,
  win: { ...base.win, target: [{ target: 'appx', arch: ['x64'] }] },
  appx: {
    applicationId: 'TurboLLM',
    identityName: 'TurboLLM.StorePackageTest',
    publisher: 'CN=TurboLLM Store Package Test',
    publisherDisplayName: 'TurboLLM (test)',
    displayName: 'TurboLLM (test)',
    artifactName: 'TurboLLM-store-test.${ext}',
  },
}
