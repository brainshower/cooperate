import { ESLint } from 'eslint'

/** The two rules `npm run lint:i18n-ceilings` counts. */
export const LITERAL_RULE = 'i18next/no-literal-string'
export const MESSAGE_RULE = 'messages/no-hardcoded-message'

/**
 * ESLint with the project's config, running only the counted rules. Neither needs type
 * information, so it is off: loading it for the unit tests under src/ took more than
 * Node's default heap.
 */
export function ceilingsEslint(cwd) {
  return new ESLint({
    cwd,
    ruleFilter: ({ ruleId }) => ruleId === LITERAL_RULE || ruleId === MESSAGE_RULE,
    overrideConfig: { languageOptions: { parserOptions: { projectService: false } } },
  })
}
