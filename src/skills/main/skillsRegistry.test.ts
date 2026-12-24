// Phase 20 (CoOperate Rename), REQ-023 (T-U-20.1.45). Test Plan: cooperate-rename
import { existsSync } from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SkillEntry, SkillSource } from '../../shared/skills'

const crawl = vi.hoisted(() => ({ listSkillsInRepo: vi.fn(), rawText: vi.fn() }))
const sourceState = vi.hoisted(() => ({ sources: [] as SkillSource[], token: undefined as string | undefined }))
const logger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn() }))
const bundle = vi.hoisted(() => ({ bundledFilesForEntry: vi.fn() }))

vi.mock('./githubCrawl', () => crawl)
vi.mock('./skillSources', () => ({
  listSources: () => sourceState.sources,
  getToken: () => sourceState.token,
}))
vi.mock('../../main/logger', () => ({ default: logger }))
vi.mock('./bundledSkills', () => bundle)

import { BRAND } from '../../shared/brand'
import { getMergedIndex, getPreview, refresh } from './skillsRegistry'

function skill(id: string, repo: string, path: string, provenance: 'curated' | 'user'): SkillEntry {
  return {
    id,
    name: id,
    description: id,
    tags: [],
    format: 'skill-md',
    source: { repo, ref: 'main', path },
    provenance,
    sourceId: repo,
  }
}

beforeEach(() => {
  refresh()
  sourceState.sources = [{ id: 'user-source', repo: 'user/repo' }]
  sourceState.token = 'github-token'
  crawl.listSkillsInRepo.mockReset().mockResolvedValue([])
  crawl.rawText.mockReset()
  bundle.bundledFilesForEntry.mockReset().mockResolvedValue(null)
  logger.info.mockReset()
  logger.warn.mockReset()
  vi.stubGlobal('fetch', vi.fn())
})

describe('skills catalog without the curated index', () => {
  it('T-U-20.1.45 makes no network fetch for a curated index, live or cached', async () => {
    await getMergedIndex()
    refresh()
    await getMergedIndex()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('T-U-20.1.45 the bundled upstream index is gone, and with it the registry folder and its sources.json', () => {
    const registryDir = path.resolve(__dirname, '../../../registry')
    expect(existsSync(path.join(registryDir, 'skills-index.json'))).toBe(false)
    expect(existsSync(path.join(registryDir, 'sources.json'))).toBe(false)
    expect(existsSync(registryDir)).toBe(false)
  })

  it('T-U-20.1.45 with no user sources the catalog is empty', async () => {
    sourceState.sources = []
    await expect(getMergedIndex()).resolves.toStrictEqual([])
    expect(crawl.listSkillsInRepo).not.toHaveBeenCalled()
  })
})

describe('skillsRegistry user sources (code kept, unreachable from the UI)', () => {
  it('deduplicates repo paths case-insensitively and caches the crawl', async () => {
    const first = skill('first', 'Owner/Repo', 'skills/demo', 'user')
    const duplicate = skill('dup', 'owner/repo', 'skills/demo', 'user')
    crawl.listSkillsInRepo.mockResolvedValue([first, duplicate])
    await expect(getMergedIndex()).resolves.toStrictEqual([first])
    await getMergedIndex()
    expect(crawl.listSkillsInRepo).toHaveBeenCalledTimes(1)
    expect(crawl.listSkillsInRepo).toHaveBeenCalledWith(sourceState.sources[0], 'github-token')
  })

  it('refresh invalidates the user cache', async () => {
    await getMergedIndex()
    refresh()
    await getMergedIndex()
    expect(crawl.listSkillsInRepo).toHaveBeenCalledTimes(2)
  })

  it('isolates a failed user source', async () => {
    sourceState.sources = [{ id: 'broken', repo: 'broken/repo' }, { id: 'working', repo: 'working/repo' }]
    const live = skill('live', 'working/repo', 'skills/live', 'user')
    crawl.listSkillsInRepo.mockImplementation(async (source: SkillSource) => {
      if (source.id === 'broken') throw new Error('rate limited')
      return [live]
    })
    await expect(getMergedIndex()).resolves.toStrictEqual([live])
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('live crawl failed'), 'broken/repo', expect.any(Error))
  })

  it('fills tokens in a first-party preview only', async () => {
    crawl.rawText.mockResolvedValue('# {{brand.name}} CLI')
    const entry = skill('own/cli', 'o/r', 'skills/cli', 'user')
    await expect(getPreview({ ...entry, firstParty: true })).resolves.toBe(`# ${BRAND.name} CLI`)
    await expect(getPreview(entry)).resolves.toBe('# {{brand.name}} CLI')
  })

  it('previews a bundled first-party skill from the bundle, not GitHub', async () => {
    bundle.bundledFilesForEntry.mockResolvedValue([{ relPath: 'SKILL.md', text: '# Bundled preview' }])
    const entry = { ...skill('cate/demo', 'o/r', 'skills/demo', 'user'), firstParty: true }
    await expect(getPreview(entry)).resolves.toBe('# Bundled preview')
    expect(crawl.rawText).not.toHaveBeenCalled()
  })
})
