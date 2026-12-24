import { bounded } from './telemetry'
import type { CDPSession } from 'playwright'
import { openSync, closeSync, writeSync, writeFileSync } from 'node:fs'
export async function snapshot(session: CDPSession, file: string, env: unknown, timeoutMs = 90_000) {
  const fd = openSync(file, 'w')
  let writeError: unknown
  const chunk = ({ chunk }: { chunk: string }) => { try { writeSync(fd, chunk) } catch (error) { writeError = error } }
  session.on('HeapProfiler.addHeapSnapshotChunk', chunk)
  try { await bounded(session.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false }), timeoutMs) }
  catch (error) {
    // Stop the protocol stream after a deadline; never share it with a later snapshot.
    session.off('HeapProfiler.addHeapSnapshotChunk', chunk)
    await bounded(session.detach()).catch(() => {})
    throw error
  }
  finally { session.off('HeapProfiler.addHeapSnapshotChunk', chunk); closeSync(fd) }
  if (writeError) throw writeError
  writeFileSync(`${file}.env.json`, JSON.stringify({ env, file }) + '\n')
  return file
}
