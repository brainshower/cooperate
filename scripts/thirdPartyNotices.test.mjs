// Third-party notices — what the app ships, the license each part is used under, and the generated notices file.
// NO-TRACE: License Notices Brief §4 (public repository project 4) has no Test Plan; the behaviors are the brief's steps 1, 2, 3 and 5.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { makeTestTemp } from './testTempFolder.mjs'
import {
  appPackageKeys,
  compareNotices,
  licenseProblem,
  lockKeyOf,
  renderNotices,
  resolveEntries,
  splitCopyright,
  withPlatformBuilds,
} from './thirdPartyNotices.mjs'

const MIT = (who) => `MIT License\n\nCopyright (c) 2020 ${who}\n\nPermission is hereby granted, free of charge, to any person obtaining a copy.\n`

let root
beforeEach(() => { root = makeTestTemp('third-party-notices-') })
afterEach(() => rmSync(root, { recursive: true, force: true }))

function writePackage(key, { name = key.split('node_modules/').pop(), version = '1.0.0', license = 'MIT', files = { LICENSE: MIT(name) } } = {}) {
  const dir = path.join(root, key)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version, license }))
  for (const [file, text] of Object.entries(files)) writeFileSync(path.join(dir, file), text)
  return dir
}

describe('what the app packs in its node_modules', () => {
  const lock = {
    packages: {
      '': { dependencies: { a: '1', mermaid: '1' }, optionalDependencies: { opt: '1' }, devDependencies: { devtool: '1' } },
      'node_modules/a': { version: '1.0.0', dependencies: { b: '2' } },
      'node_modules/b': { version: '1.0.0' },
      'node_modules/a/node_modules/b': { version: '2.0.0', dependencies: { c: '1' } },
      'node_modules/c': { version: '1.0.0' },
      'node_modules/mermaid': { version: '1.0.0', dependencies: { khroma: '1' } },
      'node_modules/khroma': { version: '1.0.0' },
      'node_modules/opt': { version: '1.0.0', optional: true },
      'node_modules/devtool': { version: '1.0.0', dev: true, dependencies: { b: '1' } },
    },
  }

  it('follows production and optional dependencies the way Node resolves them, and leaves out dev-only packages', () => {
    const keys = appPackageKeys(lock, { leftOut: [] })

    expect([...keys].sort()).toStrictEqual([
      'node_modules/a', 'node_modules/a/node_modules/b', 'node_modules/c', 'node_modules/khroma', 'node_modules/mermaid', 'node_modules/opt',
    ])
  })

  it('leaves out a window-only package but keeps the packages it depends on', () => {
    const keys = appPackageKeys(lock, { leftOut: ['mermaid'] })

    expect(keys).not.toContain('node_modules/mermaid')
    expect(keys).toContain('node_modules/khroma')
  })
})

describe('platform builds', () => {
  it('lists every platform build of a package whose host build ships', () => {
    const lock = {
      packages: {
        'node_modules/watcher': { version: '2.0.0', optionalDependencies: { 'watcher-darwin-arm64': '2', 'watcher-linux-x64': '2' } },
        'node_modules/watcher-darwin-arm64': { version: '2.0.0', os: ['darwin'], cpu: ['arm64'], optional: true },
        'node_modules/watcher-linux-x64': { version: '2.0.0', os: ['linux'], cpu: ['x64'], optional: true },
        'node_modules/other': { version: '1.0.0' },
      },
    }

    const keys = withPlatformBuilds(new Set(['node_modules/watcher-darwin-arm64', 'node_modules/other']), lock)

    expect([...keys].sort()).toStrictEqual(['node_modules/other', 'node_modules/watcher-darwin-arm64', 'node_modules/watcher-linux-x64'])
  })
})

