// Unpacks an installed Mac app's file service where the app looks for it, so the first launch of a
// new build needn't (12,000 files). The folder and its `.ok` are what LocalSubprocessTransport
// (src/main/runtime/transports/localTransport.ts) makes; the test holds the two together. An app
// that doesn't find them unpacks as before.
//
// Usage: node scripts/installLocalRuntime.mjs /Applications/<name>.app
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BRAND } from './brand.mjs'

/** The server program's contract and features, read from the source this script ships with
 * (src/runtime/protocol.ts), for the `contract.json` beside the copy (phase 23 §7.2 item 7). */
export function sourceContract(protocolFile = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/runtime/protocol.ts')) {
  const text = readFileSync(protocolFile, 'utf8')
  const contract = Number(/RUNTIME_PROTOCOL_VERSION = (\d+)/.exec(text)?.[1])
  const list = /RUNTIME_FEATURES: readonly string\[\] = \[([^\]]*)\]/.exec(text)?.[1] ?? ''
  const features = [...list.matchAll(/'([^']+)'/g)].map(match => match[1])
  if (!Number.isInteger(contract)) throw new Error(`No contract version in ${protocolFile}`)
  return { contract, features }
}

/** Unpack `tarball` under `root` as the install of `version`. Resolves where it is, and whether it was there already.
 * `contract` ({ contract, features }) is written as `contract.json` before the `.ok` completion marker. */
export function installRuntime({ tarball, version, target, root, contract = sourceContract() }) {
  const hash = createHash('sha256').update(readFileSync(tarball)).digest('hex').slice(0, 16)
  const dir = path.join(root, version, `${target}-${hash}`)
  const marker = `${version}:${hash}`
  const ok = path.join(dir, '.ok')
  if (existsSync(ok) && readFileSync(ok, 'utf8').trim() === marker) return { dir, already: true }
  const staging = `${dir}.staging-${process.pid}`
  try {
    mkdirSync(staging, { recursive: true })
    execFileSync('tar', ['-xzf', tarball, '-C', staging])
    writeFileSync(path.join(staging, 'contract.json'), JSON.stringify({ release: version, contract: contract.contract, features: contract.features, processor: target }))
    writeFileSync(path.join(staging, '.ok'), marker)
    // An incomplete folder, if there is one: a running file service would have completed it.
    rmSync(dir, { recursive: true, force: true })
    renameSync(staging, dir)
  } finally { rmSync(staging, { recursive: true, force: true }) }
  return { dir, already: false }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = process.argv[2]
  if (!app) { console.error('Usage: node scripts/installLocalRuntime.mjs <path to the .app>'); process.exit(1) }
  const version = execFileSync('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', path.join(app, 'Contents/Info.plist')], { encoding: 'utf8' }).trim()
  const { dir, already } = installRuntime({
    tarball: path.join(app, 'Contents/Resources', `runtime-host-${process.arch}.tgz`), version,
    target: `darwin-${process.arch}`, root: path.join(homedir(), BRAND.pinned.homeDirName, 'runtime'),
  })
  console.log(`[runtime] ${already ? 'already unpacked' : 'unpacked'}: ${dir}`)
}
