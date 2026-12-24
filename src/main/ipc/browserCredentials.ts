import { BrowserWindow, dialog, ipcMain } from 'electron'
import type { OpenDialogOptions } from 'electron'
import {
  BROWSER_CREDENTIAL_CLEAR,
  BROWSER_CREDENTIAL_FILL,
  BROWSER_CREDENTIAL_IMPORT,
  BROWSER_CREDENTIAL_IMPORT_FILE,
  BROWSER_CREDENTIAL_LIST,
  BROWSER_CREDENTIAL_PROFILES,
  BROWSER_CREDENTIAL_REMOVE,
  BROWSER_CREDENTIAL_SUGGESTIONS,
} from '../../shared/ipc-channels'
import {
  clearBrowserCredentials,
  getBrowserCredentials,
  getBrowserCredentialProfiles,
  getCredentialForFill,
  getCredentialSuggestions,
  importChromePasswordCsv,
  importChromePasswords,
  readChromePasswordCsv,
  readChromeProfilePasswords,
  removeBrowserCredential,
} from '../browser/browserCredentials'
import { joinedSignIns, joinedSignInImport, joinedSignInList, joinedSignInProfiles } from '../serve/joinedBrowserSignIns'
import { agentBrowserService } from '../browser/agentBrowser'
import { wrapHandler } from './handlerError'
import { t } from '../../shared/i18n'
import { tagErrors } from '../../shared/i18n/messageError'
import { resolveBrowserGuest } from './browserControl'

export function registerBrowserCredentialHandlers(): void {
  // With a joined workspace in front, each of these acts on its server's store, never this
  // computer's (Remote Works Like Local REQ-038 AC1, AC3): `joinedSignIns` says which.
  ipcMain.handle(
    BROWSER_CREDENTIAL_PROFILES,
    tagErrors(wrapHandler(`[${BROWSER_CREDENTIAL_PROFILES}]`, (_event, workspaceId?: string) => {
      const joined = joinedSignIns(workspaceId)
      return joined ? joinedSignInProfiles(joined, getBrowserCredentialProfiles) : getBrowserCredentialProfiles()
    })),
  )
  ipcMain.handle(
    BROWSER_CREDENTIAL_LIST,
    tagErrors(wrapHandler(`[${BROWSER_CREDENTIAL_LIST}]`, (_event, workspaceId?: string) => {
      const joined = joinedSignIns(workspaceId)
      return joined ? joinedSignInList(joined) : getBrowserCredentials()
    })),
  )
  ipcMain.handle(
    BROWSER_CREDENTIAL_IMPORT,
    tagErrors(wrapHandler(`[${BROWSER_CREDENTIAL_IMPORT}]`, async (_event, profileId: string, workspaceId?: string) => {
      const joined = joinedSignIns(workspaceId)
      // This computer's Chrome profile, kept on the server.
      return joined ? joinedSignInImport(joined, await readChromeProfilePasswords(profileId)) : importChromePasswords(profileId)
    })),
  )
  ipcMain.handle(
    BROWSER_CREDENTIAL_IMPORT_FILE,
    tagErrors(wrapHandler(`[${BROWSER_CREDENTIAL_IMPORT_FILE}]`, async (event, workspaceId?: string) => {
      const owner = BrowserWindow.fromWebContents(event.sender)
      const options: OpenDialogOptions = {
        title: t('main:browser.importPasswords.title'),
        properties: ['openFile'],
        filters: [{ name: t('main:browser.importPasswords.filterName'), extensions: ['csv'] }],
      }
      const result = owner
        ? await dialog.showOpenDialog(owner, options)
        : await dialog.showOpenDialog(options)
      if (result.canceled || !result.filePaths[0]) {
        return { canceled: true, imported: 0, skipped: 0, total: 0 }
      }
      const joined = joinedSignIns(workspaceId)
      return {
        canceled: false,
        ...joined
          ? await joinedSignInImport(joined, await readChromePasswordCsv(result.filePaths[0]))
          : await importChromePasswordCsv(result.filePaths[0]),
      }
    })),
  )
  ipcMain.handle(
    BROWSER_CREDENTIAL_REMOVE,
    tagErrors(wrapHandler(`[${BROWSER_CREDENTIAL_REMOVE}]`, async (_event, credentialId: string, workspaceId?: string) => {
      const joined = joinedSignIns(workspaceId)
      if (joined) await joined('remove', [credentialId])
      else await removeBrowserCredential(credentialId)
    })),
  )
  ipcMain.handle(
    BROWSER_CREDENTIAL_CLEAR,
    tagErrors(wrapHandler(`[${BROWSER_CREDENTIAL_CLEAR}]`, async (_event, workspaceId?: string) => {
      const joined = joinedSignIns(workspaceId)
      if (joined) await joined('clear', [])
      else await clearBrowserCredentials()
    })),
  )
  ipcMain.handle(
    BROWSER_CREDENTIAL_SUGGESTIONS,
    wrapHandler(`[${BROWSER_CREDENTIAL_SUGGESTIONS}]`, async (event, webContentsId: number, served?: { workspaceId?: unknown; panelId?: unknown }) => {
      // A joined workspace's page runs on its server: its store answers for the page there (AC2).
      const joined = typeof served?.panelId === 'string' ? joinedSignIns(typeof served.workspaceId === 'string' ? served.workspaceId : undefined) : null
      if (joined) {
        const suggestions = await joined('suggestions', [served!.panelId]).catch(() => [])
        return { suggestions: Array.isArray(suggestions) ? suggestions : [] }
      }
      const contents = resolveBrowserGuest(event, webContentsId)
      if (!contents) return { error: 'no-guest' }
      return { suggestions: await getCredentialSuggestions(contents.getURL()) }
    }),
  )
  ipcMain.handle(
    BROWSER_CREDENTIAL_FILL,
    wrapHandler(`[${BROWSER_CREDENTIAL_FILL}]`, async (
      event,
      request: { webContentsId: number; credentialId: string; targetId: string; workspaceId?: string; panelId?: string },
    ) => {
      const joined = typeof request.panelId === 'string' ? joinedSignIns(request.workspaceId) : null
      if (joined) {
        // Filled on the server, from its store: the password never comes here.
        try { return await joined('fill', [request.panelId, request.credentialId, request.targetId]) as { ok?: true; error?: string } } catch (error) {
          return { error: (error as { code?: unknown } | null)?.code === 'not-in-control' ? 'not-in-control' : 'credential-autofill-failed' }
        }
      }
      const contents = resolveBrowserGuest(event, request.webContentsId)
      if (!contents) return { error: 'no-guest' }
      const credential = await getCredentialForFill(request.credentialId, contents.getURL())
      if (!credential) return { error: 'credential-not-found' }
      return agentBrowserService.fillCredential(contents.id, request.targetId, credential)
    }),
  )
}
