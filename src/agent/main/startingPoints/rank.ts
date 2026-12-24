import { t } from '../../../shared/i18n'
import { examples, type StartingPoint, type StartingItem as Item } from '../../../shared/startingPoints'
import type { Chat } from '../../../shared/types'

export type { Item }
const verbs = ['research', 'fix', 'trace', 'review', 'build', 'audit', 'compare', 'survey', 'summarise', 'capture'] as const
const task = new RegExp(String.raw`\s+and\s+(?=(?:${verbs.join('|')}|identify|how|act|draft|rank|show|put|turn|list)\b)`, 'i')

export function cut(text: string): string {
  const topic = text.split(/\s+→\s+|->|:\s|\s+[—–-]\s+|[([]/)[0].split(task)[0].trim()
  return topic.length >= 3 ? topic : text.trim()
}

export function latest(chats: Chat[], current?: string): Chat | undefined {
  return chats.filter(c => c.id !== current && c.lastMessageAt && !c.archivedAt && !c.quick && !c.attachedToPanelId &&
    !c.workerManaged && !c.workerIdentity && !c.voice).sort((a, b) => b.lastMessageAt! - a.lastMessageAt!)[0]
}

interface Sources {
  chat?: Chat
  near?: string[]
  items?: Item[]
  touched?: { ref: string; wrote: boolean }[]
}

export function rank({ chat, items = [], near = [], touched = [] }: Sources): StartingPoint[] {
  const points: StartingPoint[] = []
  const live = items.filter(i => !i.archived && !i.done)
  const byId = new Map(live.map(i => [i.id, i]))
  const beside = near.map(id => byId.get(id)).find(Boolean)
  function keep(item?: Item) {
    if (!item || item.kind === 'card') return
    points.push({ kind: item.kind, target: item.name, text: t(`agent:startingPoints.${item.kind}`, { name: item.name }) })
  }
  keep(beside)
  const goal = chat?.goal?.trim() ?? ''
  const [first, ...rest] = goal.split(/\s+/)
  const verb = verbs.find(v => v === first.toLowerCase())
  const topic = cut(rest.join(' '))
  if (goal) {
    const target = verb && topic ? topic : cut(goal)
    const text = t(`agent:startingPoints.${verb && topic ? verb : 'followUp'}`, { topic: target })
    points.push({ kind: 'chat', text, target, quoteChatId: chat?.id })
  }
  const card = live.find(i => i.progress && i.board && byId.has(i.board) && i.board !== beside?.id)
  const board = card?.board && byId.get(card.board)
  if (card && board) points.push({ kind: 'board', target: card.name, secondary: board.name,
    text: t('agent:startingPoints.finish', { card: card.name, board: board.name }) })

  let work: Item | undefined
  for (const { ref } of [...touched].reverse().sort((a, b) => Number(b.wrote) - Number(a.wrote))) {
    const found = byId.get(ref) ?? live.find(i => i.name === ref)
    const place = found?.board ? byId.get(found.board) : found
    if (place?.kind === 'board' || place?.kind === 'map') { work = place; break }
  }
  work ??= live.filter(i => i.kind === 'map' || i.kind === 'document').sort((a,b) => (b.changed ?? 0) - (a.changed ?? 0))[0]
  if (work && work !== beside && work !== board) keep(work)

  if (verb && verb !== 'fix' && verb !== 'build' && chat?.lastMessageAt && topic.length >= 3 && topic.split(/\s+/).length <= 8) {
    const date = new Date(chat.lastMessageAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })
    points.push({ kind: 'chat', target: topic, text: t('agent:startingPoints.question', { topic, date }) })
  }
  const fixed = examples()
  if (points.length) {
    const kinds = new Set(items.map(i => i.kind))
    fixed.sort((a,b) => Number(kinds.has(a.kind as Item['kind'])) - Number(kinds.has(b.kind as Item['kind'])))
  }
  return [...points.slice(0, 2), ...fixed].slice(0, 4)
}