describe('the package a bundled file came from', () => {
  it.each([
    ['/repo/node_modules/react/index.js', 'node_modules/react'],
    ['../../node_modules/@scope/pkg/dist/x.js', 'node_modules/@scope/pkg'],
    ['/repo/node_modules/a/node_modules/b/lib/c.js', 'node_modules/a/node_modules/b'],
    ['\u0000/repo/node_modules/a/x.js?commonjs-module', 'node_modules/a'],
    ['/repo/src/main/index.ts', null],
  ])('%s is %s', (file, key) => {
    expect(lockKeyOf(file)).toBe(key)
  })
})

describe('which licenses need a decision', () => {
  it.each(['MIT', 'Apache-2.0', '(MIT AND Zlib)', 'MIT AND ISC AND BSD-3-Clause', 'BlueOak-1.0.0', 'Python-2.0'])('accepts the permissive license %s', (license) => {
    expect(licenseProblem(license, {})).toBeNull()
  })

  it('asks which side of an either-or license is taken, and accepts a recorded choice of one of its sides', () => {
    expect(licenseProblem('(MPL-2.0 OR Apache-2.0)', {})).toMatch(/choose/)
    expect(licenseProblem('(MPL-2.0 OR Apache-2.0)', { license: 'Apache-2.0', chosen: 'Taken: Apache-2.0.' })).toBeNull()
    expect(licenseProblem('(MPL-2.0 OR Apache-2.0)', { license: 'GPL-3.0', chosen: 'x' })).toMatch(/not one of/)
  })

  it.each(['EPL-2.0', 'LGPL-3.0-or-later', 'GPL-3.0', 'MPL-2.0', 'CC-BY-SA-4.0', 'BSD', undefined])('stops on %s until a decision is recorded', (license) => {
    expect(licenseProblem(license, {})).not.toBeNull()
  })

  it('accepts a copyleft license with a recorded decision', () => {
    expect(licenseProblem('EPL-2.0', { approved: 'Kept with its notice (Matt, 2026-12-22).' })).toBeNull()
  })
})

describe('copyright lines', () => {
  it('takes the copyright lines out of a license text and leaves the terms', () => {
    const { copyright, body } = splitCopyright(MIT('Ada Lovelace'))

    expect(copyright).toStrictEqual(['Copyright (c) 2020 Ada Lovelace'])
    expect(body).toBe('MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy.')
  })

  it('keeps license terms whose wrapped lines start with the word copyright', () => {
    const terms = '(c) You must retain, in the Source form\ngrant to You a perpetual, worldwide\ncopyright license to reproduce the Work\nCOPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"\nCopyright notices must be kept.'
    const { copyright, body } = splitCopyright(`Copyright 2024 Acme Inc.\n(c) 1995 Jean-loup Gailly\n${terms}`)

    expect(copyright).toStrictEqual(['Copyright 2024 Acme Inc.', '(c) 1995 Jean-loup Gailly'])
    expect(body).toBe(terms)
  })

  it('keeps license wording that only mentions copyright, and drops template lines from the copyright list', () => {
    const { copyright, body } = splitCopyright('Copyright [yyyy] [name of copyright owner]\nThe above copyright notice shall be included.')

    expect(copyright).toStrictEqual([])
    expect(body).toBe('The above copyright notice shall be included.')
  })
})

