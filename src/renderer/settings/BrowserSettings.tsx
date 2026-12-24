import { SettingsGroup } from './SettingsGroup'
import { Trans } from 'react-i18next'
import { TwoStepButton } from '../ui/TwoStepButton'
import { useT } from '../i18n'
import { useCallback, useEffect, useState, useRef } from 'react'
import { useSettingsStore } from '../stores/settingsStore'
import type {
  BrowserNewTabBehavior,
  BrowserSearchEngine,
  TerminalLinkOpenTarget,
} from '../../shared/types'
import { SettingRow, TextInput, Select, Segmented } from './SettingsComponents'

const HOMEPAGE_PLACEHOLDER = 'about:blank'

function validHomepage(value: string): boolean {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol)
  } catch {
    return false
  }
}
function validProxy(value: string): boolean {
  const proxy = value.trim()
  return (
    !proxy ||
    /^(https?|socks[45]|pac):\/\//.test(proxy) ||
    /^[\w.-]+:\d+(?:;bypass=.+)?$/.test(proxy)
  )
}
export function BrowserSettings() {
  const t = useT()
  const store = useSettingsStore()
  const [browsingDataMessage, setBrowsingDataMessage] = useState('')
  const [researchMessage, setResearchMessage] = useState('')
  const [browsingFailed, setBrowsingFailed] = useState(false)
  const [researchFailed, setResearchFailed] = useState(false)
  const [grants, setGrants] = useState<Array<{ host: string; cookieCount: number }>>([])
  const [grantsError, setGrantsError] = useState('')
  const [siteErrors, setSiteErrors] = useState<Record<string, string>>({})
  const refreshGrants = useCallback(async () => {
    try {
      setGrants(await window.electronAPI.browserResearchGrants())
      setGrantsError('')
    } catch {
      setGrantsError(t('settings:browser.agentJar.loadFailed'))
    }
  }, [t])
  useEffect(() => {
    void refreshGrants()
  }, [refreshGrants])
  const signOut = async (host: string) => {
    try {
      await window.electronAPI.browserClearResearchSite({ host })
      await refreshGrants()
      setSiteErrors((previous) => ({ ...previous, [host]: '' }))
    } catch {
      setSiteErrors((previous) => ({
        ...previous,
        [host]: t('settings:browser.agentJar.signOutFailed'),
      }))
    }
  }
  const [proxyError, setProxyError] = useState('')
  const [proxyDraft, setProxyDraft] = useState(store.browserProxyUrl)

  useEffect(() => {
    setProxyDraft(store.browserProxyUrl)
  }, [store.browserProxyUrl])

  const saveProxy = () => {
    const value = proxyDraft.trim()
    setProxyDraft(value)
    if (!validProxy(value)) {
      setProxyError(t('settings:browser.proxy.invalid'))
      return
    }
    setProxyError('')
    if (value !== store.browserProxyUrl) store.setSetting('browserProxyUrl', value)
  }

  const clearBrowsingData = async () => {
    setBrowsingFailed(false)
    try {
      await window.electronAPI.browserClearData()
      setBrowsingDataMessage(t('settings:browser.clearData.cleared'))
      await refreshGrants()
    } catch {
      setBrowsingFailed(true)
      setBrowsingDataMessage(t('settings:browser.clearData.failed'))
    }
  }
  const clearResearchSession = async () => {
    setResearchFailed(false)
    try {
      await window.electronAPI.browserClearResearchData()
      setResearchMessage(t('settings:browser.clearAgentJar.done'))
      await refreshGrants()
    } catch {
      setResearchFailed(true)
      setResearchMessage(t('settings:browser.clearAgentJar.failed'))
    }
  }
  const [homepage, setHomepage] = useState(store.browserHomepage)
  const [addressError, setAddressError] = useState('')
  const drafts = useRef({ homepage, proxy: proxyDraft })
  drafts.current = { homepage, proxy: proxyDraft }
  const saveHomepage = (value = homepage) => {
    if (validHomepage(value)) {
      store.setSetting('browserHomepage', value.trim())
      setAddressError('')
    } else setAddressError(t('settings:browser.homepage.invalid'))
  }

  useEffect(() => {
    setHomepage(store.browserHomepage)
  }, [store.browserHomepage])
  useEffect(
    () => () => {
      const current = useSettingsStore.getState()
      const { homepage, proxy } = drafts.current
      if (validHomepage(homepage) && homepage.trim() !== current.browserHomepage)
        current.setSetting('browserHomepage', homepage.trim())
      if (proxy.trim() !== current.browserProxyUrl && validProxy(proxy))
        current.setSetting('browserProxyUrl', proxy.trim())
    },
    []
  )

  return (
    <div>
      <h4 className="settings-subheading">{t('settings:browser.groups.pages')}</h4>
      <SettingsGroup>
        <SettingRow
          label={t('settings:browser.homepage.label')}
          description={t('settings:browser.homepage.description')}
          error={addressError}
        >
          <TextInput
            invalid={!!addressError}
            layoutClassName="w-[220px] px-[11px]"
            value={homepage}
            onChange={setHomepage}
            onBlur={() => saveHomepage()}
            placeholder={HOMEPAGE_PLACEHOLDER}
          />
        </SettingRow>
        <SettingRow
          label={t('settings:browser.searchEngine.label')}
          description={t('settings:browser.searchEngine.description')}
        >
          <Select
            value={store.browserSearchEngine}
            onChange={(v) => store.setSetting('browserSearchEngine', v as BrowserSearchEngine)}
            options={[
              { value: 'google', label: 'Google' },
              { value: 'duckDuckGo', label: 'DuckDuckGo' },
              { value: 'bing', label: 'Bing' },
              { value: 'brave', label: 'Brave' },
            ]}
          />
        </SettingRow>
        <SettingRow
          label={t('settings:browser.newTab.label')}
          description={t('settings:browser.newTab.description')}
        >
          <Segmented
            label={t('settings:browser.newTab.label')}
            value={store.browserNewTabBehavior}
            onChange={(v) => store.setSetting('browserNewTabBehavior', v as BrowserNewTabBehavior)}
            options={[
              { value: 'startPage', label: t('settings:browser.newTab.startPage') },
              { value: 'homepage', label: t('settings:browser.newTab.homepage') },
            ]}
          />
        </SettingRow>
        <SettingRow
          label={t('settings:browser.terminalLinks.label')}
          description={t('settings:browser.terminalLinks.description')}
        >
          <Select
            value={store.terminalLinkOpenTarget}
            onChange={(v) =>
              store.setSetting('terminalLinkOpenTarget', v as TerminalLinkOpenTarget)
            }
            options={[
              { value: 'ask', label: t('settings:browser.terminalLinks.ask') },
              { value: 'canvas', label: t('settings:browser.terminalLinks.canvas') },
              { value: 'external', label: t('settings:browser.terminalLinks.external') },
            ]}
          />
        </SettingRow>
      </SettingsGroup>
      <h4 className="settings-subheading">{t('settings:browser.groups.network')}</h4>
      <SettingsGroup>
        <SettingRow
          label={t('settings:browser.proxy.label')}
          description={t('settings:browser.proxy.description')}
          descriptionContent={
            <Trans
              ns="settings"
              i18nKey="browser.proxy.description"
              components={{ code: <code /> }}
            />
          }
          error={proxyError}
          hint={
            // Phase 23 REQ-017 AC5, Build Spec C-9: remote workspaces browse
            // through their server; this setting never applies there.
            <span data-proxy-remote-note className="block text-[13px] leading-[19.5px] text-muted">
              {t('settings:browser.proxy.remoteNote')}
            </span>
          }
        >
          <TextInput
            invalid={!!proxyError}
            value={proxyDraft}
            onChange={setProxyDraft}
            onBlur={saveProxy}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur()
            }}
            placeholder={t('settings:browser.proxy.placeholder')}
            layoutClassName="w-72 px-[11px]"
            className="font-mono"
          />
        </SettingRow>
      </SettingsGroup>
      <h4 className="settings-subheading">{t('settings:browser.groups.yourData')}</h4>
      <SettingsGroup>
        <SettingRow
          label={t('settings:browser.clearData.label')}
          description={browsingDataMessage || t('settings:browser.clearData.description')}
          descriptionTone={browsingFailed ? 'failed' : undefined}
        >
          <TwoStepButton
            confirmLabel={t('settings:browser.clearData.confirm')}
            message={t('settings:browser.clearData.confirmBody')}
            onConfirm={clearBrowsingData}
          >
            {t('settings:browser.clearData.button')}
          </TwoStepButton>
        </SettingRow>
      </SettingsGroup>
      <h4 className="settings-subheading">{t('settings:browser.groups.aiBrowser')}</h4>
      <div data-settings-prelude className="text-[13px] leading-[19.5px] text-secondary">
        <p className="mb-3">
          <Trans
            ns="settings"
            i18nKey="browser.aiIntro"
            components={{ strong: <strong className="font-semibold text-primary" /> }}
          />
        </p>
        <p className="mb-3">
          <Trans
            ns="settings"
            i18nKey="browser.aiSignInIntro"
            components={{ strong: <strong className="font-semibold text-primary" /> }}
          />
        </p>
      </div>
      <SettingsGroup>
        <SettingRow
          label={t('settings:browser.clearAgentJar.label')}
          description={researchMessage || t('settings:browser.clearAgentJar.description')}
          descriptionTone={researchFailed ? 'failed' : undefined}
        >
          <TwoStepButton
            confirmLabel={t('settings:browser.clearAgentJar.confirm')}
            message={t('settings:browser.clearAgentJar.confirmBody')}
            onConfirm={clearResearchSession}
          >
            {t('settings:browser.clearAgentJar.button')}
          </TwoStepButton>
        </SettingRow>
        <section
          className="settings-browser-sites"
          aria-label={t('settings:browser.agentJar.title')}
        >
          <SettingRow
            anchor="sites-with-data"
            stacked
            label={t('settings:browser.agentJar.title')}
            description={t('settings:browser.agentJar.description')}
          >
            {grantsError && (
              <p role="alert" className="text-[13px] text-status-failed mb-2">
                {grantsError}
              </p>
            )}
            <div className="border border-subtle rounded-[10px] overflow-hidden">
              {!grantsError && !grants.length && (
                <p className="px-4 py-3 bg-surface-1 text-[12.5px] text-muted">
                  {t('settings:browser.agentJar.empty')}
                </p>
              )}
              {grants.map((grant) => (
                <div
                  key={grant.host}
                  className="flex items-center justify-between gap-3.5 px-4 py-3 bg-surface-1 border-b border-subtle last:border-0"
                >
                  <div className="flex-1 min-w-0">
                    <span className="text-sm font-medium text-primary">{grant.host}</span>
                    {siteErrors[grant.host] && (
                      <p role="alert" className="text-[12.5px] text-status-failed mt-1">
                        {siteErrors[grant.host]}
                      </p>
                    )}
                  </div>
                  <TwoStepButton
                    confirmLabel={t('settings:browser.agentJar.confirmRemove')}
                    message={t('settings:browser.agentJar.removeConfirm', { host: grant.host })}
                    onConfirm={() => signOut(grant.host)}
                  >
                    {t('settings:common.remove')}
                  </TwoStepButton>
                </div>
              ))}
            </div>
          </SettingRow>
        </section>
      </SettingsGroup>
    </div>
  )
}
