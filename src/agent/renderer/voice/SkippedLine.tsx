// Build Spec C-16 — the Skipped line (REQ-029 c4). Cate skipped a write that
// repeated the previous one. It stands in the tool call's place, in ToolCard's
// one-line form, and is neutral: not a status and not a failure.
import { ActivityRow } from '../ActivityRow'
import { useT } from '../../../renderer/i18n'
import './voice.css'

export function SkippedLine({ toolName }: { toolName: string }) {
  const t = useT()
  return (
    <div className="text-[12px]" data-voice-skipped={toolName}>
      <ActivityRow family="other" verb={t('voice:thread.skipped.verb')} subject={<span className="voice-skipped-tool">{toolName}</span>}
        meta={t('voice:thread.skipped.note')} />
    </div>
  )
}
