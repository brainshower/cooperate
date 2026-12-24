import { EventEmitter } from 'node:events'
import { basename } from 'node:path'
import type { SourceIssue } from '../../shared/extensionData'
import { t } from '../../shared/i18n'
import { downloadingMessage, isDataless, placeholderProbe } from './datalessFile'
import { SourceError } from './fileSafety'

const waits = new Map<string, Promise<void>>()
const failed = new Set<string>()
/** 'change' (path): a wait for a placeholder started or ended, so its item's band can show it. */
export const placeholderEvents = new EventEmitter()
// One listener per open workspace.
placeholderEvents.setMaxListeners(0)
const announce = (path: string) => placeholderEvents.emit('change', path)

/**
 * A read or write of a cloud placeholder waits for it: the download starts, and the work carries
 * on by itself once the contents arrive. After the time limit it's refused with `unreadable` and
 * nothing is written. Every reader of the same file shares one wait. Not a placeholder: no wait.
 */
export function waitForDownload(path: string): Promise<void> {
  const current = waits.get(path)
  if (current) return current
  if (!isDataless(path)) { failed.delete(path); return Promise.resolve() }
  failed.delete(path)
  const probe = placeholderProbe()
  const wait = (async () => {
    const download = probe.startDownload(path)
    try {
      const deadline = Date.now() + probe.limitMs
      while (isDataless(path)) {
        if (Date.now() >= deadline) {
          failed.add(path)
          throw new SourceError('unreadable', { key: 'sources:placeholder.notDownloaded', params: { file: basename(path) } })
        }
        await new Promise(resolve => setTimeout(resolve, probe.pollMs))
      }
    } finally {
      download.stop()
      waits.delete(path)
      announce(path)
    }
  })()
  waits.set(path, wait)
  wait.catch(() => { /* Each caller gets the refusal from its own await. */ })
  announce(path)
  return wait
}

/** The band for a placeholder, without reading it: downloading (the download starts now, if no
 *  wait has), or the plain message once a wait ran out, until the next read or write tries again. */
export function placeholderIssue(path: string): SourceIssue | undefined {
  if (waits.has(path)) return { code: 'downloading', message: t(downloadingMessage(path).key, downloadingMessage(path).params) }
  if (!isDataless(path)) { failed.delete(path); return undefined }
  if (failed.has(path)) return { code: 'download-failed', message: t('sources:placeholder.notDownloaded', { file: basename(path) }) }
  void waitForDownload(path).catch(() => { /* Shown by the band. */ })
  return { code: 'downloading', message: t(downloadingMessage(path).key, downloadingMessage(path).params) }
}
