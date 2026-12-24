// =============================================================================
// Pin the app data folder.
//
// Electron derives userData from the app name, so a display-name change would
// move it and existing users would start with empty settings. The folder name
// is a pinned brand fact instead (brand.json `pinned.userDataDirName`).
//
// Imported first by the main entry, so the path is fixed before any other
// module reads it. The dev / first-start / e2e overrides in index.ts build on
// the pinned path.
// =============================================================================

import { app } from 'electron'
import path from 'path'
import { BRAND } from '../shared/brand'

app.setPath('userData', path.join(app.getPath('appData'), BRAND.pinned.userDataDirName))
