// The UI kit for extension panels (Extensions REQ-022): what a panel may import.
// The list is the artifact frame's own (modules.ts MODULE_LOADERS), so code
// sketched as an artifact keeps its import lines when it moves into an
// extension. The one name left out is `artifact`, the artifact's data hook.
//
// Read by the kit build (scripts/buildExtensionKit.mjs) and by tests. The main
// process never imports this file: it reads the built kit.json instead, so the
// frame's browser-only imports stay out of the main bundle.
import { MODULE_LOADERS } from '../artifact-frame/modules'

/** Frame modules that mean nothing outside an artifact. */
export const NOT_IN_KIT: readonly string[] = ['artifact']

export const KIT_MODULE_NAMES: readonly string[] = Object.keys(MODULE_LOADERS).filter(name => !NOT_IN_KIT.includes(name))

export function isKitModule(name: string): boolean {
  return KIT_MODULE_NAMES.includes(name)
}

/** What the frame's loader for `name` imports, as written in modules.ts: a
 *  package name, an `artifact-shadcn/<name>` alias, or a path relative to
 *  src/artifact-frame. The kit is built from exactly these. */
export function kitModuleSource(name: string): string {
  if (!isKitModule(name)) throw new Error(`not a kit module: ${name}`)
  const specifier = /\(\s*(['"])([^'"]+)\1/.exec(String(MODULE_LOADERS[name]))?.[2]
  if (!specifier) throw new Error(`cannot read what the artifact frame imports for ${name}`)
  return specifier
}

/** The built file for a kit module, relative to the kit folder. */
export function kitModuleFile(name: string): string {
  return `modules/${name.replace(/^@\/?/, '').replace(/\//g, '.')}.js`
}
