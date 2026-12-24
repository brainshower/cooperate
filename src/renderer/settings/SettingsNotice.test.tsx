// Test Plan: window-top-declutter §4.1.1
import { WarningCircle } from '@phosphor-icons/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { SettingsNotice } from './SettingsNotice'

test('T-I-004 keeps the warning circle on error notices', () => {
  const icon = renderToStaticMarkup(<WarningCircle size={16} aria-hidden />)
  const notice = renderToStaticMarkup(<SettingsNotice tone="error">Unavailable</SettingsNotice>)
  expect(notice).toContain(icon)
  expect(notice).toContain('role="alert"')
})
