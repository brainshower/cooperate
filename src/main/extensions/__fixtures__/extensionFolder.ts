// Writes a fixture extension's folder for tests: its manifest plus the files
// the manifest names (entry page, guide, sample folder, upgrade module).

import fs from 'fs'
import path from 'path'

export const FIXTURE_UPGRADE = 'export function upgrade(fromVersion, item) {\n  return { ...item, records: item.records.map(record => record) }\n}\n'

export function writeExtensionFolder(folder: string, manifest: unknown, files: Record<string, string> = {}): string {
  fs.mkdirSync(folder, { recursive: true })
  const named = manifest as { guide?: string; frontend?: string; server?: unknown; data?: { sample?: string; upgrade?: string } }
  const all: Record<string, string> = {
    'manifest.json': `${JSON.stringify(manifest, null, 2)}\n`,
    ...(named.server ? {} : { [named.frontend ?? 'index.html']: '<!doctype html><title>Fixture</title><body><script src="./panel.js"></script></body>\n', 'panel.js': 'window.cooperate?.panel?.ready?.()\n' }),
    ...(named.guide ? { [named.guide]: 'Keep related things together.\n' } : {}),
    ...(named.data?.sample ? { [`${named.data.sample}/item.yaml`]: 'name: Sample\nkind: board\n' } : {}),
    ...(named.data?.upgrade ? { [named.data.upgrade]: FIXTURE_UPGRADE } : {}),
    ...files,
  }
  for (const [relative, content] of Object.entries(all)) {
    const file = path.join(folder, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
  return folder
}
