import fs from 'node:fs/promises'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { createInterruptStore, type InterruptStore } from '../interrupts/interruptStore'
import { commentKey, generatedCommentIndexes, reconcileCommentReplies, replyCandidates } from './commentReplies'
import { markRead } from './readMark'
import type { CardComment } from '../../shared/boards'
import { makeTestTemp } from '../../test/testTempFolder'

const human = 'human:one'
const actor = { id: 'agent:one', displayName: 'Ada', kind: 'agent' as const, color: '#123456' }
const comment = (author: string, text: string): CardComment => ({ author, text, timestamp: '2026-11-02T10:00:00Z' })
let folder: string, authority: InterruptStore
beforeEach(async () => { folder = makeTestTemp('replies-'); authority = createInterruptStore({ userData: folder }) })
afterEach(async () => { authority.dispose(); await fs.rm(folder, { force: true, recursive: true }) })
test('only the first agent comment after each human comment qualifies; generated and system comments do not consume it', () => {
  const comments = [comment(actor.id, 'Unsolicited'), comment(human, 'Question'), comment('system:cate', 'System'), comment(actor.id, 'Generated'), comment(actor.id, 'Answer'), comment(actor.id, 'More'), comment(human, 'Follow up'), comment(actor.id, 'Second answer')]
  expect(replyCandidates(comments, human, id => id === actor.id, new Set([3])).map(reply => reply.index)).toStrictEqual([4, 7])
})
test('tracks generated comment indexes through deletion without matching translated text', () => {
  const history = [
    { action: 'interrupt-raised', card: 'crd_111111' }, { action: 'comment-added', card: 'crd_111111', index: 2 },
    { action: 'comment-removed', card: 'crd_111111', index: 0 },
  ].map(event => ({ ts: 'now', actor: actor.id, ...event }))
  expect(generatedCommentIndexes(history as never, 'crd_111111')).toStrictEqual(new Set([1]))
})
for (const kind of ['board', 'map'] as const) {
  const id = kind === 'board' ? 'crd_111111' : 'nod_111111'
  const resourceId = `${kind}_111111`
  const options = (comments: CardComment[]) => ({ workspaceId: 'ws', kind, resourceId, folder, human, authority,
    actor: (id: string) => id === actor.id ? actor : undefined, load: async () => [{ id, comments }] })
  test(`${kind}: concurrent reconciliation deduplicates and dismissal survives restart`, async () => {
    const comments = [comment(human, 'Question'), comment(actor.id, 'Answer')]
    await Promise.all([reconcileCommentReplies(options(comments)), reconcileCommentReplies(options(comments))])
    const [record] = authority.listPending()
    expect(authority.list()).toHaveLength(1)
    expect(record).toMatchObject({ reason: 'comment-reply', blocking: false, tier: 'active', payload: { commentKey: commentKey(comments[1]) } })
    authority.markSeen(record.id)
    authority.dispose(); authority = createInterruptStore({ userData: folder })
    await reconcileCommentReplies(options(comments))
    expect(authority.list()).toHaveLength(1)
    expect(authority.get(record.id)).toMatchObject({ state: 'pending', seenAt: expect.any(Number) })
  })
  test(`${kind}: reading clears only covered replies and restart does not recreate read alerts`, async () => {
    const comments = [comment(human, 'Question'), comment(actor.id, 'Answer'), comment(human, 'Follow up'), comment(actor.id, 'Second answer')]
    await reconcileCommentReplies(options(comments))
    await markRead(folder, human, id, 1)
    await reconcileCommentReplies(options(comments))
    expect(authority.listPending()).toHaveLength(1)
    expect(authority.listPending()[0].payload).toMatchObject({ message: 'Second answer' })
    authority.dispose(); authority = createInterruptStore({ userData: folder })
    await reconcileCommentReplies(options(comments))
    expect(authority.listPending()).toHaveLength(1)
    await markRead(folder, human, id, 3)
    await reconcileCommentReplies(options(comments))
    expect(authority.listPending()).toHaveLength(0)
  })
  test(`${kind}: deleting a reply clears its alert without promoting the next agent comment`, async () => {
    const comments = [comment(human, 'Question'), comment(actor.id, 'Answer'), comment(actor.id, 'More')]
    await reconcileCommentReplies(options(comments))
    await reconcileCommentReplies(options([comments[0], comments[2]]))
    expect(authority.listPending()).toStrictEqual([])
    expect(authority.list()).toHaveLength(1)
  })
  test(`${kind}: already-read comments stay quiet and out-of-range stale marks do not hide replies`, async () => {
    const comments = [comment(human, 'Question'), comment(actor.id, 'Answer')]
    await markRead(folder, human, id, 1)
    await reconcileCommentReplies(options(comments))
    expect(authority.list()).toStrictEqual([])
    await markRead(folder, human, id, 20)
    await reconcileCommentReplies(options(comments))
    expect(authority.listPending()).toHaveLength(1)
  })
}
