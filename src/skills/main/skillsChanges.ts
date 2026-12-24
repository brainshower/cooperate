import type { SkillsScope } from '../../shared/skills'
const listeners = new Set<(scope: SkillsScope) => void>()
export function onSkillsAdded(
  listener: (scope: SkillsScope) => void,
): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export function notifySkillsAdded(scope: SkillsScope): void {
  for (const listener of listeners) listener(scope)
}
