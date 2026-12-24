// Test Plans: phase-3b-pi-runtime §4.4, cooperate-rename §4.1.3, cooperate-rename §4.1.9
import { BRAND } from '../../shared/brand'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { profileFolder, seedProfile } from './profileSeed'
import { parseSpawnRole } from './profileMirror'
import { swappedBrandModule, SWAPPED_PINNED } from '../../test/brandSwap'
import { makeTestTemp } from '../../test/testTempFolder'

describe('profile seeding', () => {
  let root: string
  let userData: string
  let source: string
  let profile: string
  const defaults = {
    'SYSTEM.md': 'Default system instructions\r\n',
    'agents/researcher.md': 'Default researcher\n',
    'agents/planner.md': 'Default planner\n',
    'agents/writer.md': 'Default writer\n',
  }
  const hash = (content: string): string => createHash('sha256').update(content).digest('hex')
  const readRecord = async (): Promise<Record<string, string>> =>
    JSON.parse(await fs.readFile(path.join(profile, '.seed.json'), 'utf8'))
  const write = async (folder: string, name: string, content: string): Promise<void> => {
    await fs.mkdir(path.dirname(path.join(folder, name)), { recursive: true })
    await fs.writeFile(path.join(folder, name), content)
  }

  beforeEach(async () => {
    root = makeTestTemp('profile-seed-')
    userData = path.join(root, 'userData')
    source = path.join(root, 'bundle')
    profile = path.join(userData, BRAND.pinned.agentDirName, 'profile')
    for (const [name, content] of Object.entries(defaults)) await write(source, name, content)
    await write(source, 'README.md', 'Bundled documentation only')
    await write(source, 'agents/notes.txt', 'Not a role')
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await fs.rm(root, { recursive: true, force: true })
  })

  it('fills brand tokens before hashing, so the record matches the seeded file', async () => {
    await write(source, 'SYSTEM.md', 'You work on the {{brand.name}} canvas.\n')
    await seedProfile(userData, source)
    const seeded = await fs.readFile(path.join(profile, 'SYSTEM.md'), 'utf8')
    expect(seeded).toBe(`You work on the ${BRAND.name} canvas.\n`)
    expect((await readRecord())['SYSTEM.md']).toBe(hash(seeded))
  })

  it('T-U-3b.4.15 seeds missing never-seeded defaults and records their exact byte hashes', async () => {
    expect(profileFolder(userData)).toBe(profile)
    await seedProfile(userData, source)
    for (const [name, content] of Object.entries(defaults)) {
      await expect(fs.readFile(path.join(profile, name))).resolves.toStrictEqual(Buffer.from(content))
    }
    await expect(readRecord()).resolves.toStrictEqual(Object.fromEntries(
      Object.entries(defaults).map(([name, content]) => [name, hash(content)]),
    ))
    expect((await fs.readdir(profile)).sort()).toStrictEqual(['.seed.json', 'SYSTEM.md', 'agents'])
    expect((await fs.readdir(path.join(profile, 'agents'))).sort())
      .toStrictEqual(['planner.md', 'researcher.md', 'writer.md'])
  })

  it('T-U-3b.4.16 refreshes byte-equal seeded files from a new bundle and updates their hashes', async () => {
    await seedProfile(userData, source)
    const expected = await readRecord()
    for (const name of ['SYSTEM.md', 'agents/researcher.md']) {
      await write(source, name, `Updated ${name}\n`)
      expected[name] = hash(`Updated ${name}\n`)
    }
    await seedProfile(userData, source)
    for (const name of ['SYSTEM.md', 'agents/researcher.md']) {
      await expect(fs.readFile(path.join(profile, name), 'utf8')).resolves.toBe(`Updated ${name}\n`)
    }
    await expect(readRecord()).resolves.toStrictEqual(expected)
  })

  it('upgrades untouched roles to inheritance while preserving a customized role', async () => {
    for (const name of ['researcher', 'planner', 'writer']) {
      await write(source, `agents/${name}.md`, `---\nname: ${name}\ndescription: Legacy ${name}\nspawnTools: [read, board_*]\n---\nLegacy rules.\n`)
    }
    await seedProfile(userData, source)
    const customized = '---\nname: custom\ndescription: User role\nspawnTools: [read]\n---\nMy own restrictions.\n'
    await write(profile, 'agents/custom.md', customized)
    // An edited bundled role must not silently gain permissions either.
    const restricted = (await fs.readFile(path.join(profile, 'agents/planner.md'), 'utf8')).replace('[read, board_*]', '[read]')
    await write(profile, 'agents/planner.md', restricted)
    await seedProfile(userData, path.resolve('src/agent/profile'))
    for (const name of ['researcher', 'writer']) {
      const role = parseSpawnRole(await fs.readFile(path.join(profile, `agents/${name}.md`), 'utf8'))
      expect(role.spawnTools).toBeUndefined()
    }
    await expect(fs.readFile(path.join(profile, 'agents/custom.md'), 'utf8')).resolves.toBe(customized)
    await expect(fs.readFile(path.join(profile, 'agents/planner.md'), 'utf8')).resolves.toBe(restricted)
  })

  it('T-U-3b.4.17 preserves edited files and their previous seed hashes during an upgrade', async () => {
    await seedProfile(userData, source)
    const record = await readRecord()
    for (const name of Object.keys(defaults)) {
      await write(profile, name, `User edited ${name}\n`)
      await write(source, name, `Upgrade ${name}\n`)
    }
    await seedProfile(userData, source)
    for (const name of Object.keys(defaults)) {
      await expect(fs.readFile(path.join(profile, name), 'utf8')).resolves.toBe(`User edited ${name}\n`)
    }
    await expect(readRecord()).resolves.toStrictEqual(record)
  })

  it('T-U-3b.4.18 respects previously seeded files that the user deleted', async () => {
    await seedProfile(userData, source)
    const record = await readRecord()
    for (const name of Object.keys(defaults)) await fs.unlink(path.join(profile, name))
    await seedProfile(userData, source)
    for (const name of Object.keys(defaults)) {
      await expect(fs.stat(path.join(profile, name))).rejects.toMatchObject({ code: 'ENOENT' })
    }
    await expect(readRecord()).resolves.toStrictEqual(record)
  })

  it('T-U-3b.4.19 never modifies, removes, or adopts a user-added role, even if a later bundle uses its name', async () => {
    await write(profile, 'agents/analyst.md', 'User analyst\n')
    await seedProfile(userData, source)
    await expect(fs.readFile(path.join(profile, 'agents/analyst.md'), 'utf8')).resolves.toBe('User analyst\n')
    await expect(readRecord()).resolves.not.toHaveProperty('agents/analyst.md')
    await write(source, 'agents/analyst.md', 'New bundled analyst\n')
    await seedProfile(userData, source)
    await expect(fs.readFile(path.join(profile, 'agents/analyst.md'), 'utf8')).resolves.toBe('User analyst\n')
    await expect(readRecord()).resolves.not.toHaveProperty('agents/analyst.md')
  })

  it('T-U-3b.4.20 rewrites the relative-path hash record only when a seed file is written', async () => {
    await seedProfile(userData, source)
    const recordPath = path.join(profile, '.seed.json')
    const previous = await readRecord()
    const originalTime = new Date('2000-01-01T00:00:00Z')
    await fs.utimes(recordPath, originalTime, originalTime)
    for (const name of Object.keys(defaults)) await write(profile, name, `Custom ${name}`)
    await seedProfile(userData, source)
    expect((await fs.stat(recordPath)).mtimeMs).toBe(originalTime.getTime())
    await expect(readRecord()).resolves.toStrictEqual(previous)
    await write(source, 'agents/new-role.md', 'New bundled role\n')
    await seedProfile(userData, source)
    expect((await fs.stat(recordPath)).mtimeMs).toBeGreaterThan(originalTime.getTime())
    await expect(readRecord()).resolves.toStrictEqual({ ...previous, 'agents/new-role.md': hash('New bundled role\n') })
  })
  it('AUX-3b.4.04 recovers a truncated seed record while preserving existing user files', async () => {
    const warn = vi.fn()
    await write(profile, '.seed.json', '{"SYSTEM.md": "abc')
    await write(profile, 'SYSTEM.md', 'User instructions')
    await seedProfile(userData, source, warn)
    await expect(fs.readFile(path.join(profile, 'SYSTEM.md'), 'utf8')).resolves.toBe('User instructions')
    for (const name of Object.keys(defaults).filter(name => name !== 'SYSTEM.md')) {
      await expect(fs.readFile(path.join(profile, name), 'utf8')).resolves.toBe(defaults[name as keyof typeof defaults])
    }
    await expect(readRecord()).resolves.toStrictEqual(Object.fromEntries(Object.entries(defaults)
      .filter(([name]) => name !== 'SYSTEM.md').map(([name, content]) => [name, hash(content)])))
    expect(warn).toHaveBeenCalledExactlyOnceWith(`[profile] invalid seed record: ${path.join(profile, '.seed.json')}; treating it as empty`)
  })
  it('AUX-3b.4.04 keeps the last valid seed record intact if atomic replacement fails', async () => {
    await seedProfile(userData, source)
    const recordPath = path.join(profile, '.seed.json')
    const previous = await fs.readFile(recordPath, 'utf8')
    const failure = Object.assign(new Error('seed record replacement denied'), { code: 'EACCES' })
    vi.spyOn(fs, 'rename').mockRejectedValue(failure)
    await expect(seedProfile(userData, source)).rejects.toBe(failure)
    await expect(fs.readFile(recordPath, 'utf8')).resolves.toBe(previous)
    expect((await fs.readdir(profile)).sort()).toStrictEqual(['.seed.json', 'SYSTEM.md', 'agents'])
  })

})

