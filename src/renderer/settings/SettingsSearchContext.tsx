// =============================================================================
// SettingsSearchContext — drives live filtering of settings rows/blocks.
//
// SettingsDialog supplies registry matches for the active query. Rows and groups
// use stable anchors; outside a provider, the empty query shows all content.
// =============================================================================

import type { SettingEntry } from './registry/types'
import { createContext, useContext } from 'react'

export interface SettingsSearchState {
  /** Lowercased, trimmed search query. Empty string = no active search. */
  entries?: readonly SettingEntry[]
  matches?: ReadonlySet<string>
  query: string
}

export const SettingsSearchContext = createContext<SettingsSearchState>({
  query: '',
})

export function useSettingsSearch(): SettingsSearchState {
  return useContext(SettingsSearchContext)
}

/** A matched group keeps its descendants; individual matches keep just their row. */
export function settingsAnchorMatches(anchor:string,state:SettingsSearchState,includeDescendants=false):boolean {
  if(!state.query) return true
  let entry=state.entries?.find(item=>item.anchor===anchor)
  if(state.matches?.has(anchor)) return true
  while(entry?.group){
    if(state.matches?.has(entry.group)) return true
    entry=state.entries?.find(item=>item.anchor===entry!.group)
  }
  if (includeDescendants) return state.entries?.some(candidate => {
    if (!state.matches?.has(candidate.anchor)) return false
    let parent = candidate.group
    while (parent) {
      if (parent === anchor) return true
      parent = state.entries?.find(entry => entry.anchor === parent)?.group
    }
    return false
  }) ?? false
  return false
}
