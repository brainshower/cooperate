import { toolImporter, toolProposals } from './setupRuntime'
import { createToolAttention } from './attention'
import { ipcMain } from 'electron'
import {
  EXTERNAL_TOOLS_SCAN_IMPORTS, EXTERNAL_TOOLS_IMPORT, EXTERNAL_TOOLS_PROPOSALS, EXTERNAL_TOOLS_RESPOND_PROPOSAL, EXTERNAL_TOOLS_PROPOSALS_CHANGED,
  SETTINGS_ATTENTION_CHANGED, SETTINGS_ATTENTION_DISMISS, SETTINGS_ATTENTION_LIST,
  EXTERNAL_TOOLS_CHANGED, EXTERNAL_TOOLS_CLEAR_SECRET, EXTERNAL_TOOLS_GET, EXTERNAL_TOOLS_HEALTH,
  EXTERNAL_TOOLS_LIST, EXTERNAL_TOOLS_REMOVE, EXTERNAL_TOOLS_SAVE, EXTERNAL_TOOLS_SECRET_STATUS,
  EXTERNAL_TOOLS_SET_ENABLED, EXTERNAL_TOOLS_SET_SECRET, EXTERNAL_TOOLS_TEST, EXTERNAL_TOOLS_SIGN_IN,
  EXTERNAL_TOOLS_ADD_DRAFTS, EXTERNAL_TOOLS_SAVE_DRAFT, EXTERNAL_TOOLS_SET_ACTION, EXTERNAL_TOOLS_MOVE_ACTION,
  EXTERNAL_TOOLS_WORKSPACE_OFF, EXTERNAL_TOOLS_WORKSPACE_COUNT, EXTERNAL_TOOLS_SIGN_OUT, EXTERNAL_TOOLS_CANCEL_SIGN_IN, EXTERNAL_TOOLS_GALLERY_CONNECT, EXTERNAL_TOOLS_GOOGLE_SETUP,
} from '../../shared/ipc-channels'
import { tagErrors } from '../../shared/i18n/messageError'
import { broadcastToAll } from '../windowRegistry'
import { setWorkspaceToolOff, workspaceOffCount } from './workspaceTools'
import { externalToolHost } from './toolHost'
import { createGallerySetup, gallerySetup } from './gallerySetup'

export function registerExternalToolHandlers(host = externalToolHost, setup = host === externalToolHost ? gallerySetup : createGallerySetup(host)): void {
  ipcMain.handle(EXTERNAL_TOOLS_LIST, host.list)
  ipcMain.handle(EXTERNAL_TOOLS_GET, (_event, id) => host.get(id))
  ipcMain.handle(EXTERNAL_TOOLS_HEALTH, (_event, id) => host.inspectHealth(id))
  ipcMain.handle(EXTERNAL_TOOLS_SAVE, (_event, record) => tagErrors(host.save)(record))
  ipcMain.handle(EXTERNAL_TOOLS_REMOVE, (_event, id) => tagErrors(host.remove)(id))
  ipcMain.handle(EXTERNAL_TOOLS_SET_ENABLED, (_event, id, enabled) => tagErrors(host.setEnabled)(id, enabled))
  ipcMain.handle(EXTERNAL_TOOLS_TEST, (_event, record, credentials, saved) => tagErrors(setup.test)(record, credentials, saved))
  ipcMain.handle(EXTERNAL_TOOLS_SET_SECRET, (_event, id, field, value) => tagErrors(host.setSecret)(id, field, value))
  ipcMain.handle(EXTERNAL_TOOLS_CLEAR_SECRET, (_event, id, field) => tagErrors(host.clearSecret)(id, field))
  ipcMain.handle(EXTERNAL_TOOLS_SECRET_STATUS, (_event, id) => tagErrors(host.secretStatus)(id))
  ipcMain.handle(EXTERNAL_TOOLS_SIGN_IN, (_event, id) => tagErrors(setup.signIn)(id))
  ipcMain.handle(EXTERNAL_TOOLS_SIGN_OUT, (_event, id) => tagErrors(setup.signOut)(id))
  ipcMain.handle(EXTERNAL_TOOLS_CANCEL_SIGN_IN, (_event, id) => setup.cancelSignIn(id))
  ipcMain.handle(EXTERNAL_TOOLS_GALLERY_CONNECT, (_event, id) => tagErrors(setup.connectGallery)(id))
  ipcMain.handle(EXTERNAL_TOOLS_GOOGLE_SETUP, (_event, setupInput) => tagErrors(setup.googleSetup)(setupInput))
  ipcMain.handle(EXTERNAL_TOOLS_ADD_DRAFTS, (_event, drafts) => tagErrors(host.addDrafts)(drafts))
  ipcMain.handle(EXTERNAL_TOOLS_SAVE_DRAFT, (_event, record, fields, clear, existing) => tagErrors(host.saveDraft)(record, fields, clear, existing))
  ipcMain.handle(EXTERNAL_TOOLS_SET_ACTION, (_event, id, action, setting) => tagErrors(host.setAction)(id, action, setting))
  ipcMain.handle(EXTERNAL_TOOLS_MOVE_ACTION, (_event, id, action, group) => tagErrors(host.moveAction)(id, action, group))
  ipcMain.handle(EXTERNAL_TOOLS_WORKSPACE_OFF, (_event, workspaceId, id, off) => tagErrors(setWorkspaceToolOff)(workspaceId, id, off))
  ipcMain.handle(EXTERNAL_TOOLS_WORKSPACE_COUNT, (_event, id) => tagErrors(workspaceOffCount)(id))
  ipcMain.handle(EXTERNAL_TOOLS_SCAN_IMPORTS, () => tagErrors(toolImporter.scan)())
  ipcMain.handle(EXTERNAL_TOOLS_IMPORT, (_event, scanId, selection) => tagErrors(toolImporter.import)(scanId, selection))
  ipcMain.handle(EXTERNAL_TOOLS_PROPOSALS, toolProposals.list)
  ipcMain.handle(EXTERNAL_TOOLS_RESPOND_PROPOSAL, (_event, id, response) => tagErrors(toolProposals.respond)(id, response))
  toolProposals.subscribe(() => broadcastToAll(EXTERNAL_TOOLS_PROPOSALS_CHANGED, toolProposals.list()))
  const attention = createToolAttention(host)
  ipcMain.handle(SETTINGS_ATTENTION_LIST, async () => { await attention.refresh(); return attention.list() })
  ipcMain.handle(SETTINGS_ATTENTION_DISMISS, (_event, id) => tagErrors(attention.dismiss)(id))
  attention.subscribe(() => broadcastToAll(SETTINGS_ATTENTION_CHANGED, attention.list()))
  host.subscribe(() => {
    broadcastToAll(EXTERNAL_TOOLS_CHANGED)
    void attention.refresh().catch(() => {})
  })
}
