import { expect, test } from 'vitest'
import { messageText } from '../../shared/i18n'
import { headerNotClosedProblem, skillProblem, unclosedHeaderLine } from './skillsProblems'
test('T-U-020 reports the last header key line', () => {
  expect(unclosedHeaderLine('---\nname: demo\ndescription: text\n\nbody')).toBe(
    3,
  )
  expect(
    skillProblem(
      { type: 'warning', message: 'description is required' },
      false,
      '---\nname: demo',
    ),
  ).toMatchObject({
    kind: 'header-not-closed',
    text: "The header block isn't closed — add `---` after line 2.",
  })
})
test.each([
  ['description is required', 'no-description', 'Missing a description.'],
  [
    'name contains invalid characters',
    'name-invalid',
    'Name should use only lowercase letters, digits and hyphens.',
  ],
  [
    'name must not start or end with a hyphen',
    'name-invalid',
    'Name should not start or end with a hyphen.',
  ],
  [
    'name must not contain consecutive hyphens',
    'name-invalid',
    'Name should not have two hyphens in a row.',
  ],
  [
    'name exceeds 64 characters (70)',
    'name-invalid',
    'Name is 70 characters; the limit is 64.',
  ],
  [
    'description exceeds 1024 characters (1100)',
    'description-too-long',
    'Description is 1100 characters; the limit is 1024.',
  ],
  ['Invalid YAML header', 'invalid-header', 'Invalid YAML header'],
  ['unknown diagnostic', 'other', 'unknown diagnostic'],
])(
  'T-U-024 T-U-025 T-U-027 maps %s with severity determined by loading',
  (message, kind, text) => {
    expect(skillProblem({ type: 'warning', message }, false)).toMatchObject({
      kind,
      text,
      severity: 'error',
      action: 'edit',
    })
    expect(skillProblem({ type: 'error', message }, true)?.severity).toBe(
      'warning',
    )
  },
)
test('T-U-026 T-U-028 collisions are not problems and invalid paths fail the check', () => {
  expect(
    skillProblem({ type: 'collision', message: 'collision' }, false),
  ).toBeNull()
  expect(() =>
    skillProblem(
      { type: 'error', message: 'skill path is not a markdown file' },
      false,
    ),
  ).toThrow('not a markdown')
})

test('T-U-020 stops before body keys and includes indented header continuations', () => {
  expect(
    unclosedHeaderLine(
      '---\nname: demo\ndescription: text\n\n# Title\n\nExample: run it\nNote: more\n',
    ),
  ).toBe(3)
  expect(
    unclosedHeaderLine(
      '---\nname: demo\ndescription: >\n  continued\n  again\n\nBody: text',
    ),
  ).toBe(5)
  expect(unclosedHeaderLine('---\nname: demo\n---')).toBeNull()
  expect(unclosedHeaderLine('name: demo')).toBeNull()
})

test.each([
  ['description is required', 'settings:ai.skills.problems.noDescription'],
  ['name contains invalid characters', 'settings:ai.skills.problems.nameCharacters'],
  ['name must not start or end with a hyphen', 'settings:ai.skills.problems.nameEdgeHyphen'],
  ['name must not contain consecutive hyphens', 'settings:ai.skills.problems.nameDoubleHyphen'],
  ['name exceeds 64 characters (70)', 'settings:ai.skills.problems.nameTooLong'],
  ['description exceeds 1024 characters (1100)', 'settings:ai.skills.problems.descriptionTooLong'],
])('sends %s as a message key whose text is the English beside it', (message, key) => {
  const problem = skillProblem({ type: 'warning', message }, false)!
  expect(problem.messageRef?.key).toBe(key)
  expect(messageText(problem.messageRef!)).toBe(problem.text)
})
test('sends no key for a sentence the skills check wrote', () => {
  expect(skillProblem({ type: 'warning', message: 'unknown diagnostic' }, false)?.messageRef).toBeUndefined()
})
test('finds an unclosed header from the content alone', () => {
  expect(headerNotClosedProblem('---\nname: demo\n---\nbody')).toBeNull()
  const problem = headerNotClosedProblem('---\nname: demo')!
  expect(problem).toMatchObject({ kind: 'header-not-closed', severity: 'error', action: 'edit' })
  expect(messageText(problem.messageRef!)).toBe("The header block isn't closed — add `---` after line 2.")
})
