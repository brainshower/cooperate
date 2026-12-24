import ReactMarkdown from 'react-markdown'
import type { MouseEvent } from 'react'
import { markdownConfig } from './markdown'
export type FollowLink = (url: string, event: MouseEvent<HTMLAnchorElement>) => void
export default function Markdown({ text, onLink }: { text: string; onLink?: FollowLink }) {
  return <ReactMarkdown {...markdownConfig} components={{ a: ({ href, children }) => {
    let host = ''
    try { host = new URL(href ?? '').host } catch { /* malformed links cannot navigate */ }
    return <a href={href} title={host} className="text-accent underline" onClick={event => { event.preventDefault(); event.stopPropagation(); if (href) onLink?.(href, event) }}>{children}</a>
  } }}>{text}</ReactMarkdown>
}
