import { describe, expect, it } from 'vitest'
import { ACCEPTED_KEY_FORMS, normalizeKeyName, sequenceForKey } from './terminalKeys'

describe('terminal_press key names (24c)', () => {
  it.each(['CTRL_C', 'Ctrl+C', 'ctrl-c', 'ctrl+c', 'ctrl c', 'Control-C', '^C', 'ctrl_c'])('%s is Ctrl+C', (key) => {
    expect(normalizeKeyName(key)).toBe('ctrl-c')
    expect(sequenceForKey(key)).toBe('\x03')
  })

  it.each([['Page_Up', '\x1b[5~'], ['page-down', '\x1b[6~'], ['ENTER', '\r'], ['Esc', '\x1b'], [' tab ', '\t']])('%s is a named key', (key, sequence) => {
    expect(sequenceForKey(key)).toBe(sequence)
  })

  it.each(['-', '_', '+', '', 'ctrl-1', 'ctrl-cc', 'shift-a', 'NotAKey', 'F13'])('%j is refused', (key) => {
    expect(sequenceForKey(key)).toBeNull()
  })

  it('the refusal’s list names every key and every chord spelling it accepts', () => {
    for (const name of ['enter', 'escape', 'pageup', 'up']) expect(ACCEPTED_KEY_FORMS).toContain(name)
    expect(ACCEPTED_KEY_FORMS).toStrictEqual(expect.arrayContaining(['ctrl-<letter>', 'Ctrl+<letter>', 'CTRL_<letter>', '^<letter>']))
    for (const name of ACCEPTED_KEY_FORMS.filter(form => !form.includes('<'))) expect(sequenceForKey(name)).not.toBeNull()
  })
})
