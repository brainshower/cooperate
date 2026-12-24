// Loaded before the app's own code (launchApp `mainPreload`): writes to LAUNCH_ORDER_FILE, in the order they happen,
// the first time each panel is mounted or shows a message, and each piece the file service sends.
/* global require, process */
/* eslint-disable @typescript-eslint/no-require-imports -- Loaded by Node's --require before the app, so CommonJS. */
const { appendFileSync } = require('node:fs')
const childProcess = require('node:child_process')
const { app } = require('electron')

const record = line => appendFileSync(process.env.LAUNCH_ORDER_FILE, line + '\n')
const spawn = childProcess.spawn
childProcess.spawn = function (...args) {
  const child = spawn.apply(this, args)
  if (String((args[1] || [])[0] || '').endsWith('runtime.cjs')) child.stdout.on('data', chunk => record('bytes ' + chunk.length))
  return child
}
const MARK = 'launch-order '
const watch = `(() => {
  if (window.__launchOrder) return
  window.__launchOrder = true
  const seen = new Set()
  const say = text => { if (!seen.has(text)) { seen.add(text); console.info('${MARK}' + text) } }
  const look = () => document.querySelectorAll('[data-panel-host]').forEach(host => {
    const id = host.dataset.panelHost
    say('mounted ' + id)
    if (host.querySelector('[data-message-role]')) say('shown ' + id)
  })
  new MutationObserver(look).observe(document, { subtree: true, childList: true })
  look()
})()`
app.on('web-contents-created', (_event, contents) => {
  contents.on('dom-ready', () => { if (contents.getType() === 'window') contents.executeJavaScript(watch).catch(() => {}) })
  contents.on('console-message', (event, _level, message) => {
    const text = typeof message === 'string' ? message : event.message
    if (String(text).startsWith(MARK)) record(String(text).slice(MARK.length))
  })
})
