// Test Plan: external-tools §4.1.1
import { expect, test } from 'vitest'
import { externalToolCapabilities } from './toolHost'

test('T-U-21a.1.01 advertises elicitation without sampling or MCP-UI', () => {
  expect(externalToolCapabilities).toStrictEqual({ elicitation: { form: {} } })
})
