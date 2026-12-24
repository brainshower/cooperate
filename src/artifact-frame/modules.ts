// The modules an artifact may import (Requirements §7.5, REQ-003). Nothing
// else resolves: an unknown id fails with "module not available". Loaders are
// lazy so the heavy libraries (Mermaid, Recharts) load only when used.

export type ModuleLoader = () => Promise<unknown>

export const SHADCN_COMPONENTS = [
  'button', 'card', 'badge', 'input', 'label', 'select', 'switch', 'checkbox', 'slider', 'tabs',
  'table', 'progress', 'alert', 'separator', 'tooltip', 'dialog', 'chart', 'accordion',
  'alert-dialog', 'aspect-ratio', 'attachment', 'avatar', 'breadcrumb', 'bubble', 'button-group',
  'calendar', 'collapsible', 'command', 'context-menu', 'direction', 'dropdown-menu', 'empty',
  'field', 'hover-card', 'input-group', 'item', 'kbd', 'marker', 'menubar', 'message',
  'navigation-menu', 'pagination', 'popover', 'radio-group', 'scroll-area', 'sheet', 'skeleton',
  'spinner', 'textarea', 'toggle', 'toggle-group', 'resizable', 'carousel',
] as const

// `artifact-shadcn/<name>` is a build alias for shadcn/ui/<name>.tsx, so the
// unmodified upstream sources stay outside the type-checked program. Each is its
// own lazy chunk: an artifact loads only the components it imports.
const SHADCN_LOADERS: Record<(typeof SHADCN_COMPONENTS)[number], ModuleLoader> = {
  button: () => import('artifact-shadcn/button'),
  card: () => import('artifact-shadcn/card'),
  badge: () => import('artifact-shadcn/badge'),
  input: () => import('artifact-shadcn/input'),
  label: () => import('artifact-shadcn/label'),
  select: () => import('artifact-shadcn/select'),
  switch: () => import('artifact-shadcn/switch'),
  checkbox: () => import('artifact-shadcn/checkbox'),
  slider: () => import('artifact-shadcn/slider'),
  tabs: () => import('artifact-shadcn/tabs'),
  table: () => import('artifact-shadcn/table'),
  progress: () => import('artifact-shadcn/progress'),
  alert: () => import('artifact-shadcn/alert'),
  separator: () => import('artifact-shadcn/separator'),
  tooltip: () => import('artifact-shadcn/tooltip'),
  dialog: () => import('artifact-shadcn/dialog'),
  chart: () => import('artifact-shadcn/chart'),
  accordion: () => import('artifact-shadcn/accordion'),
  'alert-dialog': () => import('artifact-shadcn/alert-dialog'),
  'aspect-ratio': () => import('artifact-shadcn/aspect-ratio'),
  attachment: () => import('artifact-shadcn/attachment'),
  avatar: () => import('artifact-shadcn/avatar'),
  breadcrumb: () => import('artifact-shadcn/breadcrumb'),
  bubble: () => import('artifact-shadcn/bubble'),
  'button-group': () => import('artifact-shadcn/button-group'),
  calendar: () => import('artifact-shadcn/calendar'),
  collapsible: () => import('artifact-shadcn/collapsible'),
  command: () => import('artifact-shadcn/command'),
  'context-menu': () => import('artifact-shadcn/context-menu'),
  direction: () => import('artifact-shadcn/direction'),
  'dropdown-menu': () => import('artifact-shadcn/dropdown-menu'),
  empty: () => import('artifact-shadcn/empty'),
  field: () => import('artifact-shadcn/field'),
  'hover-card': () => import('artifact-shadcn/hover-card'),
  'input-group': () => import('artifact-shadcn/input-group'),
  item: () => import('artifact-shadcn/item'),
  kbd: () => import('artifact-shadcn/kbd'),
  marker: () => import('artifact-shadcn/marker'),
  menubar: () => import('artifact-shadcn/menubar'),
  message: () => import('artifact-shadcn/message'),
  'navigation-menu': () => import('artifact-shadcn/navigation-menu'),
  pagination: () => import('artifact-shadcn/pagination'),
  popover: () => import('artifact-shadcn/popover'),
  'radio-group': () => import('artifact-shadcn/radio-group'),
  'scroll-area': () => import('artifact-shadcn/scroll-area'),
  sheet: () => import('artifact-shadcn/sheet'),
  skeleton: () => import('artifact-shadcn/skeleton'),
  spinner: () => import('artifact-shadcn/spinner'),
  textarea: () => import('artifact-shadcn/textarea'),
  toggle: () => import('artifact-shadcn/toggle'),
  'toggle-group': () => import('artifact-shadcn/toggle-group'),
  resizable: () => import('artifact-shadcn/resizable'),
  carousel: () => import('artifact-shadcn/carousel'),
}

