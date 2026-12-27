// electron-builder.store.cjs — the desktop app as a Microsoft Store package (appx): `npm run package:store`, on Windows.
// Same app and files as electron-builder.config.cjs. The Store signs the package and updates it, so it is left unsigned
// here and carries no update manifest. Its logos are in build/appx.
//
// The identity comes from Partner Center (Product identity) once the name is reserved there; until then a package built
// with these placeholders can only be installed for a test (store/install-local.ps1).
const base = require('./electron-builder.config.cjs')

module.exports = {
  ...base,
  publish: null,
  win: { ...base.win, target: [{ target: 'appx', arch: ['x64'] }] },
  appx: {
    applicationId: 'TurboLLM',
    displayName: 'TurboLLM',
    identityName: process.env.STORE_IDENTITY_NAME || 'TurboLLM.StorePackageTest',
    publisher: process.env.STORE_PUBLISHER || 'CN=TurboLLM Store Package Test',
    publisherDisplayName: process.env.STORE_PUBLISHER_NAME || 'TurboLLM (test)',
    backgroundColor: '#C96545',
    languages: ['en-US'],
    artifactName: 'TurboLLM-Store-${arch}.${ext}',
  },
}
