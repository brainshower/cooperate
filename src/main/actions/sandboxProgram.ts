// The program a sandbox process runs (see extensionSandbox.ts). It is started with
// Node's permission model and no filesystem, child-process, worker, addon or WASI
// grant, so even code that escapes the vm context below reaches nothing but this
// process. Module text, source reads and the job itself all arrive over IPC; the
// host checks every module path and every read against the extension's grants.

import { sourceText } from '../sources/fileSafety'

/** Serialized into the extension realm of a file hook: the byte APIs a parser expects. */
declare const __bytes: string
declare const __codec: (op: string, bytes: string, arg: string) => string | null
function initializeByteAPIs(text: { badEncoding: string; invalidUrl: string }) {
  const codec = __codec
  const input = __bytes
  Reflect.deleteProperty(globalThis, '__codec')
  Reflect.deleteProperty(globalThis, '__bytes')
  const bytes = (s: string) => Uint8Array.from(s, c => c.charCodeAt(0))
  const binary = (v: ArrayBufferView | ArrayBuffer) => {
    const a = ArrayBuffer.isView(v) ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength) : new Uint8Array(v)
    let output = ''
    for (let i = 0; i < a.length; i += 8192) output += String.fromCharCode(...a.subarray(i, i + 8192))
    return output
  }
  const convert = (op: string, value: string, arg = '') => {
    const result = codec(op, value, arg)
    if (result === null) throw new Error(text.badEncoding)
    return result
  }
  class Stream {
    constructor(readonly value: string) {}
    pipeThrough(transform: { format: string }) { return new Stream(convert('inflate', this.value, transform.format)) }
  }
  Object.assign(globalThis, {
    fileBytes: bytes(input).buffer,
    URL: class {
      declare readonly href: string
      constructor(input: string, base?: string) {
        const result = codec('url', String(input), JSON.stringify(base === undefined ? [] : [String(base)]))
        if (result === null) throw new TypeError(text.invalidUrl)
        Object.assign(this, JSON.parse(result))
      }
      toString() { return this.href }
      toJSON() { return this.href }
    },
    TextDecoder: class { constructor(readonly encoding = 'utf-8') {} decode(v: ArrayBufferView | ArrayBuffer = new ArrayBuffer(0)) { return convert('decode', binary(v), this.encoding) } },
    TextEncoder: class { encode(s = '') { return bytes(convert('encode', s)) } },
    Blob: class { constructor(readonly parts: Array<ArrayBuffer | ArrayBufferView | string>) { } stream() { return new Stream(this.parts.map(p => typeof p === 'string' ? convert('encode', p) : binary(p)).join('')) } },
    Response: class { constructor(readonly stream: Stream) {} async arrayBuffer() { return bytes(this.stream.value).buffer } },
    DecompressionStream: class { constructor(readonly format: string) {} },
    btoa: (s: string) => convert('base64', s), atob: (s: string) => convert('unbase64', s),
  })
}

