import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdirSync, rmSync, writeFileSync } from 'fs'
import path from 'path'
import {
  compilePanelModule, exportedNames, isPanelModule, kitImportResolver, kitModuleNotAvailable, loadExtensionKit, rewriteImports,
  stylesheetModule, throwingModule,
} from './extensionKitServing'
import { BRAND } from '../../shared/brand'
import { makeTestTemp } from '../../test/testTempFolder'

const KIT = '/ext/tok/__kit/'
const MODULES = {
  react: 'modules/react.js',
  'react/jsx-runtime': 'modules/react.jsx-runtime.js',
  'react-dom/client': 'modules/react-dom.client.js',
  recharts: 'modules/recharts.js',
  '@/components/ui/button': 'modules/components.ui.button.js',
  '@/lib/utils': 'modules/lib.utils.js',
}
const resolve = kitImportResolver(KIT, MODULES)
const rewrite = (code: string): string => rewriteImports(code, resolve)

describe('pointing a panel\'s imports at the kit', () => {
  it('T-U-065 static imports of kit names go to the built kit files', () => {
    expect(rewrite(`import React, { useState } from 'react'`)).toBe(`import React, { useState } from '/ext/tok/__kit/modules/react.js'`)
    expect(rewrite(`import * as Recharts from "recharts";`)).toBe(`import * as Recharts from "/ext/tok/__kit/modules/recharts.js";`)
    expect(rewrite(`import {Button}from'@/components/ui/button'`)).toBe(`import {Button}from'/ext/tok/__kit/modules/components.ui.button.js'`)
    expect(rewrite(`import {\n  Button,\n  buttonVariants as variants,\n} from '@/components/ui/button'\nconst a = 1`))
      .toBe(`import {\n  Button,\n  buttonVariants as variants,\n} from '/ext/tok/__kit/modules/components.ui.button.js'\nconst a = 1`)
    expect(rewrite(`import 'react'`)).toBe(`import '/ext/tok/__kit/modules/react.js'`)
    // The spellings the artifact frame accepts.
    expect(rewrite(`import { Button } from '@/components/ui/button.jsx'`)).toBe(`import { Button } from '/ext/tok/__kit/modules/components.ui.button.js'`)
  })

  it('T-U-065 re-exports and dynamic imports are rewritten too', () => {
    expect(rewrite(`export { Button } from '@/components/ui/button'`)).toBe(`export { Button } from '/ext/tok/__kit/modules/components.ui.button.js'`)
    expect(rewrite(`export * from 'recharts'`)).toBe(`export * from '/ext/tok/__kit/modules/recharts.js'`)
    expect(rewrite(`export * as charts from "recharts"`)).toBe(`export * as charts from "/ext/tok/__kit/modules/recharts.js"`)
    expect(rewrite(`const charts = await import('recharts')`)).toBe(`const charts = await import('/ext/tok/__kit/modules/recharts.js')`)
    expect(rewrite(`lazy(() => import( "recharts" ))`)).toBe(`lazy(() => import( "/ext/tok/__kit/modules/recharts.js" ))`)
  })

  it('T-U-065 relative imports, absolute paths and URLs are left to the browser', () => {
    for (const line of [
      `import { Chart } from './Chart'`, `import x from '../lib/x.js'`, `import y from '/ext/abc/y.js'`, `export * from './parts'`,
      `const m = await import('./late.jsx')`, `import z from 'https://cdn.example.com/z.js'`,
    ]) expect(rewrite(line)).toBe(line)
  })

  it('T-U-065 a stylesheet imported from a module becomes a module that links it', () => {
    expect(rewrite(`import './panel.css'`)).toBe(`import './panel.css?module'`)
    expect(stylesheetModule()).toContain(`link.rel = 'stylesheet'`)
    expect(stylesheetModule()).toContain('import.meta.url')
  })

  it('T-U-065 comments, strings, templates and regular expressions are not touched', () => {
    const code = [
      `// import x from 'react'`,
      `/* import('recharts')\n   export * from 'react' */`,
      `const a = "import x from 'react'"`,
      `const b = 'see import("recharts") for more'`,
      'const c = `import y from \'react\' ${ nested(`import("react")`) } import("recharts")`',
      `const d = /import\\('react'\\)/.test(a)`,
      `const e = total / count / import_('react')`,
      `obj.import('react')`,
      `const exportName = 'x', importer = 1`,
      `const f = a.replace(/["']/g, '') + \`\${b}\``,
    ].join('\n')
    expect(rewrite(code)).toBe(code)
    expect(rewrite(`${code}\nimport React from 'react'`)).toBe(`${code}\nimport React from '/ext/tok/__kit/modules/react.js'`)
  })

  it('T-U-065 an import outside the kit goes to a module that throws, with nothing imported from it', () => {
    expect(rewrite(`import * as d3 from 'd3'`)).toBe(`import "/ext/tok/__kit/unavailable.js?name=d3"`)
    expect(rewrite(`import {\n  a,\n  b,\n} from '@scope/pkg'\nnext()`)).toBe(`import "/ext/tok/__kit/unavailable.js?name=%40scope%2Fpkg"\n\n\n\nnext()`)
    expect(rewrite(`export { x } from 'lodash'`)).toBe(`import "/ext/tok/__kit/unavailable.js?name=lodash"`)
    expect(rewrite(`import fs from 'node:fs'`)).toBe(`import "/ext/tok/__kit/unavailable.js?name=node%3Afs"`)
    expect(rewrite(`const d3 = await import('d3')`)).toBe(`const d3 = await import('/ext/tok/__kit/unavailable.js?name=d3')`)
    // The frame's own data hook is not part of the kit.
    expect(rewrite(`import { useArtifactData } from 'artifact'`)).toBe(`import "/ext/tok/__kit/unavailable.js?name=artifact"`)
    expect(() => new Function(throwingModule(kitModuleNotAvailable('d3')))()).toThrow(
      `module not available: d3. Extensions can only use the libraries bundled with ${BRAND.name}.`)
  })
})

