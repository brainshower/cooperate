import 'i18next'
import type { defaultNS, resources } from './resources'

// Typed keys: a misspelled or deleted key fails tsc.
declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: typeof defaultNS
    resources: (typeof resources)['en']
  }
}
