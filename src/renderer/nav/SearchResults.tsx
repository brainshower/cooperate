// While Search has text, its results replace the sections: matching chats,
// then matching files and folders, then "Search workspace (⇧⌘F)", which
// searches the workspace for the same text.
import React, { forwardRef, useImperativeHandle, useMemo, useRef } from 'react'
import { MagnifyingGlass } from '@phosphor-icons/react'
import { useUIStore } from '../stores/uiStore'
import { useChatsStore } from '../stores/chatsStore'
import type { Chat } from '../../shared/types'
import { chatRows } from './chatRows'
import { getFileIcon } from '../sidebar/FileTreeNode'
import { openExplorerFiles } from '../sidebar/openExplorerFiles'
import { searchWorkspaceFor } from '../workspaceSearch/entryPoint'
import { shortcutKeysLabel } from '../../shared/i18n/labels'
import { useResolvedShortcuts } from '../stores/shortcutStore'
import { useT } from '../i18n'
import { ChatList, shownChats } from './ChatList'
import { useAgentOverviews } from '../stores/agentOverviewStore'
import { useFileNameSearch, type FileHit } from './fileNameSearch'
import { moveRowFocus } from './rowFocus'
import { useRovingRows } from './useRovingRows'

export interface SearchResultsHandle {
  /** Return in the search field: open the first result (a tab with ⌥). */
  openFirst: (asTab: boolean) => void
  /** ↓ in the search field: move into the results. */
  focusFirst: () => void
}

export function openFileHit(workspaceId: string, hit: FileHit, asTab: boolean): void {
  if (hit.isDirectory) {
    useUIStore.getState().revealInFileTree(hit.path)
    return
  }
  void openExplorerFiles(workspaceId, [hit.path], asTab ? 'tab' : 'auto')
}

const NO_CHATS: Chat[] = []
const extension = (name: string) => { const dot = name.lastIndexOf('.'); return dot > 0 ? name.slice(dot + 1) : '' }

export const SearchResults = forwardRef<SearchResultsHandle, { workspaceId: string; rootPath: string; query: string }>(
  function SearchResults({ workspaceId, rootPath, query }, ref) {
    const t = useT()
    const shortcuts = useResolvedShortcuts()
    const { files, searching } = useFileNameSearch(workspaceId, rootPath, query)
    const box = useRef<HTMLDivElement>(null)
    useRovingRows(box)
    const chats = useChatsStore(state => state.chatsByRoot[rootPath] ?? NO_CHATS)
    // Counted over the titles the rows show, so "No matches" agrees with the list.
    const overviewList = useAgentOverviews(workspaceId)
    const newConversation = t('voice:conversation.defaultTitle')
    const chatMatches = useMemo(() => {
      const shown = shownChats(chats, new Map(overviewList.map(overview => [overview.actor.id, overview])), workspaceId, newConversation)
      const rows = chatRows(shown, workspaceId, query)
      return rows.pinned.length + rows.recents.length
    }, [chats, overviewList, workspaceId, query, newConversation])
    const contents = () => searchWorkspaceFor(query.trim())

    useImperativeHandle(ref, () => ({
      openFirst: (asTab) => {
        const first = box.current?.querySelector<HTMLElement>('[data-nav-row]')
        if (!first) return
        if (first.hasAttribute('data-search-contents')) { contents(); return }
        first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: asTab, bubbles: true }))
      },
      focusFirst: () => box.current?.querySelector<HTMLElement>('[data-nav-row]')?.focus(),
    }))

    const label = (text: string) => (
      <div className="px-[18px] pb-[8px] pt-[18px] text-[10.5px] font-semibold uppercase tracking-[.08em] text-muted">{text}</div>
    )
    const rowClass = 'flex min-h-[30px] w-full min-w-0 items-center gap-[10px] rounded-[7px] px-[10px] py-[6px] text-left text-[13px] text-primary hover:bg-hover focus:outline-none focus-visible:bg-hover'

    return (
      <div ref={box} data-nav-search-results data-nav-rows className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-[10px]">
        <ChatList workspaceId={workspaceId} rootPath={rootPath} query={query} searchMode />
        {files.length > 0 && (
          <div data-nav-search-group="files">
            {label(t('workspace:sidebar.nav.sections.files'))}
            <div className="flex flex-col px-[8px]">
              {files.map(hit => {
                const icon = getFileIcon(extension(hit.name), hit.isDirectory, false)
                return (
                  <button
                    key={hit.path}
                    type="button"
                    data-nav-row
                    data-search-file={hit.path}
                    title={hit.path}
                    className={rowClass}
                    onClick={(event) => openFileHit(workspaceId, hit, event.altKey)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') { event.preventDefault(); openFileHit(workspaceId, hit, event.altKey); return }
                      moveRowFocus(event)
                    }}
                  >
                    <span aria-hidden className="flex w-[14px] flex-none justify-center" style={{ color: icon.color }}>{icon.icon}</span>
                    <span className="min-w-0 flex-none truncate">{hit.name}</span>
                    {hit.folder && <span className="min-w-0 flex-1 truncate text-[11.5px] text-muted">{hit.folder}</span>}
                  </button>
                )
              })}
            </div>
          </div>
        )}
        {!searching && chatMatches === 0 && files.length === 0 && (
          <div data-nav-chats-empty className="px-[18px] py-[10px] text-[13px] text-muted">{t('workspace:sidebar.nav.noMatches')}</div>
        )}
        {searching && files.length === 0 && <div aria-live="polite" className="sr-only">{t('workspace:sidebar.nav.searchingFiles')}</div>}
        {rootPath && (
          <div className="mt-[10px] border-t border-subtle px-[8px] pt-[8px]">
            <button
              type="button"
              data-nav-row
              data-search-contents
              className={`${rowClass} text-secondary`}
              onClick={contents}
              onKeyDown={(event) => {
                if (event.key === 'Enter') { event.preventDefault(); contents(); return }
                moveRowFocus(event)
              }}
            >
              <MagnifyingGlass size={13} className="flex-none" />
              <span className="min-w-0 flex-1 truncate">{t('workspace:sidebar.nav.searchContents')}</span>
              <span className="flex-none text-[11px] text-muted">{shortcutKeysLabel(shortcuts.toggleSearch)}</span>
            </button>
          </div>
        )}
      </div>
    )
  },
)
