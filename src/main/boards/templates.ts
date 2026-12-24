import { t, type AppKey } from '../../shared/i18n'

/** Template tables hold resource keys, so no name is frozen at module load. */
export interface TemplateColumn { nameKey: AppKey; terminal?: boolean }
/** The columns of a board created without a template or a column list. */
export const DEFAULT_COLUMNS: TemplateColumn[] = [
  { nameKey: 'boards:board.defaultColumns.todo' }, { nameKey: 'boards:board.defaultColumns.inFlight' }, { nameKey: 'boards:board.defaultColumns.done', terminal: true },
]
export const templates = {
  todo: { nameKey: 'boards:newBoard.template.todo', columns: DEFAULT_COLUMNS },
} satisfies Record<string, { nameKey: AppKey; columns: TemplateColumn[] }>
/** Column definitions named from the resources. Called when a board is
 *  created; from then on the names are the board's own data. */
export function namedColumns(columns: TemplateColumn[]): Array<{ name: string; terminal?: boolean }> {
  return columns.map(({ nameKey, terminal }) => ({ name: t(nameKey), ...(terminal ? { terminal } : {}) }))
}
