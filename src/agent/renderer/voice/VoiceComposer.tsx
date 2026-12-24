// Build Spec C-18 — the voice composer (REQ-020 c4, REQ-026 c6): the shipped
// ChatComposer with "Message…" and send (or steer), and nothing else. The
// model and the thinking level come from Settings → Voice before each turn, so the
// pickers' handlers are never passed; nor are the prompt-mode, image and
// worktree handlers. Context chips stay, so an unsent recording keeps its
// pill or its include chip.
import type { RefObject } from 'react'
import { ChatComposer, type ChatComposerProps } from '../../../renderer/chat/ChatComposer'
import { t } from '../../../shared/i18n'
import { captureForVoiceComposer } from './voiceCapture'
import './voice.css'

export function voiceComposerPlaceholder(): string {
  return t('voice:composer.placeholder')
}

export type VoiceComposerProps = Pick<ChatComposerProps,
  'draft' | 'onChange' | 'onSubmit' | 'onStop' | 'disabled' | 'running' | 'stopping' | 'contextChips' | 'onRemoveContextChip' | 'onPaste'> & {
  placeholder?: string
  textareaRef?: RefObject<HTMLTextAreaElement>
  /** A ⌘⌃X capture waiting with an unsent recording (C-13). */
  offer?: React.ReactNode
}

export function VoiceComposer({ placeholder, offer, ...composer }: VoiceComposerProps) {
  return (
    <div className="voice-composer" data-voice-composer onMouseDownCapture={event => {
      if (event.button === 0 && event.target instanceof HTMLTextAreaElement && document.activeElement?.closest('[data-panel-host]')) captureForVoiceComposer()
    }}>
      <ChatComposer
        {...composer}
        placeholder={placeholder ?? voiceComposerPlaceholder()}
        attachmentSlot={offer ? <div className="voice-composer-chips" data-voice-composer-offer>{offer}</div> : undefined}
      />
    </div>
  )
}
