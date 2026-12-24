// Test Plans: voice-interface §4.1.1, always-on-server-fixes §4.3.1, always-on-server-fixes §4.6.2, cooperate-rename §4.3.1, cooperate-rename §4.3.3, optimization-capture §4.7.8, journal-improvements §3.1
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { expect, it, test } from 'vitest'
import { makeTestTemp } from './testTempFolder.mjs'

const require = createRequire(import.meta.url)
const config = require('../electron-builder.cjs')
const brand = JSON.parse(readFileSync('resources/brand/brand.json', 'utf8'))

test('T-U-006 describes Cate voice and dictation in the native microphone permission prompt', () => {
  expect(config.mac.extendInfo.NSMicrophoneUsageDescription).toBe(`${brand.name} uses the microphone for voice mode and dictation, only while you are recording.`)
})

// Always-On Server Fixes, REQ-007 AC1, AC3.
test('T-U-23.3.08 asks macOS for Local Network access with the translated reason; the Linux and Windows builds carry no such key', () => {
  const strings = JSON.parse(readFileSync('src/shared/i18n/locales/en/main.json', 'utf8'))
  const reason = config.mac.extendInfo.NSLocalNetworkUsageDescription
  expect(reason).toBe(strings.permissions.localNetwork.replaceAll('{{appName}}', brand.name))
  expect(reason).toBe(`${brand.name} uses your local network to connect to servers and devices on it, such as your other computers.`)
  expect(reason).not.toContain('{{')
  expect(JSON.stringify(config.linux ?? {})).not.toContain('NSLocalNetwork')
  expect(JSON.stringify(config.win ?? {})).not.toContain('NSLocalNetwork')
})

test('takes the product name and bundle id from the brand registry', () => {
  expect(config.productName).toBe(brand.name)
  expect(config.appId).toBe(brand.pinned.appId)
})

// Phase 20 (CoOperate Rename), REQ-020: no update feed while the registry names none of the fork's own.
test('T-U-20.1.38 publishes to no update feed, and never the upstream project', () => {
  expect(brand.services.updateFeedOwner).toBeUndefined()
  expect(config.publish).toBeNull()
  expect(JSON.stringify(config)).not.toMatch(/0-AI-UG/i)
})

test('keeps package.json productName in agreement with the brand registry', () => {
  // package.json cannot import the registry; the packaging config overrides it.
  expect(JSON.parse(readFileSync('package.json', 'utf8')).productName).toBe(brand.name)
})

// Phase 20 (CoOperate Rename), REQ-018 criterion 1. Test Plan: cooperate-rename
test('T-U-20.2.01 the bundle id is the registry value, design.planorama.cooperate', () => {
  expect(config.appId).toBe(brand.pinned.appId)
  expect(config.appId).toBe('design.planorama.cooperate')
})


// REQ-063 AC6, ASSUMPTION-06: the launcher runs CoOperate's own executable as Node, so no
// build step may turn off the run-as-Node fuse: not electron-builder's electronFuses, and not a
// hook's code (afterPack and its siblings, given as a file path or a function).
const HOOKS = ['beforePack', 'afterExtract', 'afterPack', 'afterSign', 'afterAllArtifactBuild', 'beforeBuild', 'onNodeModuleFile', 'artifactBuildStarted', 'artifactBuildCompleted']
const TURNS_OFF_RUN_AS_NODE = /(RunAsNode\]?\s*[:=]\s*false|runAsNode\s*:\s*false|ELECTRON_RUN_AS_NODE['"]?\]?\s*[:=]\s*(false|0|['"]0['"]))/
function hookCode(hook, base) {
  if (typeof hook === 'function') return hook.toString()
  if (typeof hook !== 'string') return ''
  for (const file of [path.resolve(base, hook), `${path.resolve(base, hook)}.js`, `${path.resolve(base, hook)}.cjs`, `${path.resolve(base, hook)}.mjs`]) {
    if (existsSync(file)) return readFileSync(file, 'utf8')
  }
  throw new Error(`hook ${hook} names no file`)
}
function permitsRunAsNode(settings, base = process.cwd()) {
  if (settings.electronFuses?.runAsNode === false) return false
  return !HOOKS.some(key => TURNS_OFF_RUN_AS_NODE.test(hookCode(settings[key], base)))
}

test('T-U-24.2.33 the journal launcher can use the shipped Electron executable in Node mode: no fuse turns run-as-Node off', () => {
  expect(permitsRunAsNode(config)).toBe(true)
})

