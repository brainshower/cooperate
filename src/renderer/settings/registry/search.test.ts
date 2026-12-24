// Settings search — indexed names and terms
// Test Plans: hotkey-review §4.2.1, external-tools §4.3.1, settings-reorg §4
import { t as translate } from '../../../shared/i18n'
import { expect,it, test } from 'vitest'
import {SETTINGS_REGISTRY,searchSettings} from './index'
import {t} from '../../../shared/i18n'
import {SEARCH_PROVIDER_IDS} from '../../../shared/search/providers'
test('phase17 T-U-005 matches labels, descriptions and synonyms in unmounted sections',()=>{
  for(const [query,anchor] of [['quit','warn-before-quit'],['system prompt','workspace-description'],['Groq','groq'],['voice log','keep-a-voice-log']] as const) expect(searchSettings(query,t).some(e=>e.anchor===anchor),query).toBe(true)
})
test('phase17 T-U-005 matches every term without case or surrounding whitespace and never invents a result',()=>{
  expect(searchSettings('  VOICE   log ',t)).toStrictEqual(searchSettings('voice log',t))
  expect(searchSettings('  ',t)).toStrictEqual([])
  expect(searchSettings('system prompt no-such-word',t)).toStrictEqual([])
})
test('phase17 search hides platform-only settings on other platforms and keeps shared rows',()=>{
  expect(searchSettings('Option',t,'mac').some(e=>e.anchor==='use-option-as-meta')).toBe(true)
  for(const platform of ['windows','linux']) expect(searchSettings('Option',t,platform).some(e=>e.anchor==='use-option-as-meta')).toBe(false)
  for(const platform of ['mac','windows','linux']) expect(searchSettings('voice log',t,platform).some(e=>e.screen==='workspace')).toBe(true)
})

test('phase17 T-U-007 finds current labels and approved synonyms without obsolete keyword aliases',()=>{
  const expected:Record<string,string>={hooks:'show-status',about:'workspace-description',description:'workspace-description',instructions:'workspace-description',context:'workspace-description','system prompt':'workspace-description','AGENTS.md':'workspace-description',Notifications:'notifications',Skills:'global-skills',Worktrees:'linked-paths'}
  for(const [query,anchor] of Object.entries(expected)) expect(searchSettings(query,t).map(entry=>entry.anchor),query).toContain(anchor)
  for(const entry of SETTINGS_REGISTRY){
    if(!entry.keywordsKey) continue
    const keywords=t(entry.keywordsKey).toLocaleLowerCase()
    for(const alias of ['agent hooks','cli','file explorer','providers','cate-agent']) expect(keywords,entry.keywordsKey).not.toMatch(new RegExp(`\\b${alias}\\b`))
  }
})

test('phase17 font search does not expand the unrelated theme catalog',()=>{
 expect(searchSettings('font',t).filter(entry=>entry.section==='appearance').map(entry=>entry.anchor)).not.toContain('theme')
})

test('phase17 T-U-005 a group below a section describes itself, not the whole section',()=>{
 const intros:Record<string,string>={ai:'settings:intros.ai',appearance:'settings:intros.appearance','terminal-agents':'settings:intros.terminalAgents',connections:'settings:intros.connections'}
 for(const entry of SETTINGS_REGISTRY)if(entry.screen==='global'&&entry.kind==='group'&&intros[entry.section])expect(entry.descriptionKey,entry.anchor).not.toBe(intros[entry.section])
 // A word only the AI intro uses no longer pulls in the AI groups.
 const chat=searchSettings('behavior',t).map(entry=>entry.anchor)
 expect(chat).not.toContain('default-model');expect(chat).not.toContain('global-skills')
})
test('phase17 T-U-005 scopes Connections searches to each group purpose',()=>{
 const groups=SETTINGS_REGISTRY.filter(entry=>entry.screen==='global'&&entry.section==='connections'&&entry.kind==='group')
 for(const group of groups)expect(group.descriptionKey).not.toBe('settings:intros.connections')
 const voice=searchSettings('voice',t).filter(entry=>entry.screen==='global'&&entry.section==='connections').map(entry=>entry.anchor)
 expect(voice).toStrictEqual(expect.arrayContaining(['voice','deepgram','groq']))
 expect(voice).not.toContain('github-token')
 for(const providerId of SEARCH_PROVIDER_IDS)expect(voice).not.toContain(providerId)
 const github=searchSettings('GitHub',t).filter(entry=>entry.section==='connections').map(entry=>entry.anchor)
 // The GitHub token belongs to the hidden skills catalog (Phase 20 REQ-023), so search doesn't find it.
 expect(github).not.toContain('github-token');expect(github).not.toContain('deepgram')
})

test('T-U-21a.3.02 finds External tools by MCP, tools and the name of a saved tool', () => {
  for (const query of ['MCP', 'MCP server', 'tools', 'Example CRM']) {
    expect(searchSettings(query, translate, 'mac', ['Example CRM'])).toContainEqual(expect.objectContaining({
      screen: 'global', section: 'external-tools', anchor: 'external-tools',
    }))
  }
})

// Requirement: REQ-011 AC5. Settings search shall find a renamed action by its new name.
test('T-U-27B.1.06 finds the Files binding under Show or Hide Files', () => {
  expect(searchSettings('Show or Hide Files', t).map(item => item.anchor)).toContain('toggle-file-explorer')
})
