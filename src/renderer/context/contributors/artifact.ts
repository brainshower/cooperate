import type { ContextContributor } from './contributor'
import { contributeGuest } from './guest'

export const artifactContributor: ContextContributor = (panel, ctx) =>
  contributeGuest([{ kind: 'artifact', id: panel.artifactId ?? null, label: panel.title }], ctx.panelElement, 'webview[data-artifact-frame]')
