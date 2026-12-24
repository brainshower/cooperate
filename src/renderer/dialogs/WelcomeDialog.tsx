// =============================================================================
// WelcomeDialog — first-run welcome: title, tagline and Continue.
//
// Shown once per TELEMETRY_NOTICE_VERSION, in the main window, on a (plain)
// first-run canvas before the guided tour. Continue records the
// acknowledgement, which the tour and the post-update dialog wait for. Uses
// the app's surface tokens + radius (matching the ⌘K palette) and the blue
// accent, with a logo header.
// =============================================================================

import { useT } from '../i18n'
import { useState } from 'react'
import { useSettingsStore } from '../stores/settingsStore'
import { BrandWordmark } from '../ui/BrandLogo'
import log from '../lib/logger'
import headerImg from '../assets/welcome-header.jpg'
import { AnimatedDotGrid } from './AnimatedDotGrid'
import { TELEMETRY_NOTICE_VERSION } from '../../shared/types'

export function WelcomeDialog() {
  const t = useT()
  const acknowledgedVersion = useSettingsStore((s) => s.telemetryNoticeAcknowledgedVersion)
  const loaded = useSettingsStore((s) => s._loaded)

  const [saving, setSaving] = useState(false)
  const [exiting, setExiting] = useState(false)

  if (!loaded || acknowledgedVersion >= TELEMETRY_NOTICE_VERSION) return null

  const onContinue = (): void => {
    if (saving) return
    setSaving(true)
    setExiting(true)
    // Persist now (fire-and-forget; doesn't touch the local store gate that
    // keeps this dialog mounted).
    try {
      void window.electronAPI.acknowledgeTelemetryNotice()
    } catch (err) {
      log.warn('[telemetry] notice acknowledgement failed:', err)
    }
    // Let the fade-out play before flipping the local setting — that unmounts
    // this dialog and hands off to the tour (which fades in on its own), so the
    // transition is a soft dissolve rather than a harsh cut.
    window.setTimeout(() => {
      useSettingsStore.setState({ telemetryNoticeAcknowledgedVersion: TELEMETRY_NOTICE_VERSION })
    }, 320)
  }

  // Opaque themed fill — the welcome is a takeover screen, not a modal over the
  // app, so the UI behind is hidden. bg-canvas-bg uses the active theme's canvas
  // color (default/basic theme on first start, the user's theme later), overlaid
  // with the canvas dot grid animated as soft waves (AnimatedDotGrid).
  return (
    <div
      data-browser-occluder
      className={`fixed inset-0 z-[60] flex items-center justify-center bg-canvas-bg transition-opacity duration-300 ease-out ${exiting ? 'opacity-0' : 'opacity-100'}`}
    >
      <AnimatedDotGrid className="absolute inset-0 w-full h-full pointer-events-none" />
      <div role="dialog" aria-modal="true" aria-label={t('dialogs:welcome.title')} className={`relative z-10 w-[440px] max-w-[92vw] rounded-xl overflow-hidden border border-strong bg-surface-2/95 backdrop-blur-xl shadow-[0_24px_64px_rgba(0,0,0,0.55)] transition-all duration-300 ease-out ${exiting ? 'opacity-0 scale-[0.98] translate-y-1' : 'opacity-100 scale-100'}`}>
        {/* Moebius landscape header — slightly blurred and fading out, so it's
            only visible at the very top of the card. */}
        <img
          src={headerImg}
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-0 w-full h-[240px] object-cover select-none"
          style={{
            filter: 'blur(2.5px)',
            opacity: 0.85,
            transform: 'scale(1.06)',
            // Softer, more gradual fade-out with extra stops so there's no hard edge.
            WebkitMaskImage: 'linear-gradient(to bottom, rgba(0,0,0,0.9) 0%, rgba(0,0,0,0.72) 28%, rgba(0,0,0,0.42) 52%, rgba(0,0,0,0.16) 74%, transparent 100%)',
            maskImage: 'linear-gradient(to bottom, rgba(0,0,0,0.9) 0%, rgba(0,0,0,0.72) 28%, rgba(0,0,0,0.42) 52%, rgba(0,0,0,0.16) 74%, transparent 100%)',
          }}
        />

        {/* Header content over the image. */}
        <div className="relative flex flex-col items-center pt-9 pb-7">
          <div
            className="relative min-w-16 h-16 px-4 rounded-[18px] flex items-center justify-center"
            style={{
              // Subtle vertical bevel — lighter top, darker bottom.
              background: 'linear-gradient(180deg, #27272c 0%, #161619 100%)',
              boxShadow: '0 12px 30px rgba(0,0,0,0.5), inset 0 -1px 1px rgba(0,0,0,0.5)',
            }}
          >
            {/* macOS-style asymmetric highlight border: a 1px gradient ring that's
                brightest at the top-left and bottom-right corners and dimmer in
                between. The mask cuts out the centre so only the border shows. */}
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 rounded-[18px]"
              style={{
                padding: '1px',
                background:
                  'linear-gradient(135deg, rgba(255,255,255,0.6) 0%, rgba(255,255,255,0.02) 42%, rgba(255,255,255,0) 60%, rgba(255,255,255,0.48) 100%)',
                WebkitMask: 'linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0)',
                WebkitMaskComposite: 'xor',
                maskComposite: 'exclude',
              }}
            />
            <BrandWordmark className="relative h-11 text-white" />
          </div>
          <h2 className="mt-5 text-primary text-[22px] font-bold tracking-tight [text-shadow:0_2px_12px_rgba(0,0,0,0.5)]">{t('dialogs:welcome.title')}</h2>
          <p className="mt-1.5 px-10 text-center text-muted text-[12.5px] leading-relaxed">
            {t('dialogs:welcome.tagline')}
          </p>
        </div>

        {/* Content */}
        <div className="relative px-6 pb-6 flex flex-col gap-4">
          <button
            onClick={onContinue}
            disabled={saving}
            className="mt-1 h-10 rounded-lg contrast-fill blue-contrast-fill text-[13.5px] font-semibold transition-colors disabled:opacity-50"
          >
            {saving ? t('dialogs:welcome.saving') : t('dialogs:welcome.continue')}
          </button>
        </div>
      </div>
    </div>
  )
}
