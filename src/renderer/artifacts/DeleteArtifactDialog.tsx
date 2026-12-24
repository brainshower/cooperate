// Delete… (Build Spec C-18, REQ-021.1): the shipped ConfirmDialog, titled with
// the artifact's label, Cancel focused. `useDeleteConfirmation` lets a menu
// action ask and wait for the answer where the menu was used.
import { useCallback, useRef, useState, type ReactNode } from 'react'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { deleteConfirmation, type ArtifactActionTarget } from './artifactActions'

export function DeleteArtifactDialog({ target, onCancel, onConfirm }: { target: Pick<ArtifactActionTarget, 'label' | 'folder' | 'kept'>; onCancel: () => void; onConfirm: () => void }) {
  const { title, body, confirmLabel } = deleteConfirmation(target)
  return <ConfirmDialog title={title} confirmLabel={confirmLabel} onCancel={onCancel} onConfirm={onConfirm}>
    <p data-artifact-delete-text>{body}</p>
  </ConfirmDialog>
}

export function useDeleteConfirmation(): { dialog: ReactNode; confirmDelete: (target: ArtifactActionTarget) => Promise<boolean> } {
  const [target, setTarget] = useState<ArtifactActionTarget | null>(null)
  const answer = useRef<((confirmed: boolean) => void) | null>(null)
  const settle = useCallback((confirmed: boolean) => { answer.current?.(confirmed); answer.current = null; setTarget(null) }, [])
  const confirmDelete = useCallback((next: ArtifactActionTarget) => new Promise<boolean>(resolve => {
    // A second request while one is open cancels the first.
    answer.current?.(false)
    answer.current = resolve
    setTarget(next)
  }), [])
  const cancel = useCallback(() => settle(false), [settle])
  const confirm = useCallback(() => settle(true), [settle])
  return { dialog: target ? <DeleteArtifactDialog target={target} onCancel={cancel} onConfirm={confirm} /> : null, confirmDelete }
}
