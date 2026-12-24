import type { AppKey } from './i18n'

/** Tool labels are resource keys, resolved where they are shown. */
const key = <K extends AppKey>(k: K): K => k

/** In-repo, compile-time declarations for folder-backed CATE tools. Disabled
 * entries reserve their contract without advertising an unimplemented tool. */
export const TOOL_MANIFEST = {
  board: {
    enabled: true,
    panelType: 'kanban', labelKey: key('common:tools.board.label'), icon: 'Kanban',
    brandToken: 'panel-kanban', brandColor: '#5AC8B8', mutedColor: '#489e92',
    defaultSize: { width: 1010, height: 580 }, minimumSize: { width: 360, height: 360 },
    ghostBody: '<rect x="3" y="3" width="5" height="18" rx="1"/><rect x="10" y="3" width="5" height="12" rx="1"/><rect x="17" y="3" width="4" height="15" rx="1"/>',
    cliNamespace: 'board', hostNamespace: 'cate.board',
    permissions: { control: 'cliAgentControlEnabled', scope: 'coding-agent' }, piBundle: 'board',
    canvas: { newLabelKey: key('common:tools.board.new'), openLabelKey: key('common:tools.board.open') },
  },
  map: {
    enabled: true,
    panelType: 'map', labelKey: key('common:tools.map.label'), icon: 'TreeStructure',
    brandToken: 'panel-map', brandColor: '#A78BCA', mutedColor: '#A78BCA',
    defaultSize: { width: 1120, height: 580 }, minimumSize: { width: 360, height: 360 },
    ghostBody: '<path d="M12 3v6M5 15v-6h14v6"/><rect x="9" y="1" width="6" height="4"/><rect x="2" y="15" width="6" height="6"/><rect x="16" y="15" width="6" height="6"/>',
    cliNamespace: 'map', hostNamespace: 'cate.map',
    permissions: { control: 'cliAgentControlEnabled', scope: 'coding-agent' }, piBundle: 'map',
    canvas: { newLabelKey: key('common:tools.map.new'), openLabelKey: key('common:tools.map.open') },
  },
} as const
export type ToolId = keyof typeof TOOL_MANIFEST
type ToolEntry = { [Id in ToolId]: [Id, typeof TOOL_MANIFEST[Id]] }[ToolId]
export const ACTIVE_TOOLS = (Object.entries(TOOL_MANIFEST) as ToolEntry[]).filter((entry): entry is Extract<ToolEntry, [ToolId, { enabled: true }]> => entry[1].enabled)

export function toolForHostMethod(method: string) {
  return ACTIVE_TOOLS.find(([, tool]) => method.startsWith(`${tool.hostNamespace}.`))?.[1]
}
