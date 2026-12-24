// Icon buttons — native tooltip prevention
// Test Plan: hotkey-review §4.2.4
import { ESLint } from 'eslint'
import { expect, test } from 'vitest'
import { readFileSync } from 'node:fs'

const eslint = new ESLint()
async function violations(text) {
  const [result] = await eslint.lintText(text, { filePath: 'src/renderer/ui/IconExample.tsx' })
  return result.messages.filter(message => message.ruleId === 'ui/icon-button-title')
}

// Requirement: REQ-014 AC4. Lint shall flag native titles on action buttons with a zero ceiling.
test('T-U-27B.4.07 flags icon button titles and allows tooltips and non-button text', async () => {
  await expect(violations('<button title={label}><Icon /></button>')).resolves.toHaveLength(1)
  await expect(violations('<Tooltip label={label}><button><Icon /></button></Tooltip>')).resolves.toHaveLength(0)
  await expect(violations('<span title={path}>{name}</span>')).resolves.toHaveLength(0)
  expect(JSON.parse(readFileSync('scripts/eslint-rules/icon-button-title-ceilings.json', 'utf8'))).toStrictEqual({ maximum: 0 })
})
