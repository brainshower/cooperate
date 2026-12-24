import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'fs'
import path from 'path'
import { MODULE_LOADERS, SHADCN_COMPONENTS } from '../artifact-frame/modules'
import { KIT_MODULE_NAMES, NOT_IN_KIT, isKitModule, kitModuleFile, kitModuleSource } from './kitModules'
import { KIT_BASE_STYLE, injectKitHead, kitHead, tailwindThemeBlock } from './kitHead'
import { kitImportResolver, kitModuleNotAvailable } from '../main/extensions/extensionKitServing'
import { BRAND } from '../shared/brand'
import { kitEntrySource, kitSources } from '../../scripts/buildExtensionKit.mjs'

const FRAME = path.resolve(__dirname, '../artifact-frame')

describe('the extension kit\'s import names', () => {
  it('T-U-065 they are the artifact frame\'s MODULE_LOADERS list, without the artifact data hook', () => {
    expect(NOT_IN_KIT).toStrictEqual(['artifact'])
    expect([...KIT_MODULE_NAMES].sort()).toStrictEqual(Object.keys(MODULE_LOADERS).filter(name => name !== 'artifact').sort())
    for (const name of ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'recharts', 'lucide-react', 'react-markdown', 'remark-gfm',
      'mermaid', 'clsx', 'tailwind-merge', 'class-variance-authority', 'radix-ui', 'cn', '@/lib/utils', '@/components/markdown', '@/components/mermaid',
      '@dnd-kit/core', '@dnd-kit/sortable', '@dnd-kit/modifiers', '@dnd-kit/utilities']) {
      expect(isKitModule(name), name).toBe(true)
    }
    for (const name of SHADCN_COMPONENTS) expect(isKitModule(`@/components/ui/${name}`), name).toBe(true)
    expect(KIT_MODULE_NAMES).toHaveLength(21 + SHADCN_COMPONENTS.length)
  })

  it('T-U-065 no extra library, and a name outside the list is not available', () => {
    for (const name of KIT_MODULE_NAMES) expect(Object.keys(MODULE_LOADERS), name).toContain(name)
    for (const name of ['artifact', 'd3', 'lodash', 'zustand', '@/components/ui/drawer', 'constructor', 'react-dom/server', 'fs']) {
      expect(isKitModule(name), name).toBe(false)
      expect(() => kitModuleSource(name), name).toThrow('not a kit module')
    }
    const modules = Object.fromEntries(KIT_MODULE_NAMES.map(name => [name, kitModuleFile(name)]))
    const resolve = kitImportResolver('/ext/t/__kit/', modules)
    expect(resolve('react')).toStrictEqual({ url: '/ext/t/__kit/modules/react.js' })
    expect(resolve('artifact')).toStrictEqual({ url: '/ext/t/__kit/unavailable.js?name=artifact', withoutBindings: true })
    expect(resolve('d3')).toStrictEqual({ url: '/ext/t/__kit/unavailable.js?name=d3', withoutBindings: true })
    expect(kitModuleNotAvailable('d3')).toBe(`module not available: d3. Extensions can only use the libraries bundled with ${BRAND.name}.`)
  })

  it('T-U-065 each name is built from what the frame itself loads (one source tree, not a copy)', async () => {
    // As the build reads them: the frame's loaders, kept as modules.ts writes them.
    const build = await kitSources()
    expect(build.KIT_MODULE_NAMES).toStrictEqual(KIT_MODULE_NAMES)
    const frameSource = readFileSync(path.join(FRAME, 'modules.ts'), 'utf8')
    for (const name of build.KIT_MODULE_NAMES) {
      const source = build.kitModuleSource(name)
      expect(frameSource, name).toContain(`import('${source}')`)
      if (source.startsWith('.')) expect(['.ts', '.tsx'].some(ext => existsSync(path.join(FRAME, source + ext))), name).toBe(true)
    }
    expect(build.kitModuleSource('react')).toBe('react')
    expect(build.kitModuleSource('cn')).toBe('./cn')
    expect(build.kitModuleSource('@/lib/utils')).toBe('./cn')
    expect(build.kitModuleSource('@/components/markdown')).toBe('./components/markdown')
    expect(build.kitModuleSource('@/components/ui/button')).toBe('artifact-shadcn/button')
    for (const name of SHADCN_COMPONENTS) expect(existsSync(path.join(FRAME, 'shadcn/ui', `${name}.tsx`)), name).toBe(true)
  })

  it('T-U-065 an entry re-exports the frame\'s module, with React\'s names spelled out and a default like the frame\'s', async () => {
    const react = await kitEntrySource('react')
    expect(react).toContain('import module from "react"')
    expect(react).toMatch(/export const \{[^}]*\buseState\b[^}]*\} = module/)
    await expect(kitEntrySource('react-dom/client')).resolves.toMatch(/export const \{ createRoot, hydrateRoot \} = module/)
    const cn = await kitEntrySource('./cn')
    expect(cn).toContain('export * from "./cn"')
    expect(cn).toContain('export default')
    await expect(kitEntrySource('clsx')).resolves.toContain('export * from "clsx"')
  })

  it('T-U-065 every name has its own built file', () => {
    const files = KIT_MODULE_NAMES.map(kitModuleFile)
    expect(new Set(files).size).toBe(files.length)
    expect(kitModuleFile('react-dom/client')).toBe('modules/react-dom.client.js')
    expect(kitModuleFile('@/components/ui/alert-dialog')).toBe('modules/components.ui.alert-dialog.js')
    for (const file of files) expect(file).toMatch(/^modules\/[a-z0-9.-]+\.js$/)
  })

  // Drag and Drop Requirements REQ-002, INV-03.
  it('Drag and drop T-U-003: the kit has the four dnd-kit names, each built from the package of the same name', async () => {
    const names = ['@dnd-kit/core', '@dnd-kit/sortable', '@dnd-kit/modifiers', '@dnd-kit/utilities']
    const build = await kitSources()
    for (const name of names) {
      expect(KIT_MODULE_NAMES, name).toContain(name)
      expect(kitModuleSource(name)).toBe(name)
      expect(build.kitModuleSource(name)).toBe(name)
      // An ES package: its entry re-exports it, like clsx.
      await expect(kitEntrySource(name)).resolves.toContain(`export * from "${name}"`)
    }
    expect(names.map(kitModuleFile)).toStrictEqual(['modules/dnd-kit.core.js', 'modules/dnd-kit.sortable.js', 'modules/dnd-kit.modifiers.js', 'modules/dnd-kit.utilities.js'])
    const modules = Object.fromEntries(KIT_MODULE_NAMES.map(name => [name, kitModuleFile(name)]))
    const resolve = kitImportResolver('/ext/t/__kit/', modules)
    expect(resolve('@dnd-kit/sortable')).toStrictEqual({ url: '/ext/t/__kit/modules/dnd-kit.sortable.js' })
  })

  it('Drag and drop T-U-003: the pre-1.0 rewrite and the accessibility package are not kit modules', () => {
    const modules = Object.fromEntries(KIT_MODULE_NAMES.map(name => [name, kitModuleFile(name)]))
    const resolve = kitImportResolver('/ext/t/__kit/', modules)
    for (const name of ['@dnd-kit/react', '@dnd-kit/accessibility', 'react-dnd']) {
      expect(isKitModule(name), name).toBe(false)
      expect(() => kitModuleSource(name), name).toThrow('not a kit module')
      expect(resolve(name)).toStrictEqual({ url: `/ext/t/__kit/unavailable.js?name=${encodeURIComponent(name)}`, withoutBindings: true })
    }
    expect(kitModuleNotAvailable('@dnd-kit/react')).toBe(`module not available: @dnd-kit/react. Extensions can only use the libraries bundled with ${BRAND.name}.`)
  })

  it('T-U-065 the build script takes its names and sources from here and the frame\'s bundle options', () => {
    const script = readFileSync(path.resolve(__dirname, '../../scripts/buildExtensionKit.mjs'), 'utf8')
    expect(script).toContain("from './buildArtifactFrame.mjs'")
    expect(script).toContain('frameBundleOptions(')
    expect(script).toContain('KIT_MODULE_NAMES')
    expect(script).toContain('kitModuleSource(name)')
    expect(script).not.toMatch(/['"](recharts|lucide-react|mermaid|radix-ui)['"]/)
  })
})

