// Test Plan: external-tools §4.2.2
import { expect, test } from 'vitest'
import { GALLERY } from './gallery'
import { englishText } from '../i18n'

test('T-U-21a.2.01 ships the six gallery cards in order with their card lines and setup labels', () => {
  const entries = GALLERY.map(entry => [
    englishText({ key: entry.name }), englishText({ key: entry.cardLine }),
    englishText({ key: entry.setup ? 'externalTools:gallery.setUp' : 'externalTools:gallery.connect' }),
    !!entry.preview,
  ])
  expect(entries).toStrictEqual([
    ['Google Workspace', 'Gmail, Calendar and Drive', 'Set up…', true],
    ['Figma', 'Reads your design files', 'Connect', false],
    ['Linear', 'Issues and projects', 'Connect', false],
    ['GitHub', 'Repos, pull requests, issues', 'Connect', false],
    ['Notion', 'Pages and databases', 'Connect', false],
    ['Jira & Confluence', 'Issues and pages', 'Connect', false],
  ])
  expect(GALLERY.find(entry => entry.id === 'figma')?.needsLine).toBe('externalTools:gallery.figma.needs')
})

test('T-U-21a.2.02 the gallery excludes the two built-in search services', () => {
  expect(GALLERY.map(entry => entry.id)).not.toContain('brave')
  expect(GALLERY.map(entry => entry.id)).not.toContain('firecrawl')
})
