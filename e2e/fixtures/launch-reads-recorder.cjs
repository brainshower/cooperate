// Loaded before the app's own code (launchApp `mainPreload`): writes to LAUNCH_READS_FILE each time the app
// decrypts a saved secret, which macOS may ask the user about, and how many bytes the file service sends it.
/* global require, process */
/* eslint-disable @typescript-eslint/no-require-imports -- Loaded by Node's --require before the app, so CommonJS. */
const { appendFileSync } = require('node:fs')
const childProcess = require('node:child_process')
const { safeStorage } = require('electron')

const record = line => appendFileSync(process.env.LAUNCH_READS_FILE, line + '\n')
safeStorage.decryptString = () => { record('decrypt'); return '' }
const spawn = childProcess.spawn
childProcess.spawn = function (...args) {
  const child = spawn.apply(this, args)
  if (String((args[1] || [])[0] || '').endsWith('runtime.cjs')) child.stdout.on('data', chunk => record('bytes ' + chunk.length))
  return child
}
