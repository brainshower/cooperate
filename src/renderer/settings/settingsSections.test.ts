// Test Plan: external-tools §4.3.1
import { describe, expect, it, test } from 'vitest'
import * as settingsSections from './settingsSections'
import { resolveSectionForScreen, GLOBAL_SECTION_IDS, WORKSPACE_SECTION_IDS } from './settingsSections'
describe('settings sections', () => {
  it('phase17 T-U-008 has exactly twelve global sections and eight workspace sections in the specified order', () => {
    expect(GLOBAL_SECTION_IDS).toStrictEqual(['general','connections','appearance','ai','voice','canvas','browser','extensions','external-tools','keyboard-shortcuts','terminal','terminal-agents','advanced'])
    expect(WORKSPACE_SECTION_IDS).toStrictEqual(['about','appearance','skills','external-tools','files','voice','chats','terminal-agents','worktrees'])
  })
  it.each(['cooperate agent','Cate Agent','providers','agent','File Explorer','agent hooks','CLI','shortcuts'])('phase17 T-U-008 rejects removed id %s without aliases or slugging', id => {
    expect(resolveSectionForScreen('global', id)).toBe('general')
    expect(resolveSectionForScreen('workspace', id)).toBe('about')
  })
  it('phase17 T-U-008 exports no alias table or slug function', () => {
    expect(Object.keys(settingsSections).sort()).toStrictEqual(
      ['GLOBAL_SECTION_IDS', 'WORKSPACE_SECTION_IDS', 'globalKeys', 'resolveSectionForScreen', 'sectionKey'],
    )
  })
  it('resolves each screen independently', () => {
    expect(resolveSectionForScreen('global', 'voice')).toBe('voice')
    expect(resolveSectionForScreen('workspace', 'voice')).toBe('voice')
    expect(resolveSectionForScreen('global', 'files')).toBe('general')
    expect(resolveSectionForScreen('workspace', 'connections')).toBe('about')
  })
})

test('T-U-21a.3.01 places External tools between Extensions and Keyboard shortcuts', () => {
  const index = GLOBAL_SECTION_IDS.indexOf('external-tools')
  expect(GLOBAL_SECTION_IDS.slice(index - 1, index + 2)).toStrictEqual(['extensions', 'external-tools', 'keyboard-shortcuts'])
})
