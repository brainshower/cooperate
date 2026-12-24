import { homedir } from 'node:os'
import { localFlagReference } from './flagReference'
import { routeFlag } from './routeFlag'
import { servedCaptureCall } from './servedFlagKey'
import { joinedCaptureFor } from '../serve/joinedCapture'
import { isContextEnvelope } from '../../shared/contextCapture'
import { saveJournalFlag } from './captureRuntime'
import { app, dialog, ipcMain, shell, webContents, type WebContents } from 'electron'
import {
  CAPTURE_STATUS_CHANGED, CAPTURE_JOURNAL_REPORT, CAPTURE_GET, CAPTURE_PICK, CAPTURE_REVEAL,
  CAPTURE_FLAG, CAPTURE_SERVER, CAPTURE_STATS, CAPTURE_CLEAR
} from '../../shared/ipc-channels'
import { getSettingSync, setSettingsFromMain } from '../store'
import { listWorkspaces } from '../workspaceManager'
import { broadcastToAll, windowFromEvent } from '../windowRegistry'
import { getWindowPanels, subscribeWindowPanels } from '../windowPanels'
import { joinedPanelServer, panelJournal } from './registerPanelCapture'
import { associateJournalContents } from './crashCapture'
import { panelLoadEvents } from './panelLoadEvents'
import { recordChatReport } from './provenanceEvents'
import { journalReport } from './journalReport'
import { captureCollected, captureLastCleanup, captureStatistics, clearCaptureJournal, lagEvidence, onOptimizationCaptureStatus, optimizationCaptureStatus, recordJournalEvent } from './captureRuntime'
import { scriptOrigin } from './profileSummary'
import { workCounts } from './workCounters'
import { noteWindowHeap } from './processSampling'
import { journalFolderNotes, journalFolderWritable, suggestedJournalFolder } from './folderChecks'
import { testCanWriteJournal } from './testRunGate'
import { CAPTURE_SERVER_METHODS, type CaptureFolderResult, type CaptureOverview } from '../../shared/optimizationCapture'

