import { checkWorkspace, chatWrites } from './workspaceDiagnostics'
import { WORKSPACE_UPGRADED } from '../shared/ipc-channels'
import { sendToWindow } from './windowRegistry'
import { dialog } from 'electron'
import { version } from '../../package.json'
import { t } from '../shared/i18n'
import { parseLocator } from '../shared/runtimeLocator'
import { PROJECT_DIR } from '../shared/brandFolders'
import { isProjectTrusted } from './workspaceStateStore'
import { runtimes } from './runtime/runtimeManager'
import { withFileAccess } from './runtime/withFileAccess'
import { checkFormat, offerIgnoreUpgrade, portableIgnore, prepareWorkspaceFormat, readOptional } from './workspaceFormat'
import { CATE_GITIGNORE_CONTENT } from './projectStateGitignore'
import log from './logger'

async function chooseRules(root: string) {
  const message = t('main:workspaceFormat.git')
  const detail = t('main:workspaceFormat.detail', { root })
  const buttons = [t('main:workspaceFormat.adopt'), t('main:workspaceFormat.keep')]
  const options = { message, defaultId: 1, cancelId: 1, noLink: true }
  const first = await dialog.showMessageBox({ ...options, detail, buttons: [...buttons, t('main:workspaceFormat.review')] })
  if (first.response !== 2) return first.response === 0
  const review = await dialog.showMessageBox({ ...options, buttons, detail: CATE_GITIGNORE_CONTENT + '\n→\n' + portableIgnore })
  return review.response === 0
}

/** Run on the host that owns the files, never on a joining screen. */
export async function upgradeOnOpen(locator: string, scopeId: string, windowId?: number) {
  const { runtimeId, path } = parseLocator(locator)
  if (!path || !runtimes.has(runtimeId)) return
  const host = runtimes.resolve(runtimeId)
  if (!host.file || runtimes.journalConnection(runtimeId)?.joinedServer) return
  const runtime = withFileAccess(host, { scopeId })
  const files = runtime.file
  if (!isProjectTrusted(locator)) {
    checkFormat(await readOptional(files, path + '/' + PROJECT_DIR + '/format.json'))
    return 'deferred' as const
  }
  const changed = await prepareWorkspaceFormat({
    ...files, canonical: file => runtime.validatePathStrict(file, undefined, scopeId),
  }, path, version)
  if (changed) {
    log.info('Workspace upgraded to format %s: %s', changed.version, locator)
  }
  const result = await chatWrites.run(locator, () => checkWorkspace(runtime, path, scopeId, locator, windowId !== undefined))
    .catch(error => { log.warn('Could not check workspace references', error); return undefined })
  if (windowId !== undefined && (changed || result?.report.notify)) {
    sendToWindow(windowId, WORKSPACE_UPGRADED, {
      ...changed, workspaceId: scopeId, name: result?.report.name,
      issues: result?.issues ?? [], findings: result?.report.notify ? result.report.findings.filter(f => f.kind !== 'worktree') : [],
    })
  }
  void offerIgnoreUpgrade(files, path, async () => {
    if (!await runtime.vcs.worktreeStatus(path, { scopeId })) return undefined
    return chooseRules(locator)
  }).catch(error => log.warn('Could not offer workspace Git rules', error))
}
