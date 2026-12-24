import { app } from 'electron'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import type { CaptureOverview } from '../../shared/optimizationCapture'
import { isContextEnvelope } from '../../shared/contextCapture'
import { getSettingSync, setSettingsFromMain, subscribeSettingsChanged } from '../store'
import { listWorkspaces } from '../workspaceManager'
import {
  captureCollected, captureLastCleanup, captureStatistics, clearCaptureJournal, onOptimizationCaptureStatus,
  optimizationCaptureStatus, saveJournalFlag
} from '../journal/captureRuntime'
import { journalFolderNotes, journalFolderWritable } from '../journal/folderChecks'
import { testCanWriteJournal } from '../journal/testRunGate'
import { MessageError } from '../../shared/i18n/messageError'
import { missingFile } from '../journal/journalFiles'
import { flagLocation, localFlagReference, validFlagLocation } from '../journal/flagReference'

import { isChatReport } from '../../shared/optimizationCapture'
import { recordChatReport } from '../journal/provenanceEvents'

export const SERVE_CAPTURE_EVENT = 'serve:capture'

export async function captureOnThisComputer(): Promise<CaptureOverview> {
  const settings = getSettingSync('optimizationCapture')
  const folder = settings.enabled ? settings.folder : null
  const notes = folder && await testCanWriteJournal(folder, app.getPath('userData'), process.env)
    ? await folderNotes(folder)
    : []
  const shownFolder = settings.folder && displayFolder(settings.folder, homedir())
  return {
    settings: { ...settings, folder: shownFolder }, status: optimizationCaptureStatus(),
    notes, collected: captureCollected(), lastCleanup: captureLastCleanup()
  }
}

export const servedCapture = {
  subscribe(listener: () => void) {
    const offStatus = onOptimizationCaptureStatus(listener)
    const offSettings = subscribeSettingsChanged(listener)
    return () => { offStatus(); offSettings() }
  },

  async call(method: string, args: unknown[], workspaceId: string): Promise<unknown> {
    switch (method) {
      case 'chatReport': return isChatReport(args[0]) ? recordChatReport(workspaceId, args[0]) : undefined
      case 'get': {
        const options = args[0]
        if (options && typeof options === 'object' && 'flagLocation' in options) {
          const location = validFlagLocation(options.flagLocation)
          return location ? await localFlagReference(workspaceId, location) : {}
        }
        return captureOnThisComputer()
      }
      case 'statistics': return captureStatistics()
      case 'clear': {
        const names = await clearCaptureJournal()
        return { notDeleted: { count: names.length, names } }
      }
      case 'flag': {
        const [note, envelope] = args
        if (typeof note !== 'string' || !isContextEnvelope(envelope)) return { outcome: 'failed' }
        if (optimizationCaptureStatus() !== 'recording') return { outcome: 'unavailable' }
        const reference = await localFlagReference(workspaceId, flagLocation(envelope))
        return { outcome: await saveJournalFlag(note, 'key', envelope, { ws: workspaceId, ...reference }) }
      }
      case 'checkFolder': {
        const folder = resolveFolder(args[0])
        const writable = folder !== undefined && await allowedFolder(folder)
        return { writable, notes: writable && folder ? await folderNotes(folder) : [] }
      }
      case 'set': {
        const patch = args[0]
        if (!patch || typeof patch !== 'object') break
        const change = patch as Record<string, unknown>
        const newFolder = typeof change.folder === 'string' ? resolveFolder(change.folder) : undefined
        if (typeof change.folder === 'string' && (!newFolder || !await allowedFolder(newFolder, { create: true }))) return { ok: false, code: 'unwritable' }
        const current = getSettingSync('optimizationCapture')
        const next = {
          ...current,
          folder: newFolder ?? current.folder,
          enabled: typeof change.enabled === 'boolean' ? change.enabled : current.enabled,
          retentionDays: typeof change.retentionDays === 'number' ? change.retentionDays : current.retentionDays,
          sizeCapBytes: typeof change.sizeCapBytes === 'number' ? change.sizeCapBytes : current.sizeCapBytes
        }
        if (next.enabled && !next.folder) return { ok: false, code: 'unwritable' }
        await setSettingsFromMain({ optimizationCapture: next })
        return { ok: true }
      }
    }
    throw new MessageError({ key: 'main:runtimeRpc.unknownMethod', params: { method } })
  }
}

function resolveFolder(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  if (value.startsWith('~/') || value === '~') return path.resolve(homedir(), value.slice(2))
  return path.isAbsolute(value) ? path.resolve(value) : undefined
}

async function allowedFolder(folder: string, { create = false } = {}) {
  if (!await testCanWriteJournal(folder, app.getPath('userData'), process.env)) return false
  if (await journalFolderWritable(folder)) return true
  if (!create) return false
  try { await mkdir(folder, { mode: 0o700 }) }
  catch (error) { if (missingFile(error) || (error as NodeJS.ErrnoException).code !== 'EEXIST') return false }
  return journalFolderWritable(folder)
}

function folderNotes(folder: string) {
  return journalFolderNotes(folder, homedir(), process.platform, listWorkspaces()).catch(() => [])
}

function displayFolder(folder: string, home: string) {
  const rel = path.relative(home, folder)
  if (rel === '') return '~'
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return folder
  return '~/' + rel.split(path.sep).join('/')
}
