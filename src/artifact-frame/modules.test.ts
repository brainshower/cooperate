import { describe, expect, it } from 'vitest'
import { MODULE_LOADERS, SHADCN_COMPONENTS, asCommonJs, loadModules, makeRequire, moduleLoader } from './modules'

const LISTED = ['react', 'react-dom', 'react/jsx-runtime', 'recharts', 'lucide-react', 'react-markdown', 'remark-gfm', 'mermaid',
  'clsx', 'tailwind-merge', 'class-variance-authority', 'radix-ui', 'cn', '@/lib/utils', '@/components/markdown', '@/components/mermaid', 'artifact',
  '@dnd-kit/core', '@dnd-kit/sortable', '@dnd-kit/modifiers', '@dnd-kit/utilities']

const DND_KIT = ['@dnd-kit/core', '@dnd-kit/sortable', '@dnd-kit/modifiers', '@dnd-kit/utilities']

describe('artifact module registry', () => {
  it('T-U-006 every §7.5 library and every bundled shadcn component resolves', () => {
    for (const id of LISTED) expect(moduleLoader(id), id).toBeTypeOf('function')
    expect(SHADCN_COMPONENTS).toHaveLength(53)
    expect(new Set(SHADCN_COMPONENTS).size).toBe(SHADCN_COMPONENTS.length)
    for (const name of SHADCN_COMPONENTS) expect(moduleLoader(`@/components/ui/${name}`), name).toBeTypeOf('function')
    // What a suggest-as-you-type field and a date field are built from.
    for (const name of ['popover', 'command', 'calendar', 'dropdown-menu', 'radio-group', 'textarea', 'resizable', 'carousel']) expect(SHADCN_COMPONENTS).toContain(name)
    for (const name of ['button', 'card', 'badge', 'input', 'label', 'select', 'switch', 'checkbox', 'slider', 'tabs', 'table', 'progress', 'alert', 'separator', 'tooltip', 'dialog', 'chart']) {
      expect(moduleLoader(`@/components/ui/${name}`), name).toBeTypeOf('function')
    }
    expect(moduleLoader('@/components/ui/button.jsx')).toBe(MODULE_LOADERS['@/components/ui/button'])
  })

  it('T-U-006 light libraries actually load', async () => {
    const result = await loadModules(['react', 'clsx', 'tailwind-merge', 'class-variance-authority', 'cn', 'artifact'])
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const require = makeRequire(result.modules)
    expect((require('cn') as { cn: (...a: unknown[]) => string }).cn('p-2', 'p-4')).toBe('p-4')
    expect((require('artifact') as { useArtifactData: unknown }).useArtifactData).toBeTypeOf('function')
    expect((require('react') as { default: { createElement: unknown } }).default.createElement).toBeTypeOf('function')
  })

  it('T-U-006 d3 and unknown modules fail with "module not available" and the module name', async () => {
    expect(moduleLoader('d3')).toBeUndefined()
    expect(moduleLoader('constructor')).toBeUndefined()
    expect(moduleLoader('@/components/ui/drawer')).toBeUndefined()
    const result = await loadModules(['react', 'd3'])
    expect(result).toMatchObject({ ok: false, module: 'd3' })
    if (!result.ok) expect(result.message).toContain('module not available: d3')
    expect(() => makeRequire(new Map())('fs')).toThrow('module not available: fs')
  })

  // Drag and Drop Requirements REQ-001.
  it('Drag and drop T-U-001: the four dnd-kit names resolve, each written as an import() of the same name', async () => {
    const { readFileSync } = await import('node:fs')
    const source = readFileSync(new URL('./modules.ts', import.meta.url), 'utf8')
    for (const name of DND_KIT) {
      expect(moduleLoader(name), name).toBe(MODULE_LOADERS[name])
      expect(moduleLoader(name), name).toBeTypeOf('function')
      // The form the kit build reads (kitModuleSource): () => import('<the same name>').
      expect(source, name).toContain(`'${name}': () => import('${name}'),`)
    }
    expect(Object.keys(MODULE_LOADERS).filter(name => name.includes('dnd'))).toStrictEqual(DND_KIT)
    // A package is not a file: only the usual extension spellings are dropped, nothing dnd-kit specific.
    expect(moduleLoader('@dnd-kit/core.jsx')).toBe(MODULE_LOADERS['@dnd-kit/core'])
    expect(moduleLoader('@dnd-kit/core/dist')).toBeUndefined()
    expect(moduleLoader('@dnd-kit')).toBeUndefined()
    expect(moduleLoader('dnd-kit/core')).toBeUndefined()
  })

  it('Drag and drop T-U-001: the dnd-kit packages load, with the hooks an artifact imports', async () => {
    const result = await loadModules(DND_KIT)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const require = makeRequire(result.modules)
    const core = require('@dnd-kit/core') as Record<string, unknown>
    for (const name of ['DndContext', 'useDraggable', 'useDroppable', 'DragOverlay', 'PointerSensor', 'KeyboardSensor', 'useSensor', 'useSensors']) expect(core[name], name).toBeDefined()
    const sortable = require('@dnd-kit/sortable') as Record<string, unknown>
    for (const name of ['SortableContext', 'useSortable', 'arrayMove', 'sortableKeyboardCoordinates', 'verticalListSortingStrategy']) expect(sortable[name], name).toBeDefined()
    const modifiers = require('@dnd-kit/modifiers') as Record<string, unknown>
    for (const name of ['restrictToParentElement', 'restrictToVerticalAxis', 'createSnapModifier']) expect(modifiers[name], name).toBeTypeOf('function')
    const utilities = require('@dnd-kit/utilities') as { CSS: { Transform: { toString: unknown } } }
    expect(utilities.CSS.Transform.toString).toBeTypeOf('function')
  })

  it('Drag and drop T-U-002: the pre-1.0 rewrite, the accessibility package and other drag libraries are not available', async () => {
    for (const name of ['@dnd-kit/react', '@dnd-kit/accessibility', 'react-dnd', '@dnd-kit/dom', '@hello-pangea/dnd', 'react-beautiful-dnd', 'motion', 'react-rnd']) {
      expect(moduleLoader(name), name).toBeUndefined()
      const result = await loadModules(['react', name])
      expect(result, name).toMatchObject({ ok: false, module: name })
      if (!result.ok) expect(result.message).toContain(`module not available: ${name}`)
    }
    expect(() => makeRequire(new Map())('@dnd-kit/react')).toThrow('module not available: @dnd-kit/react')
  })

  it('reports a library that fails to load instead of throwing', async () => {
    const result = await loadModules(['broken'], () => () => Promise.reject(new Error('chunk missing')))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('chunk missing')
  })

  it('gives ES namespaces and CommonJS modules one shape: named exports plus default', () => {
    expect(asCommonJs({ a: 1 })).toMatchObject({ a: 1, default: { a: 1 }, __esModule: true })
    expect(asCommonJs({ default: 'x', b: 2 })).toMatchObject({ default: 'x', b: 2 })
  })
})

