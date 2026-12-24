// Test Plan: cooperate-rename §4.1.8
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BRAND } from '../shared/brand'
import { swappedAppRoot, swappedBrandModule, SWAPPED_PINNED } from '../test/brandSwap'
import { makeTestTemp } from '../test/testTempFolder'

const home = vi.hoisted(() => ({ dir: '', appRoot: '' }))
vi.mock('electron', () => ({ app: { getAppPath: () => home.appRoot || process.cwd() } }))
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>()
  return { ...actual, default: { ...actual, homedir: () => home.dir }, homedir: () => home.dir }
})
vi.mock('./logger', () => ({ default: { info: vi.fn(), warn: vi.fn() } }))

describe('installBundledSkill', () => {
  beforeEach(async () => {
    home.dir = makeTestTemp('bundled-skill-')
    vi.resetModules()
  })
  afterEach(async () => {
    await fs.rm(home.dir, { recursive: true, force: true })
  })

  it('fills brand tokens in the copied skill and keeps the skill name', async () => {
    const { installBundledSkill } = await import('./installBundledSkill')
    await installBundledSkill('theme')
    const dest = path.join(home.dir, '.claude', 'skills', `${BRAND.pinned.skillPrefix}theme`)
    const skill = await fs.readFile(path.join(dest, 'SKILL.md'), 'utf8')
    expect(skill).toContain(`name: ${BRAND.pinned.skillPrefix}theme`)
    expect(skill).toContain(`# Authoring ${BRAND.name} Themes`)
    const example = JSON.parse(await fs.readFile(path.join(dest, 'examples', 'paper-light.cooperate-theme.json'), 'utf8'))
    expect(example.author).toBe(BRAND.name)
    for (const file of ['SKILL.md', 'theme.schema.json', 'examples/midnight-ember.cooperate-theme.json']) {
      await expect(fs.readFile(path.join(dest, file), 'utf8'), file).resolves.not.toContain('{{brand.')
    }
  })

  it('never overwrites a file the user already has', async () => {
    const dest = path.join(home.dir, '.claude', 'skills', `${BRAND.pinned.skillPrefix}map`)
    await fs.mkdir(dest, { recursive: true })
    await fs.writeFile(path.join(dest, 'SKILL.md'), 'my edits')
    const { installBundledSkill } = await import('./installBundledSkill')
    await installBundledSkill('map')
    await expect(fs.readFile(path.join(dest, 'SKILL.md'), 'utf8')).resolves.toBe('my edits')
  })

  describe('T-U-20.1.17 under a swapped registry', () => {
    beforeEach(() => {
      vi.doMock('../shared/brand', () => swappedBrandModule())
      home.appRoot = swappedAppRoot()
    })
    afterEach(async () => {
      vi.doUnmock('../shared/brand')
      await fs.rm(home.appRoot, { recursive: true, force: true })
      home.appRoot = ''
    })

    it('T-U-20.1.17 installs the theme and map skills under the configured prefix, with matching name: fields', async () => {
      const { installBundledSkill } = await import('./installBundledSkill')
      await installBundledSkill('theme')
      await installBundledSkill('map')
      const skills = path.join(home.dir, '.claude', 'skills')
      expect((await fs.readdir(skills)).sort()).toStrictEqual([`${SWAPPED_PINNED.skillPrefix}map`, `${SWAPPED_PINNED.skillPrefix}theme`])
      for (const slug of ['theme', 'map']) {
        const skill = await fs.readFile(path.join(skills, `${SWAPPED_PINNED.skillPrefix}${slug}`, 'SKILL.md'), 'utf8')
        expect(skill).toMatch(new RegExp(`^name: ${SWAPPED_PINNED.skillPrefix}${slug}$`, 'm'))
        expect(skill).not.toMatch(/^name: cate-/m)
        expect(skill).not.toContain('{{brand.')
      }
    })

    it('T-U-20.1.17 installs nothing when no bundled skill carries the configured name', async () => {
      await fs.rm(home.appRoot, { recursive: true, force: true })
      home.appRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'brand-swap-empty-'))
      const { installBundledSkill } = await import('./installBundledSkill')
      await installBundledSkill('theme')
      await expect(fs.readdir(path.join(home.dir, '.claude', 'skills'))).rejects.toMatchObject({ code: 'ENOENT' })
    })
  })
})
