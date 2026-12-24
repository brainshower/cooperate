// =============================================================================
// Release host constants — used by the main process (runtimeArtifacts.ts) to
// resolve the per-target runtime tarball download URLs. Keep in sync with the
// `publish:` block in electron-builder.cjs.
// =============================================================================

import { BRAND } from '../shared/brand'

const services = BRAND.services as { updateFeedOwner?: string; updateFeedRepo?: string }

/** Where the release that hosts the runtime tarballs lives. Empty while the
 *  fork publishes none: then nothing is downloaded (see releaseUrl). */
export const GH_OWNER = services.updateFeedOwner ?? ''
export const GH_REPO = services.updateFeedRepo ?? ''

/** Release tag that hosts the runtime + pi tarballs for an app version. */
export function releaseTag(appVersion: string): string {
  return `v${appVersion}`
}
