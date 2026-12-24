import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { useSettingsStore } from '../stores/settingsStore'
import { MarkdownPreview } from './MarkdownPreview'
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
test('phase17 T-I-165 resizes an open Markdown preview live without following editor font size', () => {
  const previous=useSettingsStore.getState()
  const host=document.createElement('div');document.body.append(host)
  const root=createRoot(host)
  try {
    act(()=>{useSettingsStore.setState({markdownPreviewFontSize:13,editorFontSize:14});root.render(<MarkdownPreview content={'# Heading\n\nBody text'} />)})
    const preview=host.querySelector<HTMLElement>('[data-markdown-preview]')!
    expect(preview.style.fontSize).toBe('13px')
    act(()=>useSettingsStore.setState({markdownPreviewFontSize:20}))
    expect(preview.style.fontSize).toBe('20px')
    act(()=>useSettingsStore.setState({editorFontSize:30}))
    expect(preview.style.fontSize).toBe('20px')
    expect(host.textContent).toContain('Body text')
  } finally { act(()=>root.unmount());host.remove();useSettingsStore.setState(previous) }
})