const childProgram = String.raw`
'use strict'
const vm = require('node:vm'), zlib = require('node:zlib')
const send = message => process.send(message)
process.on('disconnect', () => process.exit(0))
let job = 0, pending = new Map(), onRead = null
process.on('message', message => {
  if (!message || typeof message !== 'object') return
  if (message.t === 'job') {
    const current = ++job
    pending = new Map(); onRead = null
    run(message.job).then(value => {
      if (current !== job) return
      const memoryMb = process.memoryUsage.rss() / 1048576
      try { send({ t: 'done', value, memoryMb }) } catch (error) { send({ t: 'done', memoryMb, value: { ok: false, message: String(error && error.message || error) } }) }
    })
  } else if (message.t === 'module') {
    const call = pending.get(message.id)
    if (!call) return
    pending.delete(message.id)
    if (typeof message.error === 'string') call.reject(new Error(message.error)); else call.resolve(message)
  } else if (message.t === 'read' && onRead) onRead(message.reply)
})
let nextModule = 0
const fetchModule = (spec, from) => new Promise((resolve, reject) => {
  const id = nextModule++
  pending.set(id, { resolve, reject })
  send({ t: 'module', id, spec, from })
})

// The read bridge. Only a JSON string crosses from the extension realm, and only
// JSON text goes back in.
function installReads(context) {
  const sendRead = wire => { if (typeof wire === 'string') send({ t: 'read', wire }) }
  Object.setPrototypeOf(sendRead, null)
  context.__sendRead = sendRead
  vm.runInContext([
    '{ const send=__sendRead, pending=new Map(); delete globalThis.__sendRead; let next=0;',
    'globalThis.readTool=(source,tool,input={})=>new Promise((resolve,reject)=>{',
    'const id=next++;pending.set(id,{resolve,reject});send(JSON.stringify({id,source,tool,input})) });',
    'globalThis.resolveRead=reply=>{const call=pending.get(reply.id);if(!call)return;pending.delete(reply.id);',
    'if(reply.error){const e=new Error(reply.error.message);e.code=reply.error.code;call.reject(e)}else call.resolve(reply.value)} }'
  ].join('\n'), context)
  onRead = reply => vm.runInContext('resolveRead(' + JSON.stringify(reply) + ')', context)
}

// Byte codecs for file hooks. Strings in, strings out: no host object reaches the realm.
function installBytes(context, args) {
  const codec = (op, bytes, arg) => {
    if (typeof bytes !== 'string' || typeof arg !== 'string') return null
    try {
      if (op === 'url') {
        const url = new URL(bytes, ...JSON.parse(arg))
        return JSON.stringify({ href: url.href, origin: url.origin, protocol: url.protocol, username: url.username, password: url.password, host: url.host, hostname: url.hostname, port: url.port, pathname: url.pathname, search: url.search, hash: url.hash })
      }
      if (op === 'decode') return new TextDecoder(arg).decode(Buffer.from(bytes, 'latin1'))
      if (op === 'encode') return Buffer.from(bytes, 'utf8').toString('latin1')
      if (op === 'base64') return Buffer.from(bytes, 'latin1').toString('base64')
      if (op === 'unbase64') return Buffer.from(bytes, 'base64').toString('latin1')
      if (op === 'inflate') {
        const b = Buffer.from(bytes, 'latin1'), opts = { maxOutputLength: 128 * 1024 * 1024 }
        if (arg === 'deflate-raw') return zlib.inflateRawSync(b, opts).toString('latin1')
        if (arg === 'deflate') return zlib.inflateSync(b, opts).toString('latin1')
        if (arg === 'gzip') return zlib.gunzipSync(b, opts).toString('latin1')
      }
    } catch {}
    return null
  }
  Object.setPrototypeOf(codec, null)
  context.__codec = codec
  context.__bytes = Buffer.from(args.bytes).toString('latin1')
  vm.runInContext('(' + args.bootstrap + ')()', context)
}

async function runModule(args) {
  const context = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } })
  const modules = new Map()
  const moduleOf = (name, source) => new vm.SourceTextModule(source, { context, identifier: name })
  const helper = args.apiModule ? moduleOf(args.apiModule, 'export class ActionError extends Error { constructor(code, message, details) { super(message); this.code = code; this.details = details } }') : null
  if (args.readTools) installReads(context)
  if (args.bytes) installBytes(context, args)
  async function link(spec, from) {
    if (helper && (spec === args.apiModule || spec === '../../kit/actions.mjs')) return helper
    if (!spec.startsWith('./') && !spec.startsWith('../')) throw Error(args.bareImport)
    const found = await fetchModule(spec, from.identifier)
    if (!modules.has(found.identifier)) modules.set(found.identifier, moduleOf(found.identifier, found.source))
    return modules.get(found.identifier)
  }
  const main = moduleOf(args.entryIdentifier, args.entry)
  await main.link(link)
  await main.evaluate({ timeout: args.timeout })
  return main.namespace[args.exportName]
}

function runScript(args) {
  let script
  try { script = new vm.Script(args.program, { filename: args.filename }) }
  catch (error) { return JSON.stringify({ ok: false, error: ${JSON.stringify(sourceText({ key: 'sources:sandbox.upgradeUnreadable', params: { reason: '\u0000' } }))}.replace('\u0000', error instanceof Error ? error.message : ${JSON.stringify(sourceText({ key: 'sources:sandbox.syntaxError' }))}) }) }
  try {
    const context = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false }, microtaskMode: 'afterEvaluate' })
    // What V8 puts in every context beyond the language itself goes too.
    new vm.Script('delete globalThis.console; delete globalThis.WebAssembly; delete globalThis.SharedArrayBuffer; delete globalThis.Atomics;').runInContext(context)
    const out = script.runInContext(context, { timeout: args.timeout })
    return typeof out === 'string' ? out : JSON.stringify({ ok: false, error: ${JSON.stringify(sourceText({ key: 'sources:sandbox.upgradeReturnedNothing' }))} })
  } catch (error) {
    // Whatever was thrown is only compared with a string, never handed anything of the host's.
    let timedOut = false
    try { timedOut = error.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' } catch (again) {}
    return JSON.stringify({ ok: false, error: timedOut ? 'timed-out' : ${JSON.stringify(sourceText({ key: 'sources:sandbox.upgradeFailed' }))} })
  }
}

async function run(args) {
  try {
    if (args.kind === 'script') return { ok: true, value: runScript(args) }
    return { ok: true, value: await runModule(args) }
  } catch (error) {
    let message = ''
    try { message = String(error && error.message !== undefined ? error.message : error) } catch (again) {}
    return { ok: false, message }
  }
}
send({ t: 'ready' })
`

/** The sandbox program, with the file-hook byte APIs ready to install. */
export const SANDBOX_PROGRAM = childProgram
export const BYTE_API_BOOTSTRAP = '() => (' + initializeByteAPIs.toString() + ')(' +
  JSON.stringify({ badEncoding: sourceText({ key: 'sources:sandbox.badEncoding' }), invalidUrl: sourceText({ key: 'sources:sandbox.invalidUrl' }) }) + ')'
