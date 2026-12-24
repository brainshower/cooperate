// Renderer side of the shared i18next setup: hand the initialised instance to
// react-i18next so useTranslation() and <Trans> work without a provider.
import { setI18n, useTranslation } from 'react-i18next'
import { initI18n, type AppTFunction } from '../shared/i18n'
import { namespaces } from '../shared/i18n/resources'

setI18n(initI18n())

/** useTranslation() over every namespace: `const t = useT()`, `t('settings:terminalAgents.title')`. */
export function useT(): AppTFunction {
  return useTranslation(namespaces).t
}
