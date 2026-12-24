import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, test } from 'vitest'
import manifest from './shadcn/upstream.json'
import { SHADCN_COMPONENTS } from './modules'
import { withForwardedRefs } from '../../scripts/buildArtifactFrame.mjs'

const dir = path.join(__dirname, 'shadcn')

describe('bundled shadcn sources', () => {
  it('T-U-007 a bundled component imports only what the frame bundles: other bundled components and the frame libraries', () => {
    const allowed = new Set(['react', 'radix-ui', 'cn', 'lucide-react', 'class-variance-authority', 'recharts', 'cmdk', 'react-day-picker', 'react-resizable-panels', 'embla-carousel-react'])
    for (const entry of manifest.files.filter(item => item.file.startsWith('ui/'))) {
      const source = readFileSync(path.join(dir, entry.file), 'utf8')
      for (const [, id] of source.matchAll(/from "([^"]+)"/g)) {
        const sibling = id.match(/^@\/registry\/new-york-v4\/ui\/([a-z-]+)$/)?.[1]
        if (sibling) expect(SHADCN_COMPONENTS, `${entry.name} imports ${id}`).toContain(sibling)
        else expect(allowed.has(id), `${entry.name} imports ${id}`).toBe(true)
      }
    }
  })

  it('no bundled component draws a native pop-up or needs theme variables the frame does not map', () => {
    for (const entry of manifest.files.filter(item => item.file.startsWith('ui/'))) {
      const source = readFileSync(path.join(dir, entry.file), 'utf8')
      expect(source, entry.name).not.toMatch(/<select\b|<datalist\b|type="(date|time|color|file)"/)
      expect(source, entry.name).not.toMatch(/\bsidebar-/)
    }
    // Left out on purpose: `native-select` opens the browser's own pop-up, and `sidebar` needs `--sidebar-*` colours.
    for (const name of ['native-select', 'sidebar']) expect(SHADCN_COMPONENTS).not.toContain(name)
  })

  it('T-U-007 every bundled component matches its pinned upstream copy byte for byte', () => {
    expect(manifest.style).toBe('new-york-v4')
    for (const entry of manifest.files) {
      const hash = createHash('sha256').update(readFileSync(path.join(dir, entry.file))).digest('hex')
      expect(hash, entry.file).toBe(entry.sha256)
      expect(entry.registry).toBe(`https://ui.shadcn.com/r/styles/new-york-v4/${entry.name}.json`)
    }
  })

  it('T-U-007 no unpinned component was added to the folder', () => {
    const pinned = new Set(manifest.files.map(entry => entry.file))
    for (const file of readdirSync(path.join(dir, 'ui'))) expect(pinned.has(`ui/${file}`), file).toBe(true)
    expect(manifest.files.filter(entry => entry.file.startsWith('ui/'))).toHaveLength(SHADCN_COMPONENTS.length)
    // Pinned, bundled and importable are one list.
    expect(manifest.files.filter(entry => entry.file.startsWith('ui/')).map(entry => entry.name).sort()).toStrictEqual([...SHADCN_COMPONENTS].sort())
  })

  // The frame runs React 18. The build bridges one React 19 habit of the upstream
  // sources (a ref passed as a prop, below). Anything else that needs React 19
  // would break in the frame without a word, so a refreshed or added component
  // that uses one fails here first. Then: extend the build's bridge, or move the frame to React 19.
  describe('nothing bundled needs React 19 beyond the ref the build forwards', () => {
    const REACT_19_ONLY: Array<[string, RegExp]> = [
      ['the `use` hook', /\bReact\.use\(|import\s*\{[^}]*\buse\b[^}]*\}\s*from\s*"react"/],
      ['a React 19 hook', /\b(useActionState|useOptimistic|useFormStatus|useEffectEvent)\b/],
      ['a context rendered as its own provider', /<[A-Za-z0-9.]*Context(\s|>)/],
      ['a function as a form action', /\b(action|formAction)=\{/],
      ['a React 19 component', /<(Activity|ViewTransition)\b/],
      ['React 19 resource APIs', /from\s*"react-dom"[\s\S]*\b(preload|preinit|preconnect|prefetchDNS)\(|import\s*\{[^}]*\b(preload|preinit|preconnect|prefetchDNS)\b[^}]*\}\s*from\s*"react-dom"/],
    ]
    const found = (source: string) => REACT_19_ONLY.filter(([, pattern]) => pattern.test(source)).map(([what]) => what)

    it('no bundled source uses one', () => {
      for (const entry of manifest.files.filter(item => item.file.startsWith('ui/'))) {
        expect(found(readFileSync(path.join(dir, entry.file), 'utf8')), `${entry.file} needs React 19`).toStrictEqual([])
      }
    })

    it('the check recognises each of them, and leaves React 18 code alone', () => {
      expect(found('const value = React.use(ThemeContext)')).toStrictEqual(['the `use` hook'])
      expect(found('import { use, useState } from "react"')).toStrictEqual(['the `use` hook'])
      expect(found('const [state, run] = useActionState(save, null)')).toStrictEqual(['a React 19 hook'])
      expect(found('const [shown, add] = useOptimistic(items)')).toStrictEqual(['a React 19 hook'])
      expect(found('return <ChartContext value={{ config }}>{children}</ChartContext>')).toStrictEqual(['a context rendered as its own provider'])
      expect(found('return <form action={save}><button formAction={draft} /></form>')).toStrictEqual(['a function as a form action'])
      expect(found('return <Activity mode="hidden">{children}</Activity>')).toStrictEqual(['a React 19 component'])
      expect(found('import { preload } from "react-dom"')).toStrictEqual(['React 19 resource APIs'])
      // What React 18 has always had.
      expect(found('const context = React.useContext(ChartContext)\nreturn <ChartContext.Provider value={{ config }}><form action="/save" /></ChartContext.Provider>')).toStrictEqual([])
      expect(found('import { useId, useMemo } from "react"\nfunction useCarousel() { return React.useContext(CarouselContext) }')).toStrictEqual([])
    })
  })

  // The sources are written for React 19 (a ref is an ordinary prop); the frame runs React 18.
  describe('refs under React 18: the built copy hands each component its ref', () => {
    const transform = withForwardedRefs as (source: string) => string
    it('leaves the upstream text as it is and adds one wrapper per component, also the ones a file does not export', () => {
      const source = readFileSync(path.join(dir, 'ui/button.tsx'), 'utf8')
      const built = transform(source)
      expect(built.startsWith(source)).toBe(true)
      expect(built.slice(source.length).match(/^Button = __withRef\(Button\)$/gm)).toHaveLength(1)
      const dialog = transform(readFileSync(path.join(dir, 'ui/dialog.tsx'), 'utf8'))
      for (const name of ['Dialog', 'DialogTrigger', 'DialogContent', 'DialogOverlay', 'DialogPortal']) expect(dialog).toContain(`${name} = __withRef(${name})`)
    })

    it('wraps components only: never a hook, a variants helper or a constant', () => {
      const added = (file: string) => { const source = readFileSync(path.join(dir, file), 'utf8'); return transform(source).slice(source.length) }
      expect(added('ui/button.tsx')).not.toContain('buttonVariants =')
      expect(added('ui/direction.tsx')).not.toContain('useDirection =')
      expect(added('ui/chart.tsx')).not.toMatch(/^(THEMES|ChartContext|ChartTooltip|ChartLegend) = /m)
      expect(transform('export const size = 4\n')).toBe('export const size = 4\n')
    })

    it('every bundled file gets a wrapper for each of its function components', () => {
      for (const entry of manifest.files.filter(item => item.file.startsWith('ui/'))) {
        const source = readFileSync(path.join(dir, entry.file), 'utf8')
        const declared = [...source.matchAll(/^function ([A-Z][A-Za-z0-9]*)/gm)].map(match => match[1])
        const built = transform(source)
        for (const name of declared) expect(built, `${entry.name}: ${name}`).toContain(`${name} = __withRef(${name})`)
      }
    })
  })
})


test('keeps each menu level outside the zoomed parent and uses collision-aware select placement', () => {
  for (const name of ['context-menu', 'dropdown-menu', 'menubar']) {
    const source = readFileSync(path.join(dir, 'ui', name + '.tsx'), 'utf8')
    expect(withForwardedRefs(source)).toMatch(/<([A-Za-z]+Primitive)\.Portal>\s*<\1\.SubContent/)
  }
  expect(withForwardedRefs(readFileSync(path.join(dir, 'ui/select.tsx'), 'utf8'))).toContain('position = "popper"')
})