describe('compiling a panel\'s source file', () => {
  it('T-U-065 JSX compiles to the automatic runtime, imported from the kit', () => {
    const out = compilePanelModule(
      `import { Button } from '@/components/ui/button'\nexport default function App() {\n  return <Button className="m-2">Go</Button>\n}\n`, 'App.jsx', resolve)
    expect(out).toContain(`from '/ext/tok/__kit/modules/components.ui.button.js'`)
    expect(out).toMatch(/import \{jsx as _jsx\} from ['"]\/ext\/tok\/__kit\/modules\/react\.jsx-runtime\.js['"]/)
    expect(out).toContain('export default function App()')
    expect(out).not.toContain('<Button')
    expect(out).not.toContain('require(')
    // Line numbers survive, so a run-time error points at the source line.
    expect(out.split('\n')[2]).toContain('_jsx(Button')
  })

  it('T-U-065 TypeScript types are removed from .ts and .tsx, and .jsx may carry them as an artifact may', () => {
    const ts = compilePanelModule(`import type { Row } from './types'\nexport const total = <T extends Row>(rows: T[]): number => rows.length\ninterface Local { a: string }\n`, 'lib/total.ts', resolve)
    expect(ts).toContain('export const total = (rows) => rows.length')
    expect(ts).not.toContain('interface')
    expect(ts).not.toContain('./types')
    const tsx = compilePanelModule(`import { useState } from 'react'\nexport function Count({ start }: { start: number }) {\n  const [n] = useState<number>(start)\n  return <b>{n}</b>\n}\n`, 'Count.tsx', resolve)
    expect(tsx).toContain(`from '/ext/tok/__kit/modules/react.js'`)
    expect(tsx).toContain('useState(start)')
    expect(compilePanelModule(`const n: number = 1\nexport default () => <i>{n}</i>\n`, 'a.jsx', resolve)).toContain('const n = 1')
  })

  it('T-U-065 a plain .js module is served as written, with only its bare imports changed', () => {
    const source = `import { clsx } from 'clsx'\nimport { cn } from '@/lib/utils'\nexport const cls = (a) => cn(a) // <not jsx>\n`
    expect(compilePanelModule(source, 'cls.js', resolve)).toBe(
      `import "/ext/tok/__kit/unavailable.js?name=clsx"\nimport { cn } from '/ext/tok/__kit/modules/lib.utils.js'\nexport const cls = (a) => cn(a) // <not jsx>\n`)
    expect(isPanelModule('a/b/main.JSX')).toBe(true)
    for (const file of ['x.tsx', 'x.ts', 'x.js', 'x.mjs']) expect(isPanelModule(file)).toBe(true)
    for (const file of ['x.css', 'x.json', 'index.html', 'x.svg', 'x']) expect(isPanelModule(file)).toBe(false)
  })

  it('T-U-065 a file that does not compile becomes a module that throws its file and line', () => {
    const source = `import { useState } from 'react'\nexport function Broken() {\n  return <div>\n}\nexport const other = 1\nexport default Broken\n`
    const out = compilePanelModule(source, 'parts/Broken.jsx', resolve)
    let thrown = ''
    try { new Function(out.replace(/^export .*$/gm, ''))() } catch (error) { thrown = (error as Error).message }
    expect(thrown).toMatch(/^parts\/Broken\.jsx:\d+: /)
    expect(Number(/:(\d+):/.exec(thrown)![1])).toBeGreaterThanOrEqual(3)
    expect(thrown).not.toContain('Error transforming')
    // It still exports what the file meant to, so the importing file links and
    // this error, not a missing-export one, is what the console shows.
    expect(out).toContain('export const Broken = undefined, other = undefined;')
    expect(out).toContain('export default undefined;')
  })

  it('T-U-065 exported names are read loosely from a source file', () => {
    expect(exportedNames(`export const a = 1\nexport async function b() {}\nexport class C {}\nexport { d, e as f }\nexport default 1\nconst g = 2`).sort())
      .toStrictEqual(['C', 'a', 'b', 'd', 'default', 'f'])
    expect(exportedNames('const a = 1')).toStrictEqual([])
    expect(throwingModule('x', ['default', 'a', 'not-a-name'])).toBe('throw new Error("x");\nexport const a = undefined;\nexport default undefined;\n')
  })
})

describe('the built kit folder', () => {
  let dir: string
  let outside: string
  beforeAll(() => {
    const root = makeTestTemp('kit-')
    dir = path.join(root, 'extension-kit')
    outside = path.join(root, 'secret.js')
    mkdirSync(path.join(dir, 'modules'), { recursive: true })
    writeFileSync(outside, 'secret')
    writeFileSync(path.join(dir, 'kit.json'), JSON.stringify({ modules: { react: 'modules/react.js' }, tailwind: 'tailwind.js', theme: 'theme.css' }))
    writeFileSync(path.join(dir, 'modules/react.js'), 'export default 1')
    writeFileSync(path.join(dir, 'theme.css'), '@theme inline { --color-primary: var(--primary); }')
    writeFileSync(path.join(dir, 'notes.txt'), 'not served')
  })
  afterAll(() => { rmSync(path.dirname(dir), { recursive: true, force: true }) })

  it('T-I-003 serves built files by path, with their type, and the head with the built theme', () => {
    const kit = loadExtensionKit(dir)!
    expect(kit.modules).toStrictEqual({ react: 'modules/react.js' })
    expect(kit.file('modules/react.js')).toStrictEqual({ data: Buffer.from('export default 1'), contentType: 'text/javascript; charset=utf-8' })
    expect(kit.file('theme.css')?.contentType).toContain('text/css')
    expect(kit.head('/ext/t/__kit/')).toContain('--color-primary: var(--primary);')
    expect(kit.head('/ext/t/__kit/')).toContain('<script src="/ext/t/__kit/tailwind.js"></script>')
  })

  it('T-I-003 refuses a path that leaves the kit folder, a missing file, a folder and other file types', () => {
    const kit = loadExtensionKit(dir)!
    for (const file of ['../secret.js', '..%2fsecret.js', 'modules/../../secret.js', '..\\secret.js', '..%5csecret.js', '/etc/passwd', outside,
      'modules//react.js', './kit.json/../../secret.js', '%E0%A4%A', 'modules', '', 'missing.js', 'notes.txt', 'modules/react.js%00.txt']) {
      expect(kit.file(file), file).toBeNull()
    }
  })

  it('T-I-003 a kit that has not been built is null, and a rebuilt file is read again', () => {
    expect(loadExtensionKit(path.join(dir, 'nowhere'))).toBeNull()
    const kit = loadExtensionKit(dir)!
    expect(kit.file('modules/react.js')?.data.toString()).toBe('export default 1')
    writeFileSync(path.join(dir, 'modules/react.js'), 'export default 22')
    expect(kit.file('modules/react.js')?.data.toString()).toBe('export default 22')
    writeFileSync(path.join(dir, 'modules/react.js'), 'export default 1')
  })
})
