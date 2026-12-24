import { useState } from 'react'
import type { Interrupt } from '../../shared/types'
import { SlideoutContents } from './SlideoutContents'
import { initialAnswer, type AnswerDraft } from './answers'

export interface InterruptResponse { id: string; resolution: 'accept' | 'decline' | 'cancel'; answer?: Interrupt['answer'] }
/** Test support only: one group of the real slideout contents with local draft
 *  state. The app renders questions through QuestionSlideoutHost and nothing else. */
export function SingleGroupSlideout({ interrupt, onRespond }: { interrupt: Interrupt; onRespond(response: InterruptResponse): void }) {
  const [error, setError] = useState<string>()
  const [draft, setDraft] = useState<AnswerDraft>(() => initialAnswer(interrupt))
  return <SlideoutContents form="outside" sessions={[{ record: interrupt, error, host: `${interrupt.workspaceId}:${interrupt.askerPanelId}`, draft, focusPending: false, cameraUnchanged: () => true, focusRequest: 0 }]}
    onPatch={(_id, patch) => { if ('error' in patch) setError(patch.error); if (patch.draft) setDraft(patch.draft) }} onResponse={onRespond} onSkip={id => onRespond({ id, resolution: 'cancel' })} />
}
