// Write both browser cookie jars to disk before the app quits.
//
// Chromium keeps cookie changes in memory and writes them out every ~30 seconds.
// The quit ends in a hard exit (shutdown.ts, reallyExit), which skips Chromium's
// own final write, so a login made shortly before quitting was lost on restart.
// Flushing both jars here, during the bounded pre-quit cleanup, keeps it.

import { session } from 'electron'
import log from './logger'
import { BROWSER_PARTITION, RESEARCH_PARTITION } from '../shared/browserPartition'
import { remoteBrowserStores } from './browserRoute'

const JARS = [BROWSER_PARTITION, RESEARCH_PARTITION]

/** Flush cookies and web storage of both browser jars. Never rejects; resolves
 *  after `timeoutMs` at the latest, so a stuck store can't hold up the quit. */
export async function flushBrowserSessions(timeoutMs: number): Promise<void> {
  // Remote servers' stores opened this run keep their sign-ins too (phase 23 REQ-016 AC2).
  const flushes = [...JARS, ...remoteBrowserStores()].map(async (partition) => {
    const jar = session.fromPartition(partition)
    try {
      jar.flushStorageData()
      await jar.cookies.flushStore()
    } catch (error) {
      log.warn('Could not write browser jar %s before quit: %O', partition, error)
    }
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const bound = new Promise<'timeout'>(resolve => { timer = setTimeout(() => resolve('timeout'), timeoutMs) })
  const result = await Promise.race([Promise.all(flushes), bound])
  clearTimeout(timer)
  if (result === 'timeout') log.warn('Writing the browser jars before quit timed out after %dms', timeoutMs)
}
