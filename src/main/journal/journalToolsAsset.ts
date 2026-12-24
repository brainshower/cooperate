import script from '../../../scripts/harness-journal.mjs?raw'
import sh from '../../../scripts/harness-journal-launcher.sh?raw'
import cmd from '../../../scripts/harness-journal-launcher.cmd?raw'
import { SCHEMA_VERSION } from './kinds'
import type { JournalToolAssets } from './journalTools'

export const journalToolsAsset: JournalToolAssets = { script, sh, cmd, schemaVersion: SCHEMA_VERSION, executable: process.execPath }
