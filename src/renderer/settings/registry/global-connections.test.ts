// Test Plan: external-tools §4.3.2
import { expect, test } from 'vitest'
import { globalConnections } from './global-connections'
import { globalExternalTools } from './global-external-tools'

test('T-U-21a.3.03 moves Brave and Firecrawl out of Connections into External tools', () => {
  expect(globalConnections.map(entry => entry.anchor)).not.toContain('web-search')
  for (const id of ['brave', 'firecrawl']) {
    expect(globalConnections.map(entry => entry.anchor)).not.toContain(id)
    expect(globalExternalTools.map(entry => entry.anchor)).toContain(id)
  }
})
