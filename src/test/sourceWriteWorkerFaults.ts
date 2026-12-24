// Tests only: the write worker (sourceWriteWorker.ts) with a fault at the first swap of one file,
// so a test can stop it just before that swap, just after it, or stall it there. The fault comes
// with the worker's data; it fires once, while `marker` doesn't exist yet.
import { workerData } from 'node:worker_threads'

type Fault = { at: 'before-swap' | 'after-swap' | 'stall-after-swap'; file: string; marker: string; ms?: number }
// Required, not imported: fs is patched before anything that uses it is loaded.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require('node:fs') as typeof import('node:fs')
const fault = (workerData as { fault?: Fault } | undefined)?.fault
if (fault) {
  const rename = fs.renameSync
  fs.renameSync = (from, to) => {
    if (String(to) !== fault.file || fs.existsSync(fault.marker)) return rename(from, to)
    // The marker says where the write stopped: after a swap, only once the swap is done, so a test
    // that sees it reads the swapped file.
    if (fault.at === 'before-swap') { fs.writeFileSync(fault.marker, fault.at); process.exit(1) }
    rename(from, to)
    fs.writeFileSync(fault.marker, fault.at)
    if (fault.at === 'after-swap') process.exit(1)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, fault.ms ?? 3_600_000)
  }
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
require('../main/sources/sourceWriteWorker')
