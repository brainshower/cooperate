import { t } from '../../../shared/i18n'

export const BROWSER_PASSWORD_MANAGER_URL = 'chrome://password-manager/passwords'

export function isBrowserInternalPage(url: string): boolean {
  return url === BROWSER_PASSWORD_MANAGER_URL
}

/** An internal page's tab title, resolved when it is shown; never stored on
 *  the tab. Empty for any other URL. */
export function browserInternalPageTitle(url: string): string {
  return url === BROWSER_PASSWORD_MANAGER_URL ? t('panels:browser.internalPages.passwordManager') : ''
}
