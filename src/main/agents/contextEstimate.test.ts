import { expect, test } from 'vitest'
import { estimateTokens } from '@earendil-works/pi-coding-agent'
import { estimateContextMessage } from './contextEstimate'
test('post-compaction estimate matches installed real Pi for every retained context message kind', () => {
  const messages = [
    { role: 'user', content: 'Some context' },
    { role: 'user', content: [{ type: 'text', text: 'Describe' }, { type: 'image', data: 'x' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Reply' }, { type: 'thinking', thinking: 'Think' }, { type: 'toolCall', name: 'read', arguments: { path: '/x' } }] },
    { role: 'toolResult', content: [{ type: 'text', text: 'A tool result' }] },
    { role: 'custom', content: 'Custom context' },
    { role: 'bashExecution', command: 'ls', output: 'alpha beta' },
    { role: 'branchSummary', summary: 'Branch summary' },
    { role: 'compactionSummary', summary: 'Summary after compaction' },
  ]
  for (const message of messages) expect(estimateContextMessage(message)).toBe(estimateTokens(message as Parameters<typeof estimateTokens>[0]))
})
