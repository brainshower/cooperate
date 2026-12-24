import type { ReactNode } from 'react'
import { List, MagnifyingGlass } from '@phosphor-icons/react'
import { PanelTitleControls } from './panelChrome'
import { HeaderIconButton } from '../panelHeader/HeaderIconButton'
import { HeaderSegmented } from '../panelHeader/HeaderSegmented'
import { useT } from '../i18n'
export function EditorPanelHeader(props: { outlineOpen: boolean; toggleOutline: () => void; isMarkdown: boolean; markdownPreview: boolean; toggleMarkdownPreview: () => void; reload: ReactNode; search: () => void }) {
  const t = useT()
  return <PanelTitleControls>
    <HeaderIconButton action="toggleOutline" label={t('panels:editor.header.outline')} aria-pressed={props.outlineOpen} onClick={props.toggleOutline}><List size={13} /></HeaderIconButton>
    {props.isMarkdown && <HeaderSegmented
      label={t('panels:editor.header.markdownView')}
      value={props.markdownPreview ? 'preview' : 'edit'}
      options={[
        { value: 'edit', label: t('panels:editor.header.edit'), action: props.markdownPreview ? 'markdownPreview' : undefined, actionLabel: t('panels:editor.header.edit') },
        { value: 'preview', label: t('panels:editor.header.preview'), action: props.markdownPreview ? undefined : 'markdownPreview' },
      ]}
      onChange={value => { if ((value === 'preview') !== props.markdownPreview) props.toggleMarkdownPreview() }}
    />}
    {props.reload}
    <HeaderIconButton label={t('panels:editor.header.search')} onClick={props.search}><MagnifyingGlass size={13} /></HeaderIconButton>
  </PanelTitleControls>
}
