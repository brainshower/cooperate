import { ToolCreationForm } from '../dialogs/ToolCreationForm'
import { useT } from '../i18n'
import { dispatchBoardOperation } from './boardStore'

export default function NewBoardForm({ workspaceId, onCreated, onCancel }: {
  workspaceId: string
  onCreated: (boardId: string) => void
  onCancel: () => void
}) {
  const t = useT()

  return (
    <ToolCreationForm tool="board" onCancel={onCancel} onCreate={async (args) => {
      const result = await dispatchBoardOperation({ workspaceId, operation: 'create', args })
      if (!result || typeof result !== 'object' || !('board' in result)
        || !result.board || typeof result.board !== 'object' || !('id' in result.board)
        || typeof result.board.id !== 'string') throw new Error(t('boards:newBoard.notCreated'))
      onCreated(result.board.id)
    }}>
      <div data-testid="board-starting-columns" className="flex flex-col gap-1 text-[12px] text-secondary">
        <p className="font-medium">{t('boards:newBoard.startingColumns.label')}</p>
        <p>{t('boards:newBoard.startingColumns.names', {
          todo: t('boards:board.defaultColumns.todo'),
          inFlight: t('boards:board.defaultColumns.inFlight'),
          done: t('boards:board.defaultColumns.done'),
        })}</p>
      </div>
    </ToolCreationForm>
  )
}
