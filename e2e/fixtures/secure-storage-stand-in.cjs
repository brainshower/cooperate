// A test or app-driver copy's secure storage (Remote Works Like Local INV-08): a stand-in
// in place of the system's keychain, so no copy asks the keychain (which waits on a prompt
// on the screen) or reads the installed app's item. Loaded before the app's own code
// (Electron's `-r`) by launchApp and scripts/app-driver.mjs. A secret is kept as
// "cooperate-stand-in:" + its base64; anything else (a real keychain's ciphertext copied
// into the profile) can't be read, as a locked keychain's can't. A spec that needs
// storage to be missing still stubs isEncryptionAvailable after launch.
/* global require, module, process, Buffer */
/* eslint-disable @typescript-eslint/no-require-imports -- Loaded by Electron's -r before the app, so CommonJS. */
const PREFIX = 'cooperate-stand-in:'

function installSecureStorageStandIn(safeStorage) {
  safeStorage.isEncryptionAvailable = () => true
  safeStorage.getSelectedStorageBackend = () => 'stand_in'
  safeStorage.encryptString = value => Buffer.from(PREFIX + Buffer.from(String(value), 'utf8').toString('base64'), 'utf8')
  safeStorage.decryptString = buffer => {
    const text = Buffer.from(buffer).toString('utf8')
    if (!text.startsWith(PREFIX)) throw new Error('Not kept by this copy\'s secure storage')
    return Buffer.from(text.slice(PREFIX.length), 'base64').toString('utf8')
  }
}

module.exports = { installSecureStorageStandIn, SECURE_STORAGE_STAND_IN_PREFIX: PREFIX }

// Under Electron's main process: put the stand-in in before the app reads anything.
if (process.versions.electron && process.type === 'browser') installSecureStorageStandIn(require('electron').safeStorage)