export function registerJournalHandlers(): void {
  onOptimizationCaptureStatus(() => broadcastToAll(CAPTURE_STATUS_CHANGED, optimizationCaptureStatus()))
  type PanelReport = { windowId: number; workspaceId: string; panelId: string; report: unknown; at: number; guest?: WebContents }
  const pending: PanelReport[] = []
  function capturePanelReport(entry: PanelReport): boolean {
    const { windowId, workspaceId, panelId, report, at, guest } = entry
    const panel = getWindowPanels().find(row => row.ownerWindowId === windowId && row.workspaceId === workspaceId && row.panelId === panelId)
    if (!panel) return false
    if (guest) {
      if (!guest.isDestroyed() && (panel.type === 'extension' || panel.type === 'artifact')) {
        associateJournalContents(guest, () => ({ ws: workspaceId, panel: panelId, windowId }))
      }
    } else if (optimizationCaptureStatus() !== 'off') {
      for (const input of panelLoadEvents(panel, report, new Date(at).toISOString(), panelJournal.spanFor(workspaceId, panelId), joinedPanelServer(workspaceId))) {
        recordJournalEvent(input)
      }
    }
    return true
  }

  subscribeWindowPanels(() => {
    const floor = Date.now() - 2_000
    for (const entry of pending.splice(0)) {
      if (entry.at >= floor && !capturePanelReport(entry)) pending.push(entry)
    }
  })

  ipcMain.on(CAPTURE_JOURNAL_REPORT, (event, packet: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) return
    const owner = windowFromEvent(event)
    const input = journalReport(packet)
    if (!owner || !input) return
    if (input.kind === 'chat') {
      const joined = joinedCaptureFor(input.workspaceId)
      const recording = joined ? joined.call('chatReport', [input.report]) : recordChatReport(input.workspaceId, input.report)
      void recording.catch(() => {})
      return
    }
    if (input.kind === 'renderer-error') {
      recordJournalEvent(input.event)
      return
    }
    if (input.kind === 'slow-frames') {
      // The window's own slow frames (REQ-072): its scripts load from its own origin.
      if (optimizationCaptureStatus() !== 'off') void lagEvidence.windowFrames(owner.id, scriptOrigin(event.sender.getURL()), input.frames).catch(() => {})
      return
    }
    if (input.kind === 'work-counts') {
      // The window's renders and store updates over 10 seconds (REQ-073).
      workCounts.windowTotals(owner.id, input.counts)
      noteWindowHeap(owner.id, input.heapMb)
      return
    }
    const { workspaceId, panelId, report, at } = input
    let guest: WebContents | undefined
    if (report.kind === 'guest-attached') {
      const id = report.webContentsId
      if (typeof id !== 'number' || !Number.isSafeInteger(id)) return
      guest = webContents.fromId(id)
      if (!guest || guest.hostWebContents !== event.sender) return
    } else if (optimizationCaptureStatus() === 'off') return

    const entry = { windowId: owner.id, workspaceId, panelId, report, at, guest }
    if (capturePanelReport(entry)) return
    // A fast guest can report before its panel reaches the window registry.
    // Capture only after the registry confirms the sender owns that panel.
    if (pending.length === 64) pending.shift()
    pending.push(entry)
  })
  let checking: Promise<CaptureOverview['notes']> | undefined
  let checkedFolder: string | null = null

  ipcMain.handle(CAPTURE_GET, async (event): Promise<CaptureOverview | null> => {
    if (!windowFromEvent(event)) return null
    const settings = getSettingSync('optimizationCapture')
    const folder = settings.enabled ? settings.folder : null
    if (folder !== checkedFolder) {
      checkedFolder = folder
      checking = folder ? testCanWriteJournal(folder, app.getPath('userData'), process.env).then(allowed =>
        allowed ? journalFolderNotes(folder, homedir(), process.platform, listWorkspaces()) : []).catch(() => []) : undefined
    }
    return { settings, status: optimizationCaptureStatus(), notes: await checking ?? [],
      collected: captureCollected(), lastCleanup: captureLastCleanup() }
  })

  ipcMain.handle(CAPTURE_PICK, async (event): Promise<CaptureFolderResult> => {
    const parent = windowFromEvent(event)
    if (!parent) return 'cancelled'
    const settings = getSettingSync('optimizationCapture')
    const selected = await dialog.showOpenDialog(parent, {
      defaultPath: settings.folder ?? suggestedJournalFolder(homedir()),
      properties: ['openDirectory', 'createDirectory']
    })
    const folder = selected.filePaths[0]
    if (selected.canceled || !folder) return 'cancelled'
    if (!await testCanWriteJournal(folder, app.getPath('userData'), process.env) || !await journalFolderWritable(folder)) return 'unwritable'
    await setSettingsFromMain({ optimizationCapture: { ...settings, enabled: true, folder } })
    return 'selected'
  })

  ipcMain.handle(CAPTURE_REVEAL, async event => {
    const settings = getSettingSync('optimizationCapture')
    if (windowFromEvent(event) && optimizationCaptureStatus() === 'recording' && settings.folder) {
      await shell.openPath(settings.folder)
    }
  })

  ipcMain.handle(CAPTURE_FLAG, async (event, note: unknown, envelope: unknown, workspaceId?: string) => {
    if (event.senderFrame !== event.sender.mainFrame || !windowFromEvent(event) ||
        typeof note !== 'string' || !isContextEnvelope(envelope)) return 'failed'
    return routeFlag(note, envelope, {
      localEnabled: getSettingSync('optimizationCapture').enabled,
      localStatus: optimizationCaptureStatus(),
      serverId: workspaceId ? joinedPanelServer(workspaceId) : undefined,
      joined: joinedCaptureFor(workspaceId),
      localReference: async location => workspaceId ? localFlagReference(workspaceId, location) : {},
      write: context => saveJournalFlag(note, 'key', envelope, { ws: workspaceId, ...context }),
    })
  })
  ipcMain.handle(CAPTURE_SERVER, async (event, workspaceId: unknown, method: unknown, args: unknown) => {
    if (!windowFromEvent(event) || typeof workspaceId !== 'string' || typeof method !== 'string' ||
        !CAPTURE_SERVER_METHODS.some(allowed => allowed === method) || !Array.isArray(args)) return null
    // The window's own reads of its server's capture tell main whether the flag key is live there (REQ-037 AC10).
    return servedCaptureCall(event.sender.id, method, args, async () => await joinedCaptureFor(workspaceId)?.call(method, args) ?? null)
  })

  ipcMain.handle(CAPTURE_STATS, async event => windowFromEvent(event) ? captureStatistics() : null)
  ipcMain.handle(CAPTURE_CLEAR, async event => windowFromEvent(event) ? clearCaptureJournal() : [])
}
