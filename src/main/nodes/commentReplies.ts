import { createHash } from 'node:crypto'
import type { CardComment, BoardHistoryEvent } from '../../shared/boards'
import type { Interrupt } from '../../shared/types'
import type { InterruptStore } from '../interrupts/interruptStore'
import { KeyedLock } from '../keyedLock'
import { readMarks } from './readMark'

const lock = new KeyedLock()
export function commentKey(comment: CardComment): string {
  return createHash('sha256').update(JSON.stringify([comment.author, comment.timestamp, comment.text])).digest('hex')
}
/** History identifies generated interrupt comments without relying on translated prose. */
export function generatedCommentIndexes(history: BoardHistoryEvent[], id: string): Set<number> {
  let indexes = new Set<number>()
  history.forEach((event, i) => {
    if (event.card !== id) return
    if (event.action === 'comment-added' && history[i - 1]?.action === 'interrupt-raised'
      && history[i - 1]?.card === id && typeof event.index === 'number') indexes.add(event.index)
    if (event.action === 'comment-removed' && typeof event.index === 'number') {
      const removed = event.index
      indexes = new Set([...indexes].filter(index => index !== removed).map(index => index > removed ? index - 1 : index))
    }
  })
  return indexes
}
export function replyCandidates(comments: CardComment[], human: string, isAgent: (id: string) => boolean, generated = new Set<number>()) {
  const replies: Array<{ index: number; comment: CardComment; replyToKey: string }> = []
  let awaiting: string | undefined
  comments.forEach((comment, index) => {
    if (generated.has(index) || comment.author.startsWith('system:')) return
    if (comment.author === human) awaiting = commentKey(comment)
    else if (awaiting && isAgent(comment.author)) {
      replies.push({ index, comment, replyToKey: awaiting }); awaiting = undefined
    }
  })
  return replies
}

/** Serialize reads and reconciliation per resource; never derive alerts from a stale broadcast. */
export async function reconcileCommentReplies(options: {
  workspaceId: string; kind: 'board' | 'map'; resourceId: string; folder: string; human: string
  authority: InterruptStore; actor: (id: string) => Interrupt['actor'] | undefined
  load: () => Promise<Array<{ id: string; comments: CardComment[]; generated?: Set<number> }>>
}): Promise<void> {
  const { workspaceId, kind, resourceId, authority } = options
  await lock.run(`${workspaceId}:${kind}:${resourceId}`, async () => {
    const nodes = await options.load()
    const marks = await readMarks(options.folder, options.human)
    const belongs = (record: Interrupt) => record.workspaceId === workspaceId && record.reason === 'comment-reply'
      && 'message' in record.payload && (kind === 'board' ? record.payload.boardId : record.payload.mapId) === resourceId
    const records = authority.list().filter(belongs)
    for (const record of records) {
      if (record.state !== 'pending' || !('message' in record.payload)) continue
      const payload = record.payload
      const node = nodes.find(node => node.id === (payload.cardId ?? payload.nodeId))
      const index = node?.comments.findIndex(comment => commentKey(comment) === payload.commentKey) ?? -1
      if (index < 0) authority.resolve(record.id, 'cancel')
      else if ((marks[node!.id] ?? -1) < node!.comments.length && (marks[node!.id] ?? -1) >= index) authority.resolve(record.id, 'accept')
    }
    for (const node of nodes) {
      const replies = replyCandidates(node.comments, options.human, id => options.actor(id)?.kind === 'agent', node.generated)
      for (const { index, comment, replyToKey } of replies) {
        if ((marks[node.id] ?? -1) < node.comments.length && (marks[node.id] ?? -1) >= index) continue
        const key = commentKey(comment)
        if (records.some(record => 'message' in record.payload
          && (record.payload.cardId ?? record.payload.nodeId) === node.id
          && (record.payload.commentKey === key || record.payload.replyToKey === replyToKey))) continue
        const actor = options.actor(comment.author)
        if (!actor) continue
        authority.create({ actor, workspaceId, source: 'system', reason: 'comment-reply',
          payload: { message: comment.text, commentKey: key, replyToKey,
            ...(kind === 'board' ? { boardId: resourceId, cardId: node.id } : { mapId: resourceId, nodeId: node.id }) },
          affordances: { cancel: true } })
      }
    }
  })
}

export function clearResourceReplies(authority: InterruptStore, workspaceId: string, kind: 'board' | 'map', resourceId: string): void {
  for (const record of authority.listAllPending()) {
    if (record.workspaceId === workspaceId && record.reason === 'comment-reply' && 'message' in record.payload
      && (kind === 'board' ? record.payload.boardId : record.payload.mapId) === resourceId) authority.resolve(record.id, 'cancel')
  }
}
