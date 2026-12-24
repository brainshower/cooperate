import { expect, test } from 'vitest'
import { settingsAnchorMatches } from './SettingsSearchContext'
import type { SettingEntry } from './registry/types'
const entry = { screen:'global',section:'general',labelKey:'settings:sections.general',descriptionKey:'settings:intros.general' } as const
const entries:SettingEntry[]=[{...entry,kind:'group',anchor:'parent'},{...entry,kind:'group',anchor:'nested',group:'parent'},{...entry,kind:'row',anchor:'child',group:'nested'},{...entry,kind:'row',anchor:'sibling',group:'parent'}]
test('phase17 registry matches keep a group’s descendants without keeping unmatched siblings',()=>{
 expect(settingsAnchorMatches('child',{query:'',entries})).toBe(true)
 expect(settingsAnchorMatches('child',{query:'x',entries,matches:new Set(['parent'])})).toBe(true)
 expect(settingsAnchorMatches('child',{query:'x',entries,matches:new Set(['child'])})).toBe(true)
 expect(settingsAnchorMatches('sibling',{query:'x',entries,matches:new Set(['child'])})).toBe(false)
})
test('phase17 group containers retain matching nested descendants through the same matcher',()=>{
 const state={query:'x',entries,matches:new Set(['child'])}
 expect(settingsAnchorMatches('parent',state,true)).toBe(true)
 expect(settingsAnchorMatches('nested',state,true)).toBe(true)
 expect(settingsAnchorMatches('sibling',state,true)).toBe(false)
 expect(settingsAnchorMatches('parent',state)).toBe(false)
})