describe('T-U-20.1.05 seeded profile folder from the brand registry', () => {
  let root: string
  afterEach(async () => {
    vi.doUnmock('../../shared/brand')
    vi.resetModules()
    await fs.rm(root, { recursive: true, force: true })
  })
  it('T-U-20.1.05 seeds the profile into <userData>/<agent folder>/profile/ and nowhere else', async () => {
    root = makeTestTemp('profile-swap-')
    const userData = path.join(root, 'userData')
    const source = path.join(root, 'bundle')
    await fs.mkdir(path.join(source, 'agents'), { recursive: true })
    await fs.writeFile(path.join(source, 'SYSTEM.md'), 'System\n')
    await fs.writeFile(path.join(source, 'agents', 'writer.md'), 'Writer\n')
    vi.resetModules()
    vi.doMock(import('../../shared/brand'), () => swappedBrandModule())
    const mod = await import('./profileSeed')
    const expected = path.join(userData, SWAPPED_PINNED.agentDirName, 'profile')
    expect(mod.profileFolder(userData)).toBe(expected)
    await mod.seedProfile(userData, source)
    await expect(fs.readFile(path.join(expected, 'SYSTEM.md'), 'utf8')).resolves.toBe('System\n')
    await expect(fs.readdir(userData)).resolves.toStrictEqual([SWAPPED_PINNED.agentDirName])
  })
})

