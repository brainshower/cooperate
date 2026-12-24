import type { CardComment } from '../../shared/boards'
import { BoardError } from './errors'

/** Match the expected identity before trusting a position, including shared timestamps. */
export function commentRemovalIndex(comments: CardComment[], index: number, timestamp?: string, author?: string, text?: string): number {
  const matches = (comment: CardComment) => timestamp !== undefined && comment.timestamp === timestamp
    && (author === undefined || comment.author === author) && (text === undefined || comment.text === text)
  if (!comments[index] || !matches(comments[index])) {
    throw new BoardError('stale-comment', { key: 'boards:errors.comment.changed' })
  }
  if (comments.filter(matches).length !== 1) {
    throw new BoardError('stale-comment', { key: 'boards:errors.comment.ambiguous' })
  }
  return index
}
