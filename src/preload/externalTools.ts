import { ipcRenderer } from 'electron'
import {
  EXTERNAL_TOOLS_SCAN_IMPORTS, EXTERNAL_TOOLS_IMPORT, EXTERNAL_TOOLS_PROPOSALS, EXTERNAL_TOOLS_RESPOND_PROPOSAL, EXTERNAL_TOOLS_PROPOSALS_CHANGED,
  SETTINGS_ATTENTION_CHANGED, SETTINGS_ATTENTION_DISMISS, SETTINGS_ATTENTION_LIST,
  EXTERNAL_TOOLS_CHANGED, EXTERNAL_TOOLS_CLEAR_SECRET, EXTERNAL_TOOLS_GET, EXTERNAL_TOOLS_HEALTH,
  EXTERNAL_TOOLS_LIST, EXTERNAL_TOOLS_REMOVE, EXTERNAL_TOOLS_SAVE, EXTERNAL_TOOLS_SECRET_STATUS,
  EXTERNAL_TOOLS_SET_ENABLED, EXTERNAL_TOOLS_SET_SECRET, EXTERNAL_TOOLS_TEST, EXTERNAL_TOOLS_SIGN_IN,
  EXTERNAL_TOOLS_ADD_DRAFTS, EXTERNAL_TOOLS_SAVE_DRAFT, EXTERNAL_TOOLS_SET_ACTION, EXTERNAL_TOOLS_MOVE_ACTION,
  EXTERNAL_TOOLS_WORKSPACE_OFF, EXTERNAL_TOOLS_WORKSPACE_COUNT, EXTERNAL_TOOLS_SIGN_OUT, EXTERNAL_TOOLS_CANCEL_SIGN_IN, EXTERNAL_TOOLS_GALLERY_CONNECT, EXTERNAL_TOOLS_GOOGLE_SETUP,
} from '../shared/ipc-channels'
import type { ExternalToolsAPI } from '../shared/externalTools/types'

export const externalTools: ExternalToolsAPI = {
  list: () => ipcRenderer.invoke(EXTERNAL_TOOLS_LIST),
  get: id => ipcRenderer.invoke(EXTERNAL_TOOLS_GET, id),
  health: id => ipcRenderer.invoke(EXTERNAL_TOOLS_HEALTH, id),
  save: record => ipcRenderer.invoke(EXTERNAL_TOOLS_SAVE, record),
  remove: id => ipcRenderer.invoke(EXTERNAL_TOOLS_REMOVE, id),
  setEnabled: (id, enabled) => ipcRenderer.invoke(EXTERNAL_TOOLS_SET_ENABLED, id, enabled),
  test: (record, credentials, saved) => ipcRenderer.invoke(EXTERNAL_TOOLS_TEST, record, credentials, saved),
  setSecret: (id, field, value) => ipcRenderer.invoke(EXTERNAL_TOOLS_SET_SECRET, id, field, value),
  clearSecret: (id, field) => ipcRenderer.invoke(EXTERNAL_TOOLS_CLEAR_SECRET, id, field),
  secretStatus: id => ipcRenderer.invoke(EXTERNAL_TOOLS_SECRET_STATUS, id),
  signIn: id => ipcRenderer.invoke(EXTERNAL_TOOLS_SIGN_IN, id),
  signOut: id => ipcRenderer.invoke(EXTERNAL_TOOLS_SIGN_OUT, id),
  cancelSignIn: id => ipcRenderer.invoke(EXTERNAL_TOOLS_CANCEL_SIGN_IN, id),
  connectGallery: id => ipcRenderer.invoke(EXTERNAL_TOOLS_GALLERY_CONNECT, id),
  googleSetup: input => ipcRenderer.invoke(EXTERNAL_TOOLS_GOOGLE_SETUP, input),
  addDrafts: drafts => ipcRenderer.invoke(EXTERNAL_TOOLS_ADD_DRAFTS, drafts),
  saveDraft: (record, credentials, clear, existing) => ipcRenderer.invoke(EXTERNAL_TOOLS_SAVE_DRAFT, record, credentials, clear, existing),
  setAction: (id, action, setting) => ipcRenderer.invoke(EXTERNAL_TOOLS_SET_ACTION, id, action, setting),
  moveAction: (id, action, group) => ipcRenderer.invoke(EXTERNAL_TOOLS_MOVE_ACTION, id, action, group),
  setWorkspaceOff: (workspaceId, id, off) => ipcRenderer.invoke(EXTERNAL_TOOLS_WORKSPACE_OFF, workspaceId, id, off),
  workspaceOffCount: id => ipcRenderer.invoke(EXTERNAL_TOOLS_WORKSPACE_COUNT, id),
  scanImports: () => ipcRenderer.invoke(EXTERNAL_TOOLS_SCAN_IMPORTS),
  importTools: (scanId, selection) => ipcRenderer.invoke(EXTERNAL_TOOLS_IMPORT, scanId, selection),
  proposals: () => ipcRenderer.invoke(EXTERNAL_TOOLS_PROPOSALS),
  respondProposal: (id, response) => ipcRenderer.invoke(EXTERNAL_TOOLS_RESPOND_PROPOSAL, id, response),
  onProposalsChanged(listener) {
    const handle = (_event: Electron.IpcRendererEvent, items: Parameters<typeof listener>[0]) => listener(items)
    ipcRenderer.on(EXTERNAL_TOOLS_PROPOSALS_CHANGED, handle)
    return () => { ipcRenderer.removeListener(EXTERNAL_TOOLS_PROPOSALS_CHANGED, handle) }
  },
  attentionList: () => ipcRenderer.invoke(SETTINGS_ATTENTION_LIST),
  dismissAttention: id => ipcRenderer.invoke(SETTINGS_ATTENTION_DISMISS, id),
  onAttentionChanged(listener) {
    const handle = (_event: Electron.IpcRendererEvent, items: Parameters<typeof listener>[0]) => listener(items)
    ipcRenderer.on(SETTINGS_ATTENTION_CHANGED, handle)
    return () => { ipcRenderer.removeListener(SETTINGS_ATTENTION_CHANGED, handle) }
  },
  onChanged(listener) {
    const handle = () => listener()
    ipcRenderer.on(EXTERNAL_TOOLS_CHANGED, handle)
    return () => { ipcRenderer.removeListener(EXTERNAL_TOOLS_CHANGED, handle) }
  },
}
