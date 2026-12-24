// Test Plan: cooperate-rename §4.2.3
import { Linter } from 'eslint'
import tseslint from 'typescript-eslint'
import { expect, test } from 'vitest'
import rule from './eslint-rules/no-hardcoded-brand.mjs'
import { BRAND } from './brand.mjs'

const linter = new Linter()
const lint = (code, allow = [], options = {}) =>
  linter.verify(code, {
    files: ['**/*.tsx'],
    languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
    plugins: { brand: { rules: { 'no-hardcoded-brand': rule } } },
    rules: { 'brand/no-hardcoded-brand': ['error', { allow, ...options }] },
  }, 'sample.tsx').map((message) => message.ruleId)

const name = BRAND.name

test('flags the product name in string literals, template text, JSX text and JSX attributes', () => {
  expect(lint(`const a = 'Quit ${name}?'`)).toStrictEqual(['brand/no-hardcoded-brand'])
  expect(lint(`const a = "${name}"`)).toStrictEqual(['brand/no-hardcoded-brand'])
  expect(lint('const a = `${x} · ' + name + '`')).toStrictEqual(['brand/no-hardcoded-brand'])
  expect(lint(`const a = <p>Welcome to ${name}</p>`)).toStrictEqual(['brand/no-hardcoded-brand'])
  expect(lint(`const a = <div aria-label="Welcome to ${name}" />`)).toStrictEqual(['brand/no-hardcoded-brand'])
})

test('flags every former name the same way, so an old name cannot creep back', () => {
  expect(BRAND.formerNames.length).toBeGreaterThan(0)
  for (const former of BRAND.formerNames) {
    expect(lint(`const a = 'Quit ${former}?'`)).toStrictEqual(['brand/no-hardcoded-brand'])
    expect(lint(`const a = <p>Welcome to ${former}</p>`)).toStrictEqual(['brand/no-hardcoded-brand'])
    expect(lint(`const a = '.${former.toLowerCase()}/workspace.json'`)).toStrictEqual([])
  }
})

test('ignores identifiers, comments, other casing and words that only contain the name', () => {
  expect(lint(`// ${name} is the app\nconst ${name}Panel = 1`)).toStrictEqual([])
  expect(lint(`const a = '.${name.toLowerCase()}/workspace.json'`)).toStrictEqual([])
  expect(lint(`const a = '${name}gory ${name.toUpperCase()}_API'`)).toStrictEqual([])
  expect(lint(`const a = t('dialogs:quit.confirm')`)).toStrictEqual([])
})

test('honours the allowlist for pinned identifiers only', () => {
  const header = `const h = { 'X-${name}-Actor-Token': token }`
  expect(lint(header)).toStrictEqual(['brand/no-hardcoded-brand'])
  expect(lint(header, [`X-${name}-[A-Za-z-]+`])).toStrictEqual([])
  expect(lint(`const a = 'X-${name}-Actor-Token for ${name}'`, [`X-${name}-[A-Za-z-]+`])).toStrictEqual(['brand/no-hardcoded-brand'])
})

// Phase 20 (CoOperate Rename), REQ-017. Test Plan: cooperate-rename
const renamedLint = (code, allow = []) => lint(code, allow, { renamedNames: true })
const RULE = 'brand/no-hardcoded-brand'

test('T-U-20.1.35 flags spelled-out renamed names in old and new spellings', () => {
  for (const code of [
    `const a = '.cate/x'`, 'const a = `cate://newtab`', `const a = 'com.cate.app'`, `const a = '.cooperate'`,
    `const a = 'COOPERATE_API'`, `const a = process.env['CATE_TOKEN']`, `const a = 'cate-agent/skills'`,
    `const a = 'run cate panel list'`, `const a = 'cate'`, `const a = 'X-CoOperate-Actor-Token'`,
    `const a = 'cooperate-media:'`, `const a = 'cate-runtime://local/x'`, `const a = 'cate-cli'`,
    `const a = 'cooperate-browser'`, `const a = 'cate-skills-reload'`, `const a = 'catePanel'`,
    `const a = <p>Run cate --help</p>`, `const a = 'id.cate-theme.json'`, `const a = 'design.planorama.cooperate'`,
  ]) expect(renamedLint(code), code).toStrictEqual([RULE])
})

test('T-U-20.1.35 ignores identifiers, internal method and event names, and words that only contain a name', () => {
  for (const code of [
    `const cateAgent = 1`, `const a = 'catenate'`, `const a = 'cateAgent'`, `const a = 'cate.browser.open'`,
    `const a = 'cate:drop'`, `const a = 'cate-direct:abc'`, `const a = 'cate-fade'`, `const a = 'application/cate-file'`,
    `const a = process.env.CATE_TOKEN`, `const a = 'educate'`, `// cate panel list`, `const a = 'agent'`,
    `const a = 'cooperatesomething'`, `const a = 'COOPERATE'`,
  ]) expect(renamedLint(code), code).toStrictEqual([])
})

test('T-U-20.1.35 honours allow-list entries and is off unless enabled', () => {
  expect(renamedLint(`const a = 'CATE_E2E_USER_DATA'`, ['CATE_E2E\\w*'])).toStrictEqual([])
  expect(renamedLint(`const a = 'CATE_E2E_USER_DATA and CATE_TOKEN'`, ['CATE_E2E\\w*'])).toStrictEqual([RULE])
  expect(lint(`const a = '.cate/x'`)).toStrictEqual([])
})

test('T-U-20.1.35 module paths are source file names, not renamed names; the same text in a string is flagged', () => {
  expect(renamedLint(`import { a } from '../agent/extensions/cate-terminal/activity'`)).toStrictEqual([])
  expect(renamedLint(`export { a } from './cate-lock/x'`)).toStrictEqual([])
  expect(renamedLint(`const m = await import('./cate-team/y')`)).toStrictEqual([])
  expect(renamedLint(`const p = '../agent/extensions/cate-terminal/activity'`)).toStrictEqual([RULE])
})
