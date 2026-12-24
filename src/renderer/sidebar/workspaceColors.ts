import { ACCENT_COLORS, ACCENT_COLOR_NAME_KEYS } from '../../shared/colors'
import type { NativeContextMenuItem } from '../../shared/electron-api'
import { t } from '../../shared/i18n'
export function workspaceColorItems(workspace: { color: string }): NativeContextMenuItem[] {
  const name = (color: string) => ACCENT_COLOR_NAME_KEYS[color] ? t(ACCENT_COLOR_NAME_KEYS[color]) : color
  return [
    { id: 'color:', label: workspace.color ? t('workspace:workspaceMenu.colorDefault') : t('workspace:workspaceMenu.colorDefaultSelected'), enabled: !!workspace.color },
    ...ACCENT_COLORS.map(color => ({
      id: `color:${color}`,
      label: color === workspace.color
        ? t('workspace:workspaceMenu.colorSelected', { name: name(color) })
        : name(color),
      enabled: color !== workspace.color,
    })),
  ]
}

/** Reading color is best effort; a status read must not prevent opening a menu. */
export async function actorMenuColor(workspaceId: string, actorId: string): Promise<string> {
  try { return (await window.electronAPI.actorList?.(workspaceId,actorId))?.find(actor => actor.id === actorId)?.color ?? '' } catch { return '' }
}
