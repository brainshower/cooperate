import type { Actor, ActorAttribution, WindowPanelInfo } from '../shared/types'
import { actorStore } from './actorStore'
import { getWindowPanels } from './windowPanels'
import { matchingNamedPanelIds } from '../shared/panels'

export interface PanelVisibilityDependencies {
  getActor(actorId: string): Actor | undefined
  getPanels(): WindowPanelInfo[]
}

export function actorWouldSeePanel(actor: Actor | ActorAttribution | undefined, panel: WindowPanelInfo): boolean {
  return !(panel.type === 'browser'
    && panel.browserJar === 'authenticated'
    && actor?.kind !== 'human')
}

export type PanelActionKind = 'read' | 'target' | 'write'

/** Normative §5.4 ordering in one place. A hidden panel stops here: the action
 * kind is not advanced and the claim callback is never observed. */
export function runPanelGates<T>(
  actor: Actor | undefined,
  panel: WindowPanelInfo,
  action: PanelActionKind,
  checkClaim: () => T | null,
): { visible: false; claimRejection: null } | { visible: true; claimRejection: T | null } {
  if (!actorWouldSeePanel(actor, panel)) return { visible: false, claimRejection: null }
  return {
    visible: true,
    claimRejection: action === 'write' ? checkClaim() : null,
  }
}

export function createPanelVisibility(dependencies: PanelVisibilityDependencies) {
  function wouldSee(actorId: string | undefined, panelId: string): boolean {
    const panel = dependencies.getPanels().find((candidate) => candidate.panelId === panelId)
    if (!panel) return false
    const actor = actorId === undefined ? undefined : dependencies.getActor(actorId)
    return actorWouldSeePanel(actor, panel)
  }

  function findVisibleByName(
    actorId: string | undefined,
    workspaceId: string,
    name: string,
  ): WindowPanelInfo | undefined {
    const actor = actorId === undefined ? undefined : dependencies.getActor(actorId)
    const panels = dependencies.getPanels().filter(panel => panel.workspaceId === workspaceId && actorWouldSeePanel(actor, panel))
    const matches = matchingNamedPanelIds(panels, name)
    return matches.length === 1 ? panels.find(panel => panel.panelId === matches[0]) : undefined
  }

  return { wouldSee, findVisibleByName }
}

const panelVisibility = createPanelVisibility({
  getActor: (actorId) => actorStore.getActor(actorId),
  getPanels: () => getWindowPanels(),
})

export const wouldSee = panelVisibility.wouldSee
export const findVisiblePanelByName = panelVisibility.findVisibleByName
