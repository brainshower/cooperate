// =============================================================================
// Release services — the update feed, usage analytics, crash reports and the
// post-update rating prompt — and the local-build flag.
//
// The services need addresses this fork runs itself. resources/brand/brand.json names
// none today (the upstream project's were removed, Requirements G2), so every
// build — dev, local and release — has them all off. Adding the fork's own
// addresses to the registry switches them back on for release builds.
//
// A local build (`npm run package:local`) is a packaged app built on this Mac
// for personal use; it never uses the services even when addresses exist.
// The flag is baked in at build time by electron.vite.config.ts from the
// LOCAL_BUILD env var that scripts/package.mjs sets. Outside a build (tests,
// type checks) the define is absent and the flag reads false.
// =============================================================================

import { BRAND } from './brand'

declare const __LOCAL_BUILD__: boolean | undefined

export const IS_LOCAL_BUILD: boolean =
  typeof __LOCAL_BUILD__ === 'boolean' ? __LOCAL_BUILD__ : false

/** The service addresses a registry may provide. All optional: none is set today. */
export interface ReleaseServiceAddresses {
  analyticsEndpoint?: string
  defaultSentryDsn?: string
  updateFeedOwner?: string
  updateFeedRepo?: string
  /** Shown in Settings → General → Privacy while the services are on. */
  privacyPolicyUrl?: string
}

// The registry holds only the keys it sets; read the rest as absent.
export const RELEASE_SERVICE_ADDRESSES: ReleaseServiceAddresses = BRAND.services as ReleaseServiceAddresses

/** True when the registry provides every address the release services need. */
export function hasReleaseServiceAddresses(services: ReleaseServiceAddresses): boolean {
  return Boolean(services.analyticsEndpoint && services.defaultSentryDsn && services.updateFeedOwner && services.updateFeedRepo)
}

/** Whether this build talks to the release services (update feed, analytics,
 *  crash reports, rating prompt). */
export const RELEASE_SERVICES_ENABLED: boolean =
  !IS_LOCAL_BUILD && hasReleaseServiceAddresses(RELEASE_SERVICE_ADDRESSES)
