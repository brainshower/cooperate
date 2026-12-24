// The last sentence of the Extensions intro, shown only once something is
// installed (Extensions REQ-048.1, .2).
import { readyExtensions, useExtensionsStore } from '../stores/extensionsStore'
import { useT } from '../i18n'

export function ExtensionsIntroMore() {
  const t = useT()
  const any = useExtensionsStore(state => readyExtensions(state.installed).length > 0)
  return any ? <> {t('settings:extensions.introMore')}</> : null
}
