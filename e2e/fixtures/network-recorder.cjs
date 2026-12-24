// Records every outbound request a launched app starts, from the very first line
// of its code: main loads it with Electron's `-r` before the app's main module
// (launchApp's `mainPreload`).
//
//   - The main process's Node requests: http(s).request / get and fetch, each URL
//     appended to $E2E_NETWORK_LOG as one JSON line.
//   - In Electron's main process it also turns on Chromium's net log
//     ($E2E_NETWORK_LOG.netlog.json): every request of every session (the app
//     window, browser partitions, webviews, Electron's `net`) is in it.
//
// Passive: nothing is blocked or changed. Used by release-services-off.spec.ts.
/* global require, process, URL */
/* eslint-disable @typescript-eslint/no-require-imports -- Loaded by Node's --require before the app, so CommonJS. */
'use strict'
const fs = require('node:fs')
const log = process.env.E2E_NETWORK_LOG
if (log) {
  const record = (kind, url) => {
    try { fs.appendFileSync(log, `${JSON.stringify({ pid: process.pid, kind, url: String(url) })}\n`) } catch { /* recording is best effort */ }
  }
  const urlOf = (input, options) => {
    if (typeof input === 'string' || input instanceof URL) return String(input)
    const o = { ...(input || {}), ...(options || {}) }
    return `${o.protocol || 'http:'}//${o.hostname || o.host || 'localhost'}${o.port ? `:${o.port}` : ''}${o.path || '/'}`
  }
  for (const name of ['http', 'https']) {
    const mod = require(`node:${name}`)
    for (const fn of ['request', 'get']) {
      const original = mod[fn]
      mod[fn] = function recorded(input, options, ...rest) {
        record(name, urlOf(input, typeof options === 'object' ? options : undefined))
        return original.call(this, input, options, ...rest)
      }
    }
  }
  if (typeof globalThis.fetch === 'function') {
    const original = globalThis.fetch
    globalThis.fetch = function recorded(input, init) {
      record('fetch', typeof input === 'object' && input && 'url' in input ? input.url : input)
      return original.call(this, input, init)
    }
  }
  if (process.versions.electron && process.type === 'browser') {
    // The electron module is not ready while preload modules load; it is on the next
    // tick, which is still before app-ready (when the net log starts).
    process.nextTick(() => require('electron').app.commandLine.appendSwitch('log-net-log', `${log}.netlog.json`))
  }
}
