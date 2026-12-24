// How a chat search result is shown: the chat icon Agent windows use, in the
// agent colour; where the chat is (its parent chat for a worker) and when it was
// last active; and who said the matching part, and when.
import React from 'react'
import { LockSimple } from '@phosphor-icons/react'
import { PANEL_ICONS } from '../panels/panelIcons'
import type { WorkspaceSearchChat } from '../../shared/workspaceSearch'
import type { AppTFunction } from '../../shared/i18n'
import { commentDate } from './itemDisplay'

/** The `data-item-kind` a chat row carries, beside board and map kinds. */
export const CHAT_ROW_KIND = 'chat'

export function ChatIcon({ size = 14 }: { size?: number }): React.JSX.Element {
  const Icon = PANEL_ICONS.cateAgent
  return <Icon size={size} aria-hidden="true" data-item-icon="chat" style={{ color: 'rgb(var(--agent-rgb))' }} />
}

/** The lock a private chat shows after its title. */
export function PrivateLock({ label }: { label: string }): React.JSX.Element {
  return <LockSimple size={12} className="shrink-0 text-muted" aria-label={label} data-chat-private />
}

/** `2 Nov`, or `Parent chat › 2 Nov` for a worker. */
export function chatLocation(chat: WorkspaceSearchChat): string {
  const date = chat.lastAt ? commentDate(chat.lastAt) : ''
  return chat.parent ? [chat.parent.title, date].filter(Boolean).join(' › ') : date
}

/** Who said the matching part, and when: `You · 31 Oct`, `Pi · 31 Oct`,
 *  `Web result · 31 Oct`; `Title` for a title match. */
export function chatPartLabel(chat: WorkspaceSearchChat, t: AppTFunction): string {
  if (chat.part === 'title') return t('workspace:search.chat.title')
  const author = chat.part === 'user' ? t('workspace:search.chat.you') : chat.part === 'pageRead' ? t('workspace:search.chat.pageRead') : chat.part === 'webResult' ? t('workspace:search.chat.webResult') : chat.author ?? 'Pi'
  return chat.at ? t('workspace:search.chat.said', { author, date: commentDate(chat.at) }) : author
}

/** A web result's text is `Title https://address`: split it to show the address muted. */
export function splitWebResult(text: string): { title: string; url?: string } {
  const at = text.search(/\s(https?:\/\/\S+)\s*$/)
  return at < 0 ? { title: text } : { title: text.slice(0, at), url: text.slice(at + 1).trim() }
}

/** What a chat hit shows as its snippet: the chat's first message for a title
 *  match; otherwise the matching text. */
export function chatSnippet(chat: WorkspaceSearchChat, snippet: string): string {
  return chat.part === 'title' && chat.firstMessage ? chat.firstMessage : snippet
}
