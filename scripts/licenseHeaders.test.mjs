// License headers — the copyright and license comments of packages whose license asks for them are kept in the built code.
// NO-TRACE: License Notices Brief §4 (public repository project 4) has no Test Plan; EPL-2.0 §3.3 asks that elkjs's notices stay in every copy.
import { build } from 'esbuild'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { licenseHeadersEsbuildPlugin, licenseHeadersVitePlugin, markLicenseHeaders } from './licenseHeaders.mjs'
import { makeTestTemp } from './testTempFolder.mjs'

const HEADER = '/****\n * Copyright (c) 2017 Kiel University and others.\n * SPDX-License-Identifier: EPL-2.0\n ****/'

describe(markLicenseHeaders, () => {
  it('turns a block comment that holds a copyright or license into one minifiers keep', () => {
    expect(markLicenseHeaders(`${HEADER}\nvar a = 1;`)).toBe(`/*!***\n * Copyright (c) 2017 Kiel University and others.\n * SPDX-License-Identifier: EPL-2.0\n ****/\nvar a = 1;`)
  })

  it('leaves other comments, kept comments and comment-like text inside code alone', () => {
    const code = '/* plain note */\n/*! already kept, Copyright X */\nvar s = "/* Copyright in a string */";'
    expect(markLicenseHeaders(code)).toBe(code)
  })
})

describe('in a minified build', () => {
  let root
  beforeEach(() => { root = makeTestTemp('license-headers-') })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('keeps the header of a listed package and drops it for any other package', async () => {
    for (const name of ['elkjs', 'other']) {
      mkdirSync(path.join(root, 'node_modules', name, 'lib'), { recursive: true })
      writeFileSync(path.join(root, 'node_modules', name, 'lib', 'index.js'), `${HEADER}\nexport const ${name} = 1;\n`)
    }
    writeFileSync(path.join(root, 'entry.js'), 'import { elkjs } from "./node_modules/elkjs/lib/index.js"\nimport { other } from "./node_modules/other/lib/index.js"\nconsole.log(elkjs, other)\n')

    const result = await build({ entryPoints: [path.join(root, 'entry.js')], bundle: true, minify: true, write: false, legalComments: 'eof', plugins: [licenseHeadersEsbuildPlugin] })

    expect(result.outputFiles[0].text.match(/Kiel University/g)).toHaveLength(1)
  })

  it('puts the listed package\'s headers, as kept comments, at the end of each Vite chunk that holds its code, after minifying', () => {
    const plugin = licenseHeadersVitePlugin()
    plugin.transform(`${HEADER}\nvar elk = 1;`, '/repo/node_modules/elkjs/lib/elk.bundled.js')
    plugin.transform(`${HEADER}\nvar other = 1;`, '/repo/node_modules/other/index.js')
    const bundle = {
      'elk.js': { type: 'chunk', code: 'var x;', modules: { '/repo/node_modules/elkjs/lib/elk.bundled.js': {} } },
      'other.js': { type: 'chunk', code: 'var y;', modules: { '/repo/node_modules/other/index.js': {} } },
      'style.css': { type: 'asset', source: 'a{}' },
    }

    plugin.generateBundle({}, bundle)

    expect(bundle['elk.js'].code).toBe(`var x;\n/*!***\n * Copyright (c) 2017 Kiel University and others.\n * SPDX-License-Identifier: EPL-2.0\n ****/\n`)
    expect(bundle['other.js'].code).toBe('var y;')
  })

  it('keeps the headers when the CommonJS plugin later loads stub modules under the same file name', () => {
    const plugin = licenseHeadersVitePlugin()
    const file = '/repo/node_modules/elkjs/lib/elk.bundled.js'
    plugin.transform(`${HEADER}\nvar elk = 1;`, file)
    plugin.transform('var elk_bundled = {exports: {}};', `\0${file}?commonjs-module`)
    const bundle = { 'elk.js': { type: 'chunk', code: 'var x;', modules: { [`\0${file}?commonjs-module`]: {}, [file]: {} } } }

    plugin.generateBundle({}, bundle)

    expect(bundle['elk.js'].code.match(/Kiel University/g)).toHaveLength(1)
  })
})