describe('notice entries', () => {
  it('reads the license and notice files of each package, with the version and license from the lock', () => {
    const dir = writePackage('node_modules/a', { files: { LICENSE: MIT('A'), NOTICE: 'A notice' } })

    const { entries, problems } = resolveEntries([{ name: 'a', version: '1.0.0', license: 'MIT', dir, sources: ['app'] }], { overrides: {}, appRoot: root })

    expect(problems).toStrictEqual([])
    expect(entries[0].files.map(f => f.name)).toStrictEqual(['LICENSE', 'NOTICE'])
  })

  it('reports a package with no license text, and takes the text from the hand-kept folder when one is named', () => {
    const dir = writePackage('node_modules/bare', { files: {} })
    mkdirSync(path.join(root, 'resources', 'licenses'), { recursive: true })
    writeFileSync(path.join(root, 'resources', 'licenses', 'bare.txt'), MIT('Bare'))
    const pkg = { name: 'bare', version: '1.0.0', license: 'MIT', dir, sources: ['app'] }

    expect(resolveEntries([pkg], { overrides: {}, appRoot: root }).problems).toStrictEqual([expect.stringMatching(/bare 1\.0\.0.*no license text/)])
    const { entries, problems } = resolveEntries([pkg], { overrides: { bare: { files: ['resources/licenses/bare.txt'] } }, appRoot: root })
    expect(problems).toStrictEqual([])
    expect(entries[0].files[0].text).toBe(MIT('Bare'))
  })

  it('uses the chosen side of an either-or license and only that side\'s file', () => {
    const dir = writePackage('node_modules/purify', { license: '(MPL-2.0 OR Apache-2.0)', files: { LICENSE: 'Apache text', 'LICENSE-MPL': 'MPL text' } })
    const overrides = { purify: { license: 'Apache-2.0', files: ['LICENSE'], chosen: 'Offered as MPL-2.0 or Apache-2.0; taken under Apache-2.0.' } }

    const { entries } = resolveEntries([{ name: 'purify', version: '1.0.0', license: '(MPL-2.0 OR Apache-2.0)', dir, sources: ['app'] }], { overrides, appRoot: root })

    expect(entries[0]).toMatchObject({ license: 'Apache-2.0', offered: '(MPL-2.0 OR Apache-2.0)', files: [{ name: 'LICENSE', text: 'Apache text' }] })
  })

  it('reports a package that a version-specific decision no longer matches', () => {
    const dir = writePackage('node_modules/elk', { license: 'EPL-2.0', files: { 'LICENSE.md': 'EPL' } })

    const { problems } = resolveEntries([{ name: 'elk', version: '0.10.0', license: 'EPL-2.0', dir, sources: ['app'] }], { overrides: { 'elk@0.9.3': { approved: 'Kept.' } }, appRoot: root })

    expect(problems).toStrictEqual([expect.stringMatching(/elk 0\.10\.0.*EPL-2\.0/)])
  })
})

