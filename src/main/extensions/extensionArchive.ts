// The archive has only regular files. It cannot express links, ownership, modes or device entries.
import { gzipSync, gunzipSync } from 'node:zlib'

import { BRAND } from '../../shared/brand'

export const archiveSuffix = BRAND.pinned.addonPrefix + 'extension'
export const limits = { compressed: 64 << 20, expanded: 128 << 20, count: 10_000, path: 1024 }
export type ArchiveFile = [string, Uint8Array]
export type ArchiveJob = { action: 'pack'; files: ArchiveFile[] } | { action: 'unpack'; bytes: Uint8Array }
export type ArchiveError = 'invalid' | 'portable' | 'limit' | 'unsupported'
export class ArchiveFailure extends Error {
  constructor(reason: ArchiveError, readonly file = '') { super(reason) }
}
function fail(reason: ArchiveError, file?: string): never { throw new ArchiveFailure(reason, file) }

// Development files that hold no secrets. Any other dotfile, such as .env, stops the transfer.
const DOTFILES = /^\.(keep|gitkeep|gitignore|gitattributes|npmignore|editorconfig|nvmrc|node-version|(prettier|eslint)(ignore|rc(\.(json|ya?ml|js|cjs|mjs))?))$/

function checkFiles(files: ArchiveFile[], max: typeof limits) {
  if (!files.length) fail('invalid')
  if (files.length > max.count) fail('limit')
  const paths = new Map<string, string>()
  for (const [name, bytes] of files) {
    if (Buffer.byteLength(name) > max.path) fail('limit')
    const parts = name.split('/')
    if (parts.length > 64 || /[\\:\p{Cc}\p{Cs}]/u.test(name)) fail('invalid')
    let prefix = ''
    for (const [i, part] of parts.entries()) {
      if (!part || part === '.' || part === '..' || Buffer.byteLength(part) > 255) fail('invalid')
      const directory = i < parts.length - 1
      const allowed = !directory && DOTFILES.test(part)
      if (!allowed && part.startsWith('.') && (parts[0] !== 'node_modules' || /^\.(env|npmrc|git|ssh)\b/i.test(part))) fail('portable', name)
      if (i && parts[0] !== 'node_modules' && part === 'node_modules') fail('invalid')
      prefix += '/' + part
      const key = prefix.normalize('NFC').toLowerCase()
      const previous = paths.get(key)
      if (previous && (!directory || previous !== prefix + '/')) fail('invalid')
      paths.set(key, directory ? prefix + '/' : prefix)
    }
    const magic = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, 4)).toString('hex')
    if (/\.(node|dll|dylib|exe|so(?:\.\d+)*)$/i.test(name) ||
      ['7f454c46', 'cffaedfe', 'cefaedfe', 'feedfacf', 'feedface', 'cafebabe'].includes(magic)) fail('portable', name)
  }
}

export function pack(files: ArchiveFile[]) {
  checkFiles(files, limits)
  const json = JSON.stringify({ format: archiveSuffix, version: 1,
    files: files.map(([name, bytes]) => [name, Buffer.from(bytes).toString('base64')]) })
  if (Buffer.byteLength(json) > limits.expanded) fail('limit')
  const result = gzipSync(json)
  if (result.length > limits.compressed) fail('limit')
  return result
}

export function decode(bytes: Uint8Array, max = limits): ArchiveFile[] {
  if (bytes.length > max.compressed) fail('limit')
  let doc
  try {
    const plain = gunzipSync(bytes, { maxOutputLength: max.expanded })
    doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain))
  } catch (error) {
    fail((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE' ? 'limit' : 'invalid')
  }
  if (doc?.format !== archiveSuffix || !Array.isArray(doc.files)) fail('invalid')
  if (doc.version !== 1) fail('unsupported')
  if (doc.files.length > max.count) fail('limit')
  const files: ArchiveFile[] = []
  for (const pair of doc.files) {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || typeof pair[1] !== 'string') fail('invalid')
    const data = Buffer.from(pair[1], 'base64')
    if (data.toString('base64') !== pair[1]) fail('invalid')
    files.push([pair[0], data])
  }
  checkFiles(files, max)
  return files
}