describe('the kit head', () => {
  const frameHtml = readFileSync(path.join(FRAME, 'index.html'), 'utf8')

  it('T-U-065 the Tailwind theme mapping is the artifact frame\'s own block', () => {
    const theme = tailwindThemeBlock(frameHtml)
    expect(frameHtml).toContain(theme)
    for (const line of ['@theme inline', '--color-primary: var(--primary);', '--color-chart-5: var(--chart-5);', '@custom-variant dark', 'bg-background text-foreground']) {
      expect(theme).toContain(line)
    }
    expect(() => tailwindThemeBlock('<html></html>')).toThrow('no Tailwind theme block')
  })

  it('T-U-065 the head has the base colours, the bundled Tailwind runtime and the theme block, and no inline script', () => {
    const head = kitHead('/ext/t/__kit/', '@theme inline {}')
    expect(head).toContain(`<style>${KIT_BASE_STYLE}</style>`)
    expect(KIT_BASE_STYLE).toContain('background: var(--background')
    expect(KIT_BASE_STYLE).toContain('color: var(--foreground')
    expect(head).toContain('<script src="/ext/t/__kit/tailwind.js"></script>')
    expect(head).toContain('<style type="text/tailwindcss">\n@theme inline {}\n</style>')
    expect(head.match(/<script/g)).toHaveLength(1)
    expect(head).not.toMatch(/https?:/)
  })

  it('T-U-065 the head goes first in <head>, and a page with none gets one', () => {
    expect(injectKitHead('<!doctype html><html><head><title>x</title></head><body></body></html>', '[kit]'))
      .toBe('<!doctype html><html><head>[kit]<title>x</title></head><body></body></html>')
    expect(injectKitHead('<html lang="en"><HEAD data-a="1"><meta charset="utf-8"></HEAD></html>', '[kit]'))
      .toBe('<html lang="en"><HEAD data-a="1">[kit]<meta charset="utf-8"></HEAD></html>')
    expect(injectKitHead('<!doctype html><html lang="en"><body><div id="root"></div></body></html>', '[kit]'))
      .toBe('<!doctype html><html lang="en"><head>[kit]</head><body><div id="root"></div></body></html>')
    expect(injectKitHead('<!DOCTYPE html>\n<div id="root"></div>', '[kit]')).toBe('<!DOCTYPE html><head>[kit]</head>\n<div id="root"></div>')
    expect(injectKitHead('<div id="root"></div><script type="module" src="./main.jsx"></script>', '[kit]'))
      .toBe('<head>[kit]</head><div id="root"></div><script type="module" src="./main.jsx"></script>')
    // A <header> element is not a <head>.
    expect(injectKitHead('<header>x</header>', '[kit]')).toBe('<head>[kit]</head><header>x</header>')
  })
})
