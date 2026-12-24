// =============================================================================
// Shared i18next setup, used by the main process, the renderer and the tests.
//
// English is the only language for now. Keys are nested, semantic IDs
// (`dialogs:quit.confirm`); values are whole messages. The product name and
// every other renamed name (the command, the folders, skill and env names) is
// never typed into a resource: it is a variable (`{{appName}}`,
// `{{cliCommand}}`, …, see `brandVariables`), supplied to every string from
// the brand registry.
// =============================================================================

import i18next, { type ParseKeys, type TFunction } from 'i18next'
import { BRAND } from '../brand'
import { AGENT_DIR, PROJECT_DIR } from '../brandFolders'
import { bundledSkillName } from '../bundledNames'
import { ENV_NAMES } from '../processEnvNames'
import { defaultNS, namespaces, resources } from './resources'

/** `t` typed over every namespace: `t('dialogs:quit.confirm')`. */
export type AppTFunction = TFunction<typeof namespaces>

/** A resource key (`settings:terminalAgents.title`). Tables built at module load store
 *  these and call `t(key)` at render, so no translated text is frozen early. */
export type AppKey = ParseKeys<typeof namespaces>

/** A key of one namespace, without the prefix (`onboarding.done.body` for
 *  `common`). For a stored key that goes to `<Trans ns=… i18nKey=…>`: the full
 *  `AppKey` union is too large for `<Trans>` to check (TS2590). */
export type NsKey<N extends (typeof namespaces)[number]> = ParseKeys<N>

/** The pseudo-locale brackets. Anything on screen without them never went
 *  through i18next. */
export const PSEUDO_OPEN = '⟦'
export const PSEUDO_CLOSE = '⟧'

/** Development-only switch: `CATE_I18N_PSEUDO=1` wraps every translated string
 *  in ⟦ ⟧. The main process and the tests read the environment; a renderer has
 *  no environment, so the preload forwards the flag as `electronAPI.i18nPseudo`. */
export function isPseudoLocale(
  env: Record<string, string | undefined> | undefined = typeof process !== 'undefined' ? process.env : undefined,
  bridge: { i18nPseudo?: boolean } | undefined = (globalThis as { electronAPI?: { i18nPseudo?: boolean } }).electronAPI,
): boolean {
  return env?.CATE_I18N_PSEUDO === '1' || bridge?.i18nPseudo === true
}

/** The names every UI string may use as a placeholder, read from the brand
 *  registry when an instance is created. A string passes its own value only to
 *  override one. Names are machine contracts: never translated. */
export function brandVariables(): Record<string, string> {
  return {
    /** The product name. */
    appName: BRAND.name,
    /** The command terminal agents run (`cate browser open`). */
    cliCommand: BRAND.pinned.cliCommand,
    /** The per-project folder (`.cate`). */
    projectDir: PROJECT_DIR,
    /** The agent's subfolder inside it (`cate-agent`). */
    agentDir: AGENT_DIR,
    /** The bundled skill that teaches the command (`cate-cli`). */
    cliSkill: bundledSkillName('cli'),
    /** The endpoint variable an extension server listens on (`CATE_API`). */
    apiEnv: ENV_NAMES.API,
  }
}

/** Build an initialised instance. Synchronous: resources are bundled. With
 *  `pseudo` off nothing extra is registered, so output is the plain resource. */
export function createI18n(pseudo: boolean): typeof i18next {
  const instance = i18next.createInstance()
  if (pseudo) {
    instance.use({
      type: 'postProcessor',
      name: 'pseudo',
      process: (value: string) => `${PSEUDO_OPEN}${value}${PSEUDO_CLOSE}`,
    })
  }
  void instance.init({
    lng: 'en',
    fallbackLng: 'en',
    resources,
    defaultNS,
    ns: namespaces,
    initAsync: false,
    // React escapes on render and native dialogs show plain text.
    interpolation: { escapeValue: false, defaultVariables: brandVariables() },
    react: { useSuspense: false },
    ...(pseudo ? { postProcess: ['pseudo'] } : {}),
  })
  return instance
}

export const i18n = createI18n(isPseudoLocale())

/** The shared instance; initialised at import. */
export function initI18n(): typeof i18n {
  return i18n
}

/** Translate outside React. Initialised at import, so shared tables that are
 *  built at module load can call it. */
export const t: AppTFunction = i18n.getFixedT(null, namespaces)

/** A first-party message that crosses a process boundary: a resource key plus
 *  its parameters. The process that shows it turns it into text with
 *  `messageText`; raw technical detail travels beside it, never inside it. */
export interface MessageRef {
  key: AppKey
  params?: Record<string, string | number>
}

/** The text of a message that arrived as a key plus parameters. */
export function messageText(ref: MessageRef): string {
  return t(ref.key, ref.params ?? {}) as string
}

const english = createI18n(false)

/** The English wording of a resource, whatever the display language or the
 *  pseudo switch. For the copy of a UI message that also goes to the CLI, an
 *  agent or a log, which stay English. Never for text shown on screen. */
export function englishText(ref: MessageRef): string {
  return english.t(ref.key, ref.params ?? {}) as string
}

/** `t` in English whatever the display language, for the same copies as `englishText` when a
 *  message needs more than a `MessageRef` carries (a list). Never for text shown on screen. */
export const englishT: AppTFunction = english.getFixedT(null, namespaces)
