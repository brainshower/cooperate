// Coverage for bundledSkills: first-party catalog entries resolve to the REAL
// bundled skills/ dir (app.getAppPath() → repo root) with brand tokens filled;
// third-party entries, unbundled first-party entries, and unsafe names don't.

import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd() } }))

import { BRAND } from '../../shared/brand'
import type { SkillEntry } from '../../shared/skills'
import { bundledFilesForEntry, bundledSkillDir } from './bundledSkills'

function entry(path: string, firstParty: boolean): SkillEntry {
  return {
    id: `cate/${path.split('/').pop()}`,
    name: path.split('/').pop() ?? '',
    description: '',
    tags: [],
    format: 'skill-md',
    source: { repo: '0-AI-UG/cate', ref: 'main', path },
    provenance: 'curated',
    sourceId: 'cate',
    ...(firstParty ? { firstParty: true } : {}),
  }
}

describe('bundledSkills', () => {
  it('reads a first-party entry from the bundle with every companion file, tokens filled', async () => {
    const files = await bundledFilesForEntry(entry('resources/skills/cooperate-research', true))
    expect(files).not.toBeNull()
    const rel = files!.map((f) => f.relPath).sort()
    expect(rel).toContain('SKILL.md')
    expect(rel).toContain('workflows/execution-and-delegation.md')
    const md = files!.find((f) => f.relPath === 'SKILL.md')!.text!
    const execution = files!.find((f) => f.relPath === 'workflows/execution-and-delegation.md')!.text!
    const synthesis = files!.find((f) => f.relPath === 'workflows/synthesis-and-delivery.md')!.text!
    expect(md).toContain('name: cooperate-research')
    expect(md).toContain(`# ${BRAND.name} Research Workflow`)
    expect(md).toContain('`reason: bot-challenge` result is a confirmed bot check')
    expect(md).toContain('snapshot and retry the read once')
    expect(md).toContain('`rate_limit_pause({ seconds: 5 })`')
    expect(execution).toContain('## Blocked Pages: Bot Checks and Access Walls (tested)')
    expect(execution).toContain('do not retry or open another browser')
    expect(execution).toContain('take a fresh `browser_snapshot`, then retry the read once')
    expect(execution).toContain('call `rate_limit_pause({ seconds: 5 })`')
    expect(execution).toContain('retry the identical request once')
    expect(synthesis).toContain('each page you could not read because it was blocked or rate-limited')
    expect(md).not.toContain('{{brand.')
  })

  it('returns null for third-party entries, even when a same-named bundle exists', async () => {
    await expect(bundledFilesForEntry(entry('resources/skills/cooperate-research', false))).resolves.toBeNull()
  })

  it('returns null for a first-party entry this build does not ship', async () => {
    await expect(bundledFilesForEntry(entry('skills/not-bundled-here', true))).resolves.toBeNull()
  })

  it('rejects names that could escape the skills dir', () => {
    expect(bundledSkillDir('..')).toBeNull()
    expect(bundledSkillDir('../registry')).toBeNull()
    expect(bundledSkillDir('')).toBeNull()
    expect(bundledSkillDir('cooperate-cli')).not.toBeNull()
  })
})
