// i18n ceilings lint — the lint pass behind `npm run lint:i18n-ceilings`
// NO-TRACE: developer tooling, no Test Plan
// Runs the project's real ESLint config over source text given in the test; no file is written.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { ceilingsEslint, LITERAL_RULE, MESSAGE_RULE } from './i18nCeilingsLint.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const eslint = ceilingsEslint(root)
const rulesReported = async (code, filePath) => {
  const [result] = await eslint.lintText(code, { filePath: path.join(root, filePath) })
  return result.messages.map((message) => message.ruleId)
}

test('reports a message typed into main-process code', async () => {
  await expect(rulesReported(`throw new Error('The file is gone.')\n`, 'src/main/sample.ts')).resolves.toStrictEqual([MESSAGE_RULE])
})

test('reports text typed into a renderer component', async () => {
  await expect(rulesReported('export const Sample = () => <p>Open the file</p>\n', 'src/renderer/ui/Sample.tsx')).resolves.toStrictEqual([LITERAL_RULE])
})

test('reports nothing for a problem that only another rule finds', async () => {
  await expect(rulesReported('const unused = 1\n', 'src/main/sample.ts')).resolves.toStrictEqual([])
})

test('loads no type information for unit test files', async () => {
  const config = await eslint.calculateConfigForFile(path.join(root, 'src/main/menu.test.ts'))

  expect(config.languageOptions.parserOptions.projectService).toBe(false)
})
