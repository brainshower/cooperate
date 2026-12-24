// Test Plan: context-service §4.1.14
import { describe, expect, it, vi } from 'vitest'

vi.mock(import('../../lib/terminal/registryState'), () => ({ getEntry: () => undefined }))

import { contributeTerminal } from './terminal'

describe('terminal contributor (REQ-014)', () => {
  it('T-U-028 no selection → terminal(panelId, title); selection → selection leaf with text; missing instance → identity only', () => {
    const none = contributeTerminal('p-4', 'zsh — cate', { hasSelection: () => false, getSelection: () => '' })
    expect(none.levels).toStrictEqual([{ kind: 'terminal', id: 'p-4', label: 'zsh — cate', detail: { truncated: false } }])

    const selected = contributeTerminal('p-4', 'zsh — cate', { hasSelection: () => true, getSelection: () => 'ls -la\nREADME.md' })
    expect(selected.levels).toStrictEqual([
      { kind: 'terminal', id: 'p-4', label: 'zsh — cate' },
      { kind: 'selection', id: null, label: '(buffer selection)', detail: { truncated: false, text: 'ls -la\nREADME.md' } },
    ])

    const restored = contributeTerminal('p-4', 'Terminal', undefined)
    expect(restored.levels).toStrictEqual([{ kind: 'terminal', id: 'p-4', label: 'Terminal', detail: { truncated: false } }])
  })
})
