import { PROJECT_DIR } from '../../shared/brandFolders'
const INTERNAL_FOLDERS = new Set([PROJECT_DIR, '.agents', '.claude', '.codex', '.cursor', '.grok', '.opencode', '.pi'])

/** Paths omitted from the agent Overview Files section, independent of explorer settings. */
export function isOverviewInternalFile(file: string): boolean {
  const parts = file.replaceAll('\\', '/').split('/')
  return parts.slice(0, -1).some(part => INTERNAL_FOLDERS.has(part))
    // A chat's events file, `<session>.jsonl.events.jsonl` (the full ending, so a
    // project's own `*.events.jsonl` still shows).
    || parts.at(-1)?.endsWith('.jsonl.events.jsonl') === true
}
