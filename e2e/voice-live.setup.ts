// Playwright global setup. A live voice run (CATE_LIVE_VOICE=1) counts every
// provider request into ONE ledger for the whole gate command (REQ-009 c3):
// it is made here, once, before any worker starts, and every worker — a
// replacement after a failure included — inherits it through the environment.
import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export default function voiceLiveLedger(): void {
  if (process.env.CATE_LIVE_VOICE !== '1' || process.env.CATE_LIVE_VOICE_LEDGER) return
  process.env.CATE_LIVE_VOICE_LEDGER = path.join(mkdtempSync(path.join(os.tmpdir(), 'voice-live-')), 'ledger.jsonl')
}
