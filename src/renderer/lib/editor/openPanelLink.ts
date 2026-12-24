// A link the user clicked in an extension panel (`cate.links.open`), opened as
// the user would open it: a web link in a new browser panel of their own (their
// sign-ins, not the agents' jar), a path the way the Markdown preview opens one
// (from the workspace root, then as written; `~` the home folder of the computer
// that holds the workspace; Markdown in preview, a folder in Files, an already
// open file brought into view). In-app `cooperate:` links are shown by main
// before they get here.

import { useAppStore } from '../../stores/appStore'
import { revealPanel } from '../workspace/panelReveal'
import { linkTargetPlacement } from '../../workspaceSearch/pinnedPlacement'
import { cooperateLinkTarget, expandHome } from '../../../shared/cooperateLinks'
import { markdownLinkAction } from './markdownLinks'
import { openMarkdownLinkTarget } from './openMarkdownLink'
import type { PanelPlacement } from '../../stores/appStore'

export type PanelLinkResult = { ok: true; panelId?: string } | { ok: false; code: 'bad-link' | 'not-found' | 'no-workspace' }

const NEW_TAB: PanelPlacement = { target: 'dock', zone: 'center' }

/** `from` is the extension panel the link was clicked in: a new panel opens beside it. */
export async function openPanelLink(workspaceId: string, href: unknown, from?: string): Promise<PanelLinkResult> {
  const target = cooperateLinkTarget(href)
  const store = useAppStore.getState()
  if (target.kind === 'show' && target.show.kind === 'chat') {
    const { openInAppLink } = await import('./inAppLink')
    return await openInAppLink(workspaceId, String(href), from) ? { ok: true } : { ok: false, code: 'not-found' }
  }
  if (target.kind === 'web') {
    const panelId = store.createBrowser(workspaceId, target.url, undefined, linkTargetPlacement(workspaceId, from, 'browser') ?? NEW_TAB)
    await revealPanel(workspaceId, panelId, { retry: true })
    return { ok: true, panelId }
  }
  if (target.kind !== 'path') return { ok: false, code: 'bad-link' }
  const rootPath = store.workspaces.find(workspace => workspace.id === workspaceId)?.rootPath
  if (!rootPath) return { ok: false, code: 'no-workspace' }
  let path = target.href
  if (path === '~' || path.startsWith('~/')) {
    // The workspace's computer: this Mac, or the remote one a remote workspace lives on.
    const home = await Promise.resolve(window.electronAPI.fsHomeDirectory(rootPath)).catch(() => undefined)
    if (typeof home !== 'string' || !home) return { ok: false, code: 'not-found' }
    path = expandHome(path, home)
  }
  // Resolved as if written in a file at the workspace root, so `docs/a.md` and
  // `/docs/a.md` both mean the workspace's docs folder.
  const action = markdownLinkAction(path, `${rootPath.replace(/\/+$/, '')}/link`, rootPath)
  if (action.kind !== 'file') return { ok: false, code: 'bad-link' }
  const opened = await openMarkdownLinkTarget(workspaceId, action.candidates, action.jump, undefined, from)
  return opened === 'opened' ? { ok: true } : { ok: false, code: 'not-found' }
}
