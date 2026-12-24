import { expect, test } from 'vitest'
import { contributors, type ContributorTag } from './contributors'
import { t } from './i18n'
import type { Actor } from './types'
test('T-U-020 owner, creator, invitations, assignments, replacement owners and workers form one tagged union', () => {
  const actors = ['human', 'owner', 'invited', 'assigned', 'replacement', 'worker', 'ended'].map(id => ({ id, displayName: id, kind: id === 'human' ? 'human' : 'agent', color: '#123456', createdAt: '', ...(id === 'worker' || id === 'ended' ? { parentActorId: 'owner' } : {}), ...(id === 'ended' ? { endedAt: 'today' } : {}) })) as Actor[]
  const input = { actors, owner: 'owner', creator: 'human', participants: ['invited', 'assigned', 'replacement', 'owner'], invited: ['invited'], worked: ['worker', 'ended', 'assigned'] }
  const rows = contributors(input)
  // Role tags are ids; the card shows them through the resources, read here the same way.
  const shown = (tags: ContributorTag[]) => tags.map(tag => tag.id === 'chain' ? tag.text : t(`context:owner.tags.${tag.id}`))
  expect(rows.map(row => [row.actor.id, shown(row.tags)])).toStrictEqual([['owner', ['owner']], ['human', []], ['invited', ['invited']], ['assigned', []], ['replacement', []], ['worker', ['owner › worker']], ['ended', ['owner › ended', 'finished']]])
  expect(contributors({ ...input, worked: [...input.worked, 'invited'] }).find(row => row.actor.id === 'invited')?.tags).toStrictEqual([])
})