export const MODULE_LOADERS: Record<string, ModuleLoader> = {
  react: () => import('react'),
  'react-dom': () => import('react-dom'),
  'react-dom/client': () => import('react-dom/client'),
  'react/jsx-runtime': () => import('react/jsx-runtime'),
  recharts: () => import('recharts'),
  'lucide-react': () => import('lucide-react'),
  '@dnd-kit/core': () => import('@dnd-kit/core'),
  '@dnd-kit/sortable': () => import('@dnd-kit/sortable'),
  '@dnd-kit/modifiers': () => import('@dnd-kit/modifiers'),
  '@dnd-kit/utilities': () => import('@dnd-kit/utilities'),
  'react-markdown': () => import('react-markdown'),
  'remark-gfm': () => import('remark-gfm'),
  mermaid: () => import('mermaid'),
  clsx: () => import('clsx'),
  'tailwind-merge': () => import('tailwind-merge'),
  'class-variance-authority': () => import('class-variance-authority'),
  'radix-ui': () => import('radix-ui'),
  cn: () => import('./cn'),
  '@/lib/utils': () => import('./cn'),
  '@/components/markdown': () => import('./components/markdown'),
  '@/components/mermaid': () => import('./components/mermaid'),
  artifact: () => import('./artifactModule'),
  ...Object.fromEntries(SHADCN_COMPONENTS.map(name => [`@/components/ui/${name}`, SHADCN_LOADERS[name]])),
}

/** Accepts `@/components/ui/button` and the `.jsx`/`.tsx`/`.js` spellings. */
export function normalizeModuleId(id: string): string {
  return id.replace(/\.(jsx|tsx|js|ts)$/, '')
}

export function moduleLoader(id: string): ModuleLoader | undefined {
  const key = normalizeModuleId(id)
  return Object.prototype.hasOwnProperty.call(MODULE_LOADERS, key) ? MODULE_LOADERS[key] : undefined
}

export function moduleNotAvailable(id: string): string {
  return `module not available: ${id}. Artifacts can only use the libraries bundled with the viewer.`
}

/** CommonJS shape the compiled artifact expects: named exports plus `default`. */
export function asCommonJs(namespace: unknown): Record<string, unknown> {
  const ns = (namespace ?? {}) as Record<string, unknown>
  const out: Record<string, unknown> = { ...ns, __esModule: true }
  out.default = 'default' in ns ? ns.default : ns
  return out
}

export type LoadResult =
  | { ok: true; modules: Map<string, Record<string, unknown>> }
  | { ok: false; module: string; message: string }

/** Load every required module before the artifact runs. */
export async function loadModules(ids: readonly string[], loaders: (id: string) => ModuleLoader | undefined = moduleLoader): Promise<LoadResult> {
  const modules = new Map<string, Record<string, unknown>>()
  const missing = ids.find(id => !loaders(id))
  if (missing) return { ok: false, module: missing, message: moduleNotAvailable(missing) }
  try {
    const loaded = await Promise.all(ids.map(async id => [id, asCommonJs(await loaders(id)!())] as const))
    for (const [id, module] of loaded) modules.set(id, module)
  } catch (error) {
    return { ok: false, module: ids.join(', '), message: `A library failed to load: ${error instanceof Error ? error.message : String(error)}` }
  }
  return { ok: true, modules }
}

/** The artifact's `require`: only preloaded modules. */
/** A dynamically imported CommonJS package (react, react-dom, react/jsx-runtime)
 *  arrives in the browser bundle as `{ default: module.exports }` without its
 *  named exports, which compiled artifacts call (`_jsxruntime.jsx`). Give the
 *  artifact one object with both: the named exports and `default`. */
export function interopModule(namespace: Record<string, unknown>): Record<string, unknown> {
  const fallback = namespace.default
  if (!fallback || (typeof fallback !== 'object' && typeof fallback !== 'function')) return namespace
  const named = Object.keys(fallback as object).filter(key => !(key in namespace))
  if (!named.length) return namespace
  const merged: Record<string, unknown> = { ...(fallback as Record<string, unknown>), ...namespace }
  Object.defineProperty(merged, '__esModule', { value: true })
  return merged
}

export function makeRequire(modules: Map<string, Record<string, unknown>>): (id: string) => unknown {
  const cache = new Map<string, Record<string, unknown>>()
  return (id: string) => {
    const found = modules.get(id)
    if (!found) throw new Error(moduleNotAvailable(id))
    if (!cache.has(id)) cache.set(id, interopModule(found))
    return cache.get(id)
  }
}