describe('T-U-20.1.20 the seeded profile names the configured command', () => {
  let root: string
  let userData: string
  let profile: string
  const hash = (content: string): string => createHash('sha256').update(content).digest('hex')
  const readRecord = async (): Promise<Record<string, string>> =>
    JSON.parse(await fs.readFile(path.join(profile, '.seed.json'), 'utf8'))
  beforeEach(async () => {
    root = makeTestTemp('profile-command-')
    userData = path.join(root, 'userData')
    profile = path.join(userData, BRAND.pinned.agentDirName, 'profile')
  })
  afterEach(async () => {
    vi.doUnmock('../../shared/brand')
    vi.resetModules()
    await fs.rm(root, { recursive: true, force: true })
  })
  const bundled = path.resolve('src/agent/profile')
  /** The real registry with only the command renamed, so the profile folder stays put. */
  const commandOnlyModule = () => {
    const brand = { ...BRAND, pinned: { ...BRAND.pinned, cliCommand: SWAPPED_PINNED.cliCommand } }
    const fill = (text: string): string => text.replace(/\{\{brand\.([\w.]+)\}\}/g, (token, keyPath: string) => {
      const value = keyPath.split('.').reduce<unknown>((node, key) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined), brand)
      return typeof value === 'string' ? value : token
    })
    return { BRAND: brand, applyBrandTokens: fill }
  }
  const seedWith = async (module: () => Record<string, unknown>): Promise<void> => {
    vi.resetModules()
    vi.doMock(import('../../shared/brand'), module)
    try {
      const mod = await import('./profileSeed')
      await mod.seedProfile(userData, bundled)
    } finally {
      vi.doUnmock('../../shared/brand')
      vi.resetModules()
    }
  }
  const profileFiles = async (): Promise<string[]> => ['SYSTEM.md', ...(await fs.readdir(path.join(bundled, 'agents'))).filter(name => name.endsWith('.md')).map(name => `agents/${name}`)]

  it('T-U-20.1.20 SYSTEM.md and every agents/*.md name the configured command, and the source spells no command', async () => {
    await seedWith(() => swappedBrandModule())
    const seeded = path.join(userData, SWAPPED_PINNED.agentDirName, 'profile')
    const files = await profileFiles()
    expect(files.length).toBeGreaterThan(2)
    let naming = 0
    for (const file of files) {
      const source = await fs.readFile(path.join(bundled, file), 'utf8')
      const text = await fs.readFile(path.join(seeded, file), 'utf8')
      expect(source, file).not.toMatch(/`cate[ `]/)
      expect(text, file).not.toMatch(/`cate[ `]/)
      expect(text, file).not.toContain('{{brand.')
      if (source.includes('{{brand.pinned.cliCommand}}')) {
        naming += 1
        expect(text, file).toContain(`\`${SWAPPED_PINNED.cliCommand} `)
      }
    }
    // SYSTEM.md and the worker roles all tell the agent how to run the command.
    expect(naming).toBeGreaterThanOrEqual(files.length - 1)
  })

  it('T-U-20.1.20 an untouched seeded file is refreshed when the command name changes; an edited one is left alone', async () => {
    await seedProfile(userData, bundled)
    const before = await readRecord()
    const edited = 'agents/writer.md'
    const mine = `${await fs.readFile(path.join(profile, edited), 'utf8')}\nMy own rule.\n`
    await fs.writeFile(path.join(profile, edited), mine)

    await seedWith(commandOnlyModule)

    const system = await fs.readFile(path.join(profile, 'SYSTEM.md'), 'utf8')
    expect(system).toContain(`\`${SWAPPED_PINNED.cliCommand} context\``)
    expect(system).not.toContain(`\`${BRAND.pinned.cliCommand} context\``)
    const after = await readRecord()
    expect(after['SYSTEM.md']).toBe(hash(system))
    expect(after['SYSTEM.md']).not.toBe(before['SYSTEM.md'])
    const planner = await fs.readFile(path.join(profile, 'agents/planner.md'), 'utf8')
    expect(planner).toContain(`\`${SWAPPED_PINNED.cliCommand} panel close\``)
    // The edited role keeps the user's text, the old name in it, and its old seed hash.
    await expect(fs.readFile(path.join(profile, edited), 'utf8')).resolves.toBe(mine)
    expect(after[edited]).toBe(before[edited])
  })
})
