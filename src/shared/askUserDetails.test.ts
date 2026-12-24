import { describe, expect, it, test } from 'vitest'
import { askUserInterruptQuestions, readAskUserDetails } from './askUserDetails'

describe(askUserInterruptQuestions, () => {
  it('T-U-143 a question whose options all name an icon carries the icons beside the labels', () => {
    expect(askUserInterruptQuestions([{ question: 'Which icon?', options: [{ label: 'Note', icon: 'note-pencil' }, { label: 'Board', icon: ' kanban ' }] }]))
      .toStrictEqual([{ text: 'Which icon?', choices: ['Note', 'Board'], choiceIcons: ['note-pencil', 'kanban'] }])
  })

  it('T-U-144 one option without an icon leaves the icons out for the whole question; other questions are unchanged', () => {
    expect(askUserInterruptQuestions([
      { question: 'Which icon?', options: [{ label: 'Note', icon: 'note-pencil' }, { label: 'Board' }] },
      { question: 'Which icon?', options: [{ label: 'Note', icon: 'note-pencil' }, { label: 'Board', icon: '  ' }] },
      { question: 'Pick any', options: [{ label: 'A' }, { label: 'B' }], multiSelect: true },
      { question: 'Say more' },
      { question: 'Nothing to pick', options: [] },
    ])).toStrictEqual([
      { text: 'Which icon?', choices: ['Note', 'Board'] },
      { text: 'Which icon?', choices: ['Note', 'Board'] },
      { text: 'Pick any', choices: ['A', 'B'], multi: true },
      { text: 'Say more' },
      { text: 'Nothing to pick', choices: [] },
    ])
  })

  it('T-U-167 recommended choices come first with every choice\'s reason beside its label; an older "Recommended" description is the mark', () => {
    expect(askUserInterruptQuestions([{ question: 'Match by?', options: [{ label: 'Name', description: 'Four repeat.' }, { label: 'Email', description: 'Unique.', recommended: true }, { label: 'Phone' }] }]))
      .toStrictEqual([{ text: 'Match by?', choices: ['Email', 'Name', 'Phone'], choiceDetails: ['Unique.', 'Four repeat.', ''], choiceRecommended: [true, false, false] }])
    expect(askUserInterruptQuestions([{ question: 'Match by?', options: [{ label: 'Email', description: 'Recommended' }, { label: 'Name' }] }]))
      .toStrictEqual([{ text: 'Match by?', choices: ['Email', 'Name'], choiceRecommended: [true, false] }])
    expect(askUserInterruptQuestions([{ question: 'Which?', options: [{ label: 'A', description: 'One.' }, { label: 'B', description: 'Two.' }] }]))
      .toStrictEqual([{ text: 'Which?', choices: ['A', 'B'], choiceDetails: ['One.', 'Two.'] }])
  })

  it('T-U-167 one choice is recommended when one can be picked, several when several can, and the chat row keeps the same order', () => {
    const options = [{ label: 'A' }, { label: 'B', recommended: true, icon: 'x' }, { label: 'C', recommended: true }]
    expect(askUserInterruptQuestions([{ question: 'q', options }])[0]).toMatchObject({ choices: ['B', 'A', 'C'], choiceRecommended: [true, false, false] })
    expect(askUserInterruptQuestions([{ question: 'q', options, multiSelect: true }])[0]).toMatchObject({ choices: ['B', 'C', 'A'], choiceRecommended: [true, true, false] })
    expect(readAskUserDetails({ resolution: 'answer', questions: [{ question: 'q', options }] })?.questions[0].options).toStrictEqual([{ label: 'B', icon: 'x' }, { label: 'A' }, { label: 'C' }])
  })
})

test('AUX-quick-close-asking keeps the closed outcome of an ask cancelled by closing its chat', () => {
  expect(readAskUserDetails({ resolution: 'closed', questions: [{ question: 'Which?' }], answers: [] })?.resolution).toBe('closed')
})
