import './i18n'
import { t } from '../shared/i18n'
import { initPerfClient } from './lib/perf/perfClient'
import { openMapPanel, openBoardPanel } from './map/openMap'
import { drawAgentCommand, drawAgentOpen } from './lib/workspace/liveLayout'
import type { ArtifactOpenedPayload } from '../shared/artifacts'
import { openArtifactPanel } from './artifacts/openArtifact'
import { registerExtensionOpenRequests } from './extensions/openExtensionItem'
import { subscribeToInterruptState } from './interrupts/interruptStore'
import { followChatListChanges } from './stores/chatsStore'
import { startTranscriptChoiceSync } from './media/transcriptChoiceSync'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { IconContext } from '@phosphor-icons/react'
import log from './lib/logger'
import { mark } from './lib/perfMarks'
import { initRendererSentry, captureRendererException } from './lib/sentry'
import { installRendererErrorListeners } from './lib/rendererErrorListeners'
import { installSlowFrameReporting } from './lib/perf/slowFrameReporter'
import { installWorkCounts } from './lib/perf/workCounts'
import App from './App'
import { subscribeToOsNotificationClicks } from './lib/notifications/osNotifications'
import { installGestureLockWatchdog } from './lib/dom/gestureLockWatchdog'
import './styles/globals.css'
import '@xterm/xterm/css/xterm.css'

// Install capture listeners before gesture effects and the watchdog.
initPerfClient()

// Listen for OS notification clicks (focus the originating terminal).
subscribeToOsNotificationClicks()
subscribeToInterruptState()
startTranscriptChoiceSync()
// The agent's board, map and artifact opens are drawn as its work (they reach a joined screen in control).
window.electronAPI.onBoardOpen(drawAgentOpen(openBoardPanel))
followChatListChanges()
window.electronAPI.onMapOpen(drawAgentOpen(openMapPanel))
window.electronAPI.onArtifactOpen(drawAgentOpen((payload: ArtifactOpenedPayload) => openArtifactPanel(payload, true)))
registerExtensionOpenRequests(drawAgentCommand)

// Recovery net for a stranded `canvas-interacting` hold — see the module header.
// Every window (main and detached dock) gets one; it only ever fires on a leak.
installGestureLockWatchdog()

// Phase 0 perf marker — first executable statement in the renderer bundle.
mark('renderer-script-start')

// Wire Sentry before the global error listeners below so renderer errors are
// captured both by Sentry and by the local crash-report dialog flow.
initRendererSentry()

log.info('Renderer starting (window type=%s)', new URLSearchParams(window.location.search).get('type') ?? 'main')

installRendererErrorListeners(window, log, (message, stack) => window.electronAPI?.captureRendererError?.(message, stack))
// This window's slow frames go to the optimization journal while capture records (REQ-072).
installSlowFrameReporting(window.electronAPI)
// This window's renders and store updates, for storms of repeated work (REQ-073).
installWorkCounts(window.electronAPI)

class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    log.error('React render error:', error.message, errorInfo.componentStack)
    // React swallows render errors before they reach window.onerror, so capture
    // explicitly here — otherwise top-level render crashes never reach Sentry.
    captureRendererException(error, {
      componentStack: errorInfo.componentStack,
      source: 'RootErrorBoundary',
    })
  }
  render() {
    if (this.state.error) {
      return (
        <div style={{ color: 'red', padding: 20, fontFamily: 'monospace', whiteSpace: 'pre-wrap' }}>
          <h2>{t('canvas:renderError.title')}</h2>
          <p>{this.state.error.message}</p>
          <pre>{this.state.error.stack}</pre>
          <button
            onClick={() => window.location.reload()}
            style={{ marginTop: 16, padding: '8px 16px', cursor: 'pointer', background: '#333', color: '#fff', border: '1px solid #666', borderRadius: 4 }}
          >
            {t('canvas:renderError.reload')}
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {/* Default icon weight for all chrome (headers, panels, cards, dock
        toolbar, etc.). Icons that set an explicit `weight` prop
        (bold/fill/duotone) override this. */}
    <IconContext.Provider value={{ weight: 'regular' }}>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </IconContext.Provider>
  </React.StrictMode>
)
