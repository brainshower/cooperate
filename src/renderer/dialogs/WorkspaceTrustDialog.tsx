// =============================================================================
// WorkspaceTrustDialog — the one question Cate asks before opening a project it
// has never opened before: do you trust it?
//
// There are exactly two answers. "Trust and open" opens the project normally.
// "Don't open" leaves it closed — nothing from the folder is read, no panel is
// restored, no process is started. There is deliberately no third "open it but
// hold parts back" option: a half-restored layout is confusing to the user and
// was a whole subsystem to maintain.
//
// So every exit that isn't the primary button means "don't open": Escape and the
// backdrop decline rather than dismiss, and the decline button holds focus so a
// stray Enter can't grant trust. Trust is remembered per project (in userData,
// never in the project) so this is asked once.
//
// Renders the head of the trust store's queue, so a launch that needs to ask
// about several projects asks about them one at a time.
//
// See GHSA-8769-jp52-985f for what an untrusted project's layout could do.
// =============================================================================

import { useState } from 'react'
import { Folder, HardDrives, ShieldWarning } from '@phosphor-icons/react'
import { Modal, btn } from '../ui/Modal'
import { useT } from '../i18n'
import { currentTrustPrompt, useWorkspaceTrustStore } from '../stores/workspaceTrustStore'

export function WorkspaceTrustDialog(): JSX.Element | null {
  const t = useT()
  const queue = useWorkspaceTrustStore((s) => s.queue)
  const prompt = currentTrustPrompt(queue)
  const locator = prompt?.locator
  const remote = prompt?.display
  const answerTrustPrompt = useWorkspaceTrustStore((s) => s.answerTrustPrompt)
  const [busy, setBusy] = useState(false)

  if (!locator) return null

  const answer = (trusted: boolean): void => {
    setBusy(true)
    void answerTrustPrompt(trusted).finally(() => setBusy(false))
  }

  return (
    <Modal
      onClose={() => answer(false)}
      width={420}
      // Above the settings dialog, which opens folders from Workspace Configuration.
      zClassName="z-[100010]"
      icon={<ShieldWarning size={16} weight="fill" className="text-amber-400" />}
      title={t('dialogs:workspaceTrust.title')}
      dismissable={!busy}
      bodyClassName="px-5 py-4"
    >
      <p className="text-[13px] leading-relaxed text-secondary">
        {t(remote ? 'dialogs:workspaceTrust.bodyRemote' : 'dialogs:workspaceTrust.body')}
      </p>

      {/* The path is the one thing that tells the user WHICH project is asking,
          which matters at launch when they didn't open anything themselves.
          Breaks anywhere so a long path can't blow out the card. A remote folder
          shows its server as entered and its path there, never the locator
          (phase 23 REQ-003). The path is text-secondary: text-muted is tuned for
          the card and fails 4.5 : 1 on this darker well (DGAP-039). */}
      {remote ? (
        <div data-trust-location className="mt-3 px-2.5 py-2 rounded-md bg-surface-5 border border-subtle flex flex-col gap-1.5">
          {remote.server && (
            <div data-trust-server className="flex items-center gap-2 text-[12px] font-medium text-primary">
              <HardDrives size={14} className="flex-none text-muted" />
              <span className="min-w-0 break-all">{remote.server}</span>
            </div>
          )}
          <div data-trust-folder className="flex items-center gap-2 text-[12px] text-secondary font-mono break-all">
            <Folder size={14} className="flex-none text-muted" />
            <span className="min-w-0">{remote.path}</span>
          </div>
        </div>
      ) : (
        <div data-trust-location className="mt-3 px-2.5 py-2 rounded-md bg-surface-5 border border-subtle">
          <span className="text-[12px] text-secondary font-mono break-all">{locator}</span>
        </div>
      )}

      <p className="mt-3 text-[12px] leading-relaxed text-muted">
        {t('dialogs:workspaceTrust.note')}
      </p>

      <div className="mt-5 flex justify-end gap-2">
        {/* The SAFE action takes initial focus deliberately: with focus on the
            trust button, a stray Enter would grant a security decision the user
            never read. */}
        <button
          type="button"
          className={btn.secondary}
          onClick={() => answer(false)}
          disabled={busy}
          autoFocus
        >
          {t('dialogs:workspaceTrust.dontOpen')}
        </button>
        <button
          type="button"
          className={btn.primary}
          onClick={() => answer(true)}
          disabled={busy} data-testid="workspace-trust-open"
        >
          {t('dialogs:workspaceTrust.trustAndOpen')}
        </button>
      </div>
    </Modal>
  )
}
