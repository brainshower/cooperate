// What kind of file a read or write was for (REQ-073 AC1): CoOperate's own files in a workspace's
// project folder (PROJECT_DIR) by their name or type, anything else as a workspace file. A closed list, so
// a counter never carries a path or a file's own name.

import { AGENT_DIR, PROJECT_DIR } from '../../shared/brandFolders'

/** CoOperate's own files at the top of the project folder, counted by their name (a `.bak` with them). */
const NAMED = ['session.json', 'workspace.json', 'chats.json', 'skills.json', 'skills-generated.json'] as const
/** The folders in the project folder, by what their files are. */
const FOLDERS = {
  boards: 'board', maps: 'map', artifacts: 'artifact', extensions: 'extension data', sources: 'source', voice: 'voice',
} as const
export const FILE_KINDS = [
  ...NAMED, 'board card', 'board history', ...Object.values(FOLDERS), 'agent session', 'agent settings',
  'project state file', 'workspace file', 'unknown',
] as const
export type FileKind = typeof FILE_KINDS[number]

export function fileKindOf(path: unknown): FileKind {
  if (typeof path !== 'string' || !path) return 'unknown'
  const parts = path.split(/[\\/]+/)
  const at = parts.lastIndexOf(PROJECT_DIR)
  if (at < 0 || at === parts.length - 1) return 'workspace file'
  const inside = parts.slice(at + 1)
  if (inside.includes('..')) return 'project state file'
  const [top] = inside
  if (inside.length === 1) return NAMED.find(name => top === name || top === `${name}.bak`) ?? 'project state file'
  if (top === 'boards') {
    const file = inside[inside.length - 1]
    if (inside.includes('.history')) return 'board history'
    return file.endsWith('.card.md') ? 'board card' : 'board'
  }
  if (top === AGENT_DIR) return inside[1] === 'sessions' ? 'agent session' : 'agent settings'
  return Object.hasOwn(FOLDERS, top) ? FOLDERS[top as keyof typeof FOLDERS] : 'project state file'
}