describe('the notices file', () => {
  const entry = (name, version, who, extra = {}) => ({ name, version, license: 'MIT', sources: ['app'], files: [{ name: 'LICENSE', text: MIT(who) }], ...extra })

  it('puts the upstream projects first, groups identical license terms, and lists each package with its copyright line', () => {
    const text = renderNotices({
      upstream: [{ name: 'Cate', version: 'fork point', license: 'MIT', source: 'https://github.com/0-AI-UG/cate', files: [{ name: 'cate.txt', text: MIT('0-AI UG') }] }],
      others: [],
      entries: [entry('zeta', '1.0.0', 'Zeta'), entry('alpha', '2.0.0', 'Alpha')],
    })

    expect(text.indexOf('Cate')).toBeLessThan(text.indexOf('alpha'))
    expect(text.indexOf('* alpha 2.0.0')).toBeLessThan(text.indexOf('* zeta 1.0.0'))
    expect(text.match(/Permission is hereby granted/g)).toHaveLength(2)
    expect(text).toContain('Copyright (c) 2020 Alpha')
    expect(text).toContain('Copyright (c) 2020 Zeta')
  })

  it('lists the Pi packages under the upstream projects, not among the other packages', () => {
    const text = renderNotices({ upstream: [{ name: 'Pi', version: '0.87.1', license: 'MIT', packagePrefix: '@earendil-works/', files: [{ name: 'pi.txt', text: MIT('Mario Zechner') }] }], others: [], entries: [entry('@earendil-works/pi-ai', '0.87.1', 'Mario Zechner'), entry('alpha', '1.0.0', 'A')] })

    expect(text.indexOf('* @earendil-works/pi-ai 0.87.1')).toBeLessThan(text.indexOf('NPM PACKAGES'))
    expect(text.match(/\* @earendil-works\/pi-ai/g)).toHaveLength(1)
  })

  it('is plain text, with no Markdown', () => {
    const text = renderNotices({ upstream: [], others: [], entries: [entry('alpha', '1.0.0', 'A')] })

    expect(text).not.toMatch(/^#|```|^\|/m)
  })

  it('names the license a package is taken under, and what it was offered under', () => {
    const text = renderNotices({ upstream: [], others: [], entries: [entry('purify', '3.0.0', 'Cure', { license: 'Apache-2.0', offered: '(MPL-2.0 OR Apache-2.0)' })] })

    expect(text).toContain('* purify 3.0.0 (Apache-2.0, offered as (MPL-2.0 OR Apache-2.0))')
  })

  it('lists agent-browser\'s Rust crates in their own section, in a form the npm package check doesn\'t read', () => {
    const crates = { package: 'agent-browser', version: '0.33.0', ref: 'v0.33.0', commit: '1ed371f', entries: [entry('url', '2.5.0', 'Servo', { offered: 'MIT OR Apache-2.0', note: 'Rust crate in agent-browser 0.33.0' })] }
    const text = renderNotices({ upstream: [], others: [], entries: [entry('url', '0.11.0', 'Node')], crates })

    expect(text.indexOf('RUST CRATES IN AGENT-BROWSER')).toBeGreaterThan(text.indexOf('NPM PACKAGES'))
    expect(text.indexOf('RUST CRATES IN AGENT-BROWSER')).toBeLessThan(text.indexOf('\nLICENSE TEXTS\n'))
    expect(text).toContain('Cargo.lock at v0.33.0 (commit 1ed371f)')
    expect(text).toContain('  - url 2.5.0 (MIT, offered as MIT OR Apache-2.0) [text 1]')
    expect(text).toContain('  - url 2.5.0 (Rust crate in agent-browser 0.33.0)')
    expect(text.match(/Permission is hereby granted/g)).toHaveLength(1)
    expect(compareNotices(text, text.replace('url 2.5.0 (MIT', 'url 2.4.0 (MIT'))).toStrictEqual([
      'THIRD_PARTY_NOTICES.txt is out of date: a license text or entry changed. Run npm run licenses:write.',
    ])
  })

  it('is the same text on every run', () => {
    const input = { upstream: [], others: [], entries: [entry('b', '1.0.0', 'B'), entry('a', '1.0.0', 'A')] }

    expect(renderNotices(input)).toBe(renderNotices({ ...input, entries: [...input.entries].reverse() }))
  })
})

describe('the check', () => {
  const file = (rows) => `NPM PACKAGES\n\n${rows.map(([n, v]) => `  * ${n} ${v} (MIT) [text 1]`).join('\n')}\n`

  it('passes when the file is what would be generated', () => {
    expect(compareNotices(file([['a', '1.0.0']]), file([['a', '1.0.0']]))).toStrictEqual([])
  })

  it('names a package that ships with no entry, an entry that no longer ships, and a version that differs', () => {
    const expected = file([['a', '1.0.0'], ['b', '2.0.0'], ['new', '1.0.0']])
    const actual = file([['a', '1.0.0'], ['b', '1.9.0'], ['gone', '1.0.0']])

    expect(compareNotices(expected, actual)).toStrictEqual([
      'new 1.0.0 ships but has no entry in THIRD_PARTY_NOTICES.txt.',
      'gone 1.0.0 has an entry but no longer ships.',
      'b ships as 2.0.0, but the entry says 1.9.0.',
    ])
  })

  it('reports a changed license text when the package list is the same', () => {
    expect(compareNotices(`${file([['a', '1.0.0']])}new text`, file([['a', '1.0.0']]))).toStrictEqual([
      'THIRD_PARTY_NOTICES.txt is out of date: a license text or entry changed. Run npm run licenses:write.',
    ])
  })
})