test('T-U-24.2.33 prove-fail: electronFuses, or a hook file or function that turns run-as-Node off, fails the check', () => {
  const dir = makeTestTemp('builder-hook-')
  try {
    writeFileSync(path.join(dir, 'after-pack.cjs'), "const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses')\nexports.default = ctx => flipFuses(ctx.appOutDir, { version: FuseVersion.V1, [FuseV1Options.RunAsNode]: false })\n")
    writeFileSync(path.join(dir, 'after-sign.cjs'), 'exports.default = () => {}\n')
    expect(permitsRunAsNode({ electronFuses: { runAsNode: false } })).toBe(false)
    expect(permitsRunAsNode({ afterPack: 'after-pack.cjs' }, dir)).toBe(false)
    expect(permitsRunAsNode({ afterPack: './after-pack' }, dir)).toBe(false)
    expect(permitsRunAsNode({ afterSign: () => ({ runAsNode: false }) })).toBe(false)
    expect(permitsRunAsNode({ afterSign: 'after-sign.cjs', electronFuses: { runAsNode: true } }, dir)).toBe(true)
    expect(() => permitsRunAsNode({ afterPack: 'missing-hook.cjs' }, dir)).toThrow(/names no file/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

// The packages only the window uses stay out of the app; the build fails if other code loads one.
test('T-U-23.3.44 leaves the window-only packages out of the app, and the build check finds other code that loads one', async () => {
  const { WINDOW_ONLY_PACKAGES, windowOnlyLoads } = await import('./packaged-app-check.mjs')
  expect(WINDOW_ONLY_PACKAGES).toStrictEqual(expect.arrayContaining(['monaco-editor', 'mermaid', '@phosphor-icons/react']))
  for (const name of WINDOW_ONLY_PACKAGES) expect(config.files).toContain(`!node_modules/${name}/**`)
  // Packages the main process loads are never on the list.
  for (const kept of ['officeparser', 'tesseract.js', 'xlsx', 'node-pty', 'pdfjs-dist']) expect(WINDOW_ONLY_PACKAGES).not.toContain(kept)
  const files = [
    { file: 'dist/main/index.js', text: 'const m = require("mermaid")' },
    { file: 'dist/preload/index.js', text: 'import x from "monaco-editor/esm/vs/editor"' },
    { file: 'dist/main/chunks/a.mjs', text: "await import('@phosphor-icons/react')" },
    { file: 'dist/renderer/assets/index.js', text: 'require("mermaid")' },
    { file: 'dist/artifact-frame/frame.js', text: 'import("katex")' },
    { file: 'dist/main/other.js', text: 'require("mermaid-like"); const s = "monaco-editor"' },
    { file: 'dist/main/notes.md', text: 'require("mermaid")' },
  ]
  expect(windowOnlyLoads(files)).toStrictEqual(['dist/main/index.js: mermaid', 'dist/preload/index.js: monaco-editor', 'dist/main/chunks/a.mjs: @phosphor-icons/react'])
  expect(windowOnlyLoads([])).toStrictEqual([])
})

// Phase 24, 24c REQ-072 AC5a: the main process's and preload's source maps stay outside the app,
// in the build's set under release/source-maps/; the windows' maps are still packed.
function configWith(env) {
  const saved = process.env.CATE_PACKAGE_DIST
  if (env.CATE_PACKAGE_DIST) process.env.CATE_PACKAGE_DIST = env.CATE_PACKAGE_DIST
  else delete process.env.CATE_PACKAGE_DIST
  try {
    delete require.cache[require.resolve('../electron-builder.cjs')]
    return require('../electron-builder.cjs')
  } finally {
    if (saved === undefined) delete process.env.CATE_PACKAGE_DIST
    else process.env.CATE_PACKAGE_DIST = saved
  }
}

test('T-U-24.3.21 a release build leaves the main process and preload maps out of the app, and keeps the windows\' maps', () => {
  const files = configWith({}).files
  expect(files).toContain('!dist/main/**/*.map')
  expect(files).toContain('!dist/preload/**/*.map')
  expect(files.filter(entry => typeof entry === 'string' && entry.includes('renderer') && entry.startsWith('!'))).toStrictEqual([])
})

test('T-U-24.3.21 a local build, packed from its staging folder, leaves the same maps out', () => {
  const staged = configWith({ CATE_PACKAGE_DIST: 'dist-package' }).files.find(entry => typeof entry === 'object' && entry.from === 'dist-package')
  expect(staged.filter).toStrictEqual(expect.arrayContaining(['**/*', '!main/**/*.map', '!preload/**/*.map']))
})

// License Notices Brief §4 step 4: the notices ship with the app, and the macOS app carries Electron's and Chromium's license files.
// Plan decisions 13 and 14: the app carries its own license (Apache-2.0) and NOTICE beside the notices.
test('packs CoOperate\'s LICENSE and NOTICE, THIRD_PARTY_NOTICES.txt and the hand-kept resources/licenses/ folder into the app\'s resources on every platform', () => {
  expect(config.extraResources).toStrictEqual(expect.arrayContaining([
    { from: 'LICENSE', to: 'LICENSE' },
    { from: 'NOTICE', to: 'NOTICE' },
    { from: 'THIRD_PARTY_NOTICES.txt', to: 'THIRD_PARTY_NOTICES.txt' },
    { from: 'resources/licenses', to: 'licenses', filter: ['**/*'] },
  ]))
})

test('puts Electron\'s license and Chromium\'s credits in the macOS app, which electron-builder leaves out there', () => {
  expect(config.mac.extraResources).toStrictEqual([
    { from: 'node_modules/electron/dist/LICENSE', to: 'LICENSE.electron.txt' },
    { from: 'node_modules/electron/dist/LICENSES.chromium.html', to: 'LICENSES.chromium.html' },
  ])
  for (const { from } of config.mac.extraResources) expect(existsSync(from), from).toBe(true)
})

test('keeps the build\'s record of bundled packages out of the app', () => {
  expect(configWith({}).files).toContain('!dist/*/bundled-packages.json')
  const staged = configWith({ CATE_PACKAGE_DIST: 'dist-package' }).files.find(entry => typeof entry === 'object' && entry.from === 'dist-package')
  expect(staged.filter).toContain('!*/bundled-packages.json')
})

test('leaves test files out of the packaged agent profile and bundled add-ons', () => {
  for (const from of ['src/agent/profile', 'src/agent/extensions']) {
    const entry = config.extraResources.find((resource) => resource.from === from)
    expect(entry.filter).toStrictEqual(['**/*', '!**/*.test.ts'])
  }
})
