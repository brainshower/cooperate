// The app's one protocol.registerSchemesAsPrivileged call. Electron honours a
// single call, so every custom scheme the app serves is registered here, once,
// before app ready (Video Support REQ-002 AC1).
import { protocol } from 'electron'
import { ARTIFACT_FRAME_SCHEME_ENTRY } from './artifacts/artifactFrameProtocol'
import { MEDIA_SCHEME_ENTRY } from './media/mediaProtocol'

export const PRIVILEGED_SCHEMES: readonly Electron.CustomScheme[] = [ARTIFACT_FRAME_SCHEME_ENTRY, MEDIA_SCHEME_ENTRY]

/** Call once, before app ready. */
export function registerPrivilegedSchemes(): void {
  protocol.registerSchemesAsPrivileged([...PRIVILEGED_SCHEMES])
}
