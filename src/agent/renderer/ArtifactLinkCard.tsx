import { MadeCard } from './MadeCard'
import { ARTIFACT_ID_PATTERN, type ArtifactSummary } from '../../shared/artifacts'
import { activityResult } from '../../shared/agentActivity'
import { PANEL_ICONS } from '../../renderer/panels/panelIcons'
import { useArtifactListStore, useArtifacts } from '../../renderer/artifacts/artifactList'
import { openArtifact } from '../../renderer/artifacts/openArtifact'
import { useT } from '../../renderer/i18n'
import type { CodingMessage, ToolMessage } from './codingStore'
import { ToolCard } from './ChatToolCard'
import { useActivityContext } from './activityNavigation'

/** The tools that leave a card; the other artifact tools are work-run rows (REQ-016.7). */
export const ARTIFACT_CARD_TOOLS = new Set(['artifact_open', 'artifact_show'])

const text = (value: unknown): string => typeof value === 'string' ? value : ''
const folderName = (folder: string) => folder.split('/').pop() ?? ''

/** What a call names: the id its result gives, else the id or folder the agent passed. */
export function artifactCardRef(msg: ToolMessage): { id?: string; given: string; label?: string } {
  const result = activityResult(msg.result)
  const given = text(activityResult(msg.args).artifact)
  const id = [text(result.id), given].find(value => ARTIFACT_ID_PATTERN.test(value))
  return { ...(id ? { id } : {}), given, ...(text(result.label) ? { label: text(result.label) } : {}) }
}

/** A refused call, or one whose finished result names no artifact, is no card. */
export function cardless(msg: ToolMessage): boolean {
  if (msg.status === 'error' || msg.status === 'denied') return true
  const ref = artifactCardRef(msg)
  return !ref.id && (!ref.given || msg.status === 'success')
}

/** One card per artifact per turn (REQ-016.1): a later open or show of the same
 *  artifact, before the user next speaks, adds no second card. */
export function repeatedArtifactCards(messages: readonly CodingMessage[]): Set<string> {
  const repeated = new Set<string>()
  let seen = new Set<string>()
  for (const message of messages) {
    if (message.type === 'user') { seen = new Set(); continue }
    if (message.type !== 'tool' || !ARTIFACT_CARD_TOOLS.has(message.name) || cardless(message)) continue
    const ref = artifactCardRef(message)
    // The folder the agent typed and the id the result gave name one artifact.
    const keys = [ref.id, ref.given].filter(Boolean) as string[]
    if (keys.some(key => seen.has(key))) repeated.add(message.id)
    for (const key of keys) seen.add(key)
  }
  return repeated
}

function Spinner({ label }: { label: string }) {
  return <svg role="img" aria-label={label} data-artifact-card-spinner width={14} height={14} viewBox="0 0 14 14" fill="none"
    className="shrink-0 text-[var(--focus-blue)] motion-safe:animate-spin">
    <path d="M7 1.8a5.2 5.2 0 1 1-5.2 5.2" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" />
  </svg>
}

export function ArtifactLinkCard({ msg, shimmer }: { msg: ToolMessage; shimmer?: boolean }) {
  const t = useT()
  const context = useActivityContext()
  const workspaceId = context?.workspaceId ?? ''
  const { artifacts, loaded } = useArtifacts(workspaceId)
  const ref = artifactCardRef(msg)
  const find = (candidate: ArtifactSummary) => ref.id ? candidate.id === ref.id : folderName(candidate.folder) === ref.given
  const summary = artifacts.find(find)
  const id = ref.id ?? summary?.id
  const lastLabel = useArtifactListStore(state => id ? state.labels[workspaceId]?.[id] : undefined)
  // Malformed or refused: the generic tool card says what happened (REQ-016 failure modes).
  if (cardless(msg) || (!id && loaded)) return <ToolCard msg={msg} shimmer={shimmer} />
  const running = msg.status === 'pending' || msg.status === 'running'
  const missing = loaded && (!summary || summary.missing === true)
  const writing = !missing && (running || (!!summary && !summary.ready))
  const label = summary?.label ?? lastLabel ?? ref.label ?? (ref.given && ref.given !== ref.id ? ref.given : t('panels:artifact.label'))
  const Icon = PANEL_ICONS.artifact
  const open = () => { if (id && workspaceId) void openArtifact(workspaceId, id, context?.sourcePanelId) }
  return <MadeCard kind="artifact" artifactId={id ?? ref.given} name={label} open={open} missing={missing} writing={writing}
    sub={writing ? t('panels:artifact.writing') : msg.name === 'artifact_open' ? t('agent:answer.opened') : t('agent:answer.updated')}
    icon={writing ? <Spinner label={t('panels:artifact.writing')} />
      : <Icon size={18} aria-hidden className={missing ? 'text-[var(--text-muted)]' : 'text-[var(--panel-artifact)]'} />} />
}