describe('the cooperate-artifact skill example', () => {
  it('compiles and imports only modules the frame provides', async () => {
    const { readFileSync } = await import('node:fs')
    const { compileArtifact } = await import('./compile')
    const skill = readFileSync(new URL('../../resources/skills/cooperate-artifact/SKILL.md', import.meta.url), 'utf8')
    const examples = [...skill.matchAll(/```jsx\n([\s\S]*?)```/g)].map(match => match[1])
    expect(examples.length).toBeGreaterThan(0)
    for (const example of examples) {
      const compiled = compileArtifact(example)
      expect(compiled.ok).toBe(true)
      if (compiled.ok) for (const id of compiled.requires) expect(moduleLoader(id), id).toBeTypeOf('function')
    }
  })
})

describe('CommonJS interop in the bundled frame', () => {
  it('gives a default-only namespace its named exports, keeping default', async () => {
    const { interopModule, makeRequire } = await import('./modules')
    const jsx = () => null
    const cjs = { jsx, jsxs: jsx, Fragment: 'f' }
    const merged = interopModule({ default: cjs })
    expect(merged.jsx).toBe(jsx)
    expect(merged.default).toBe(cjs)
    expect((merged as { __esModule?: boolean }).__esModule).toBe(true)
    const required = makeRequire(new Map([['react/jsx-runtime', { default: cjs }]]))
    expect((required('react/jsx-runtime') as { jsxs: unknown }).jsxs).toBe(jsx)
    expect(() => required('d3')).toThrow(/module not available/)
  })

  it('leaves an ES module namespace as it is', async () => {
    const { interopModule } = await import('./modules')
    const namespace = { Button: () => null, default: undefined }
    expect(interopModule(namespace)).toBe(namespace)
  })
})
