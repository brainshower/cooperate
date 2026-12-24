import { execFileSync, spawn } from 'node:child_process'
import { lstatSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import { englishT } from '../../shared/i18n'
import type { SourceMessage } from './fileSafety'

/** The native helper (src/native/source-file.m): in dist/ beside the bundle, or unpacked from the asar.
 *  The bundler may put this code in dist/main/chunks/ (it is shared with the parse worker). */
export function sourceFileBinary(): string {
  const here = basename(__dirname) === 'chunks' ? dirname(__dirname) : __dirname
  return basename(here) === 'sources'
    ? join(here, '../../../dist/native/source-file')
    : join(here, '../native/source-file').replace(/\.asar([/\\])/, '.asar.unpacked$1')
}

/** How a cloud placeholder is found and downloaded. Tests replace it. */
export interface PlaceholderProbe {
  /** True while the file is only a placeholder of a cloud service's file (macOS's dataless flag). */
  isDataless(path: string): boolean
  /** Asks the file's cloud service for its contents, without blocking; stop() gives up. */
  startDownload(path: string): { stop(): void }
  /** How long to wait for the contents, and how often to look. */
  limitMs: number
  pollMs: number
}

function nativeDataless(path: string): boolean {
  if (process.platform !== 'darwin') return false
  try {
    // A placeholder holds no data on disk; a file that does can't be one, so most files never
    // need the helper.
    const info = lstatSync(path)
    if (!info.isFile() || info.size === 0 || info.blocks > 0) return false
    return execFileSync(sourceFileBinary(), ['dataless', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) === 'dataless'
  } catch { return false }
}

/** Reading a placeholder makes any File Provider (iCloud Drive, Google Drive, OneDrive, Dropbox)
 *  download it. The helper reads it in its own process, so nothing here waits on the network. */
function nativeDownload(path: string) {
  if (process.platform !== 'darwin') return { stop() {} }
  const child = spawn(sourceFileBinary(), ['download', path], { stdio: 'ignore' })
  child.on('error', () => { /* Waiting carries on; the time limit ends it. */ })
  return { stop() { if (child.exitCode === null && !child.killed) child.kill() } }
}

const nativeProbe: PlaceholderProbe = { isDataless: nativeDataless, startDownload: nativeDownload, limitMs: 120_000, pollMs: 500 }
let probe: PlaceholderProbe = nativeProbe

export const placeholderProbe = () => probe
export const isDataless = (path: string) => probe.isDataless(path)

/** Tests only: replace parts of the probe; returns what puts the real one back. */
export function setPlaceholderProbe(replacement: Partial<PlaceholderProbe>) {
  probe = { ...nativeProbe, ...replacement }
  return () => { probe = nativeProbe }
}

type Service = 'icloud' | 'googleDrive' | 'oneDrive' | 'dropbox'

/** The cloud service a placeholder belongs to, from where macOS keeps that service's files. */
export function cloudService(path: string, home = homedir()): Service | undefined {
  if (path.startsWith(join(home, 'Library', 'Mobile Documents') + sep)) return 'icloud'
  const storage = join(home, 'Library', 'CloudStorage') + sep
  if (!path.startsWith(storage)) return undefined
  const folder = path.slice(storage.length).split(sep)[0]
  if (folder.startsWith('GoogleDrive-')) return 'googleDrive'
  if (folder.startsWith('OneDrive-')) return 'oneDrive'
  if (folder.startsWith('Dropbox')) return 'dropbox'
}

/** "<file> is still downloading from <service>…", or without the service when it isn't known. */
export function downloadingMessage(path: string): SourceMessage {
  const service = cloudService(path), file = basename(path)
  return service
    ? { key: 'sources:placeholder.downloadingFrom', params: { file, service: englishT(`sources:placeholder.services.${service}`) } }
    : { key: 'sources:placeholder.downloading', params: { file } }
}
