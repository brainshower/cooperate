import { t } from './i18n'

export type StartingKind = 'map' | 'board' | 'document' | 'artifact' | 'extension'
export interface StartingItem {
  kind: StartingKind | 'card'
  id: string
  name: string
  changed?: number
  archived?: boolean
  board?: string
  progress?: boolean
  done?: boolean
}

export interface StartingPoint {
  kind: StartingKind | 'chat'
  text: string
  target?: string
  secondary?: string
  mode?: 'build-extension'
  quoteChatId?: string
}

export function examples(): StartingPoint[] {
  return [
    { kind: 'map', text: t('agent:startingPoints.mapExample') },
    { kind: 'board', text: t('agent:startingPoints.boardExample') },
    { kind: 'artifact', text: t('agent:startingPoints.artifactExample') },
    { kind: 'extension', text: t('agent:startingPoints.extensionExample'), mode: 'build-extension' },
  ]
}
