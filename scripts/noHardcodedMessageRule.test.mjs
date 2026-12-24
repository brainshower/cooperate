import { Linter } from 'eslint'
import tseslint from 'typescript-eslint'
import { expect, test } from 'vitest'
import rule from './eslint-rules/no-hardcoded-message.mjs'

const linter = new Linter()
const lint = (code) =>
  linter.verify(code, {
    files: ['**/*.ts'],
    languageOptions: { parser: tseslint.parser },
    plugins: { messages: { rules: { 'no-hardcoded-message': rule } } },
    rules: { 'messages/no-hardcoded-message': 'error' },
  }, 'sample.ts').map((message) => message.ruleId)
const FLAG = ['messages/no-hardcoded-message']

test('flags a message typed into an error or a refusal', () => {
  expect(lint(`throw new SourceError('contract', 'The sheet is missing.')`)).toStrictEqual(FLAG)
  expect(lint(`throw new ActionError('read-only', \`The file \${name} is read-only.\`)`)).toStrictEqual(FLAG)
  expect(lint(`throw Error('The parser stopped.')`)).toStrictEqual(FLAG)
  expect(lint(`throw new SourceError('no-file', \`\${name} isn't there.\`)`)).toStrictEqual(FLAG)
  expect(lint(`return refusal('bad-args', 'Choose an item you control.')`)).toStrictEqual(FLAG)
  expect(lint(`throw fail('invalid-plan', 'Unknown step ' + op + '.')`)).toStrictEqual(FLAG)
})

test('flags a message-like property, variable, assignment or list item', () => {
  expect(lint(`const x = { code: 'read-only', message: 'This item is read-only.' }`)).toStrictEqual(FLAG)
  expect(lint(`const actor = { displayName: 'Trial' }`)).toStrictEqual(FLAG)
  expect(lint(`const issue = cond ? 'The file is gone.' : other`)).toStrictEqual(FLAG)
  expect(lint(`reason = 'The rule ' + name + ' failed.'`)).toStrictEqual(FLAG)
  expect(lint(`problems.push(\`Unknown action \${a}.\`)`)).toStrictEqual(FLAG)
  expect(lint(`const message = ['Changes remain.', extra].join(' ')`)).toStrictEqual(FLAG)
})

test('passes text from the i18n lookups, codes, identifiers and log lines', () => {
  expect(lint(`throw new SourceError('contract', { key: 'engines:sheet.missing', params: { name } })`)).toStrictEqual([])
  expect(lint(`return refusal('bad-args', englishText({ key: 'sources:choose' }))`)).toStrictEqual([])
  expect(lint(`const x = { code: 'read-only', message: cliText('errors.tryHelp') }`)).toStrictEqual([])
  expect(lint(`const x = { code: 'bad-args', title: t('extensions:title'), kind: 'mcp' }`)).toStrictEqual([])
  expect(lint(`log.warn('Could not clean old copies', error)`)).toStrictEqual([])
  expect(lint(`const tool = { name: 'list', description: 'List the members of the directory' }`)).toStrictEqual([])
  expect(lint(`throw new Error(code)`)).toStrictEqual([])
  expect(lint(`problem(\`sources.\${id}.standIn\`, reason)`)).toStrictEqual([])
})

test('can be turned off on one line with a reason', () => {
  expect(lint(`// eslint-disable-next-line messages/no-hardcoded-message -- never shown: caught below\nthrow new Error('Restore did not match.')`)).toStrictEqual([])
})
