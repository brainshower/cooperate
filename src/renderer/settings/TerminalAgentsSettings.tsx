import { Tooltip } from '../ui/Tooltip'
import { useContext } from 'react'
import { Trans } from 'react-i18next'
import { SettingsWorkspaceContext } from './SettingsWorkspaceContext'
import { SettingsLink } from './SettingsLink'
import type { AppKey } from '../../shared/i18n'
import { cliPermissionAnchor } from '../../shared/cliPermissions'
import { SettingsGroup } from './SettingsGroup'
import { SettingsNotice } from './SettingsNotice'
import { useT } from '../i18n'
import { Check } from '@phosphor-icons/react'
import {
  CLI_ACCESS_LEVELS,
  cliAccessLabel,
  CLI_PERMISSIONS,
  cliPermissionCellFor,
  type CliPermissionCell,
} from '../../shared/cliPermissions'
import { useSettingsStore } from '../stores/settingsStore'
import { SettingRow, Toggle } from './SettingsComponents'
import { SideMark } from './SideMark'

// -----------------------------------------------------------------------------
// Permission matrix — surface (row) × access level (column), rendered straight
// from CLI_PERMISSIONS so the UI and the main-process gate can't drift. Read
// observes, Control acts; a surface with no cell for a column (Notifications
// can only act) renders a dash rather than a dead checkbox.
// -----------------------------------------------------------------------------

interface CheckboxProps {
  checked: boolean
  onChange: (value: boolean) => void
  title: string
  heading: string
  disabled?: boolean
  /** Setting key, surfaced as data-cli-permission so E2E can target one cell. */
  settingKey: string
}

function PermissionCheckbox({
  checked,
  onChange,
  title,
  heading,
  disabled,
  settingKey,
}: CheckboxProps) {
  return (
    <Tooltip
      wrap
      label={
        <div className="settings-permission-tip text-[12.5px] leading-[18.75px]">
          <strong className="block font-semibold text-primary mb-1">{heading}</strong>
          <span>
            {title
              .split(/(`[^`]+`)/g)
              .map((part, index) =>
                part.startsWith('`') ? <code key={index}>{part.slice(1, -1)}</code> : part
              )}
          </span>
        </div>
      }
    >
      <button
        onClick={() => onChange(!checked)}
        disabled={disabled}
        role="checkbox"
        aria-checked={checked}
        aria-label={title.replace(/`/g, '')}
        data-anchor={cliPermissionAnchor(settingKey as CliPermissionCell['key'])}
        data-cli-permission={settingKey}
        data-cli-permission-checked={checked}
        className={`w-[18px] h-[18px] rounded-[5px] flex items-center justify-center border transition-colors disabled:cursor-default ${
          checked
            ? 'bg-focus-blue border-focus-blue text-inverse'
            : 'bg-surface-5 border-strong hover:border-focus-blue'
        }`}
      >
        {checked && <Check size={12} weight="bold" />}
      </button>
    </Tooltip>
  )
}

export function TerminalAgentsSettings() {
  const t = useT()
  const workspace = useContext(SettingsWorkspaceContext)
  const store = useSettingsStore()
  const off = !store.cliEnabled

  const cell = (c: CliPermissionCell | undefined, heading: string) =>
    c ? (
      <PermissionCheckbox
        checked={store[c.key]}
        onChange={(v) => store.setSetting(c.key, v)}
        title={t(c.detailKey)}
        heading={heading}
        disabled={off}
        settingKey={c.key}
      />
    ) : (
      <span className="text-muted text-[13px]" data-cli-permission-empty="true">
        —
      </span>
    )

  return (
    <div className="settings-terminal-agents">
      <div className="border-t border-subtle">
        <SettingRow
          label={t('settings:terminalAgents.enable.label')}
          description={t('settings:terminalAgents.enable.description')}
          descriptionContent={
            <Trans
              ns="settings"
              i18nKey="terminalAgents.enable.description"
              components={{ code: <code /> }}
            />
          }
        >
          <Toggle
            label={t('settings:terminalAgents.enable.label')}
            checked={store.cliEnabled}
            onChange={(v) => store.setSetting('cliEnabled', v)}
          />
        </SettingRow>
      </div>

      {off && (
        <SettingsNotice className="mt-5">
          <Trans
            ns="settings"
            i18nKey="terminalAgents.off"
            components={{
              code: <code />,
              strong: <strong className="font-semibold text-primary" />,
            }}
          />
        </SettingsNotice>
      )}
      <SettingsGroup anchor="permissions">
        <h4 className="settings-subheading">
          {t('settings:terminalAgents.permissions.title')}
          {/* Every permission is the server's (Q-15): one mark for the table (REQ-026 AC6). */}
          <SideMark keys={['cliBrowserReadEnabled']} />
        </h4>
        <p className="max-w-[620px] text-[13px] leading-[19.5px] text-secondary">
          <Trans
            ns="settings"
            i18nKey="terminalAgents.permissions.intro"
            components={{ code: <code />, b: <b className="font-semibold text-primary" /> }}
          />
        </p>
        <table className={`settings-permissions w-full ${off ? 'opacity-[.45]' : ''}`}>
          <thead>
            <tr>
              <th className="text-left">{t('settings:terminalAgents.permissions.area')}</th>
              {CLI_ACCESS_LEVELS.map((access) => (
                <th key={access} className="w-24">
                  {cliAccessLabel(access)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {CLI_PERMISSIONS.map((surface) => (
              <tr key={surface.id}>
                <td className="settings-permission-area">
                  <div className="text-[13.5px] leading-[20px] font-medium text-primary">
                    {t(surface.labelKey)}
                  </div>
                  <p className="text-[12.5px] leading-[1.4] text-muted mt-[3px]">
                    {t(surface.descriptionKey ?? `settings:terminalAgents.areas.${surface.id}.description` as AppKey)}
                  </p>
                </td>
                {CLI_ACCESS_LEVELS.map((access) => (
                  <td key={access}>
                    <div className="flex justify-center">
                      {cell(
                        cliPermissionCellFor(surface, access),
                        `${t(surface.labelKey)} · ${cliAccessLabel(access)}`
                      )}
                    </div>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </SettingsGroup>
      {off && (
        <p className="mt-3 text-[13px] text-muted">{t('settings:terminalAgents.keptChoices')}</p>
      )}
      {workspace && (
        <div className="mt-7">
          <SettingsNotice>
            <Trans
              ns="settings"
              i18nKey="terminalAgents.workspaceIntro"
              components={{
                code: <code />,
                // Not "link": that is an HTML void tag, so the translation's
                // text would land after an empty link instead of inside it.
                workspace: <SettingsLink section="terminal-agents" workspaceId={workspace.id} />,
              }}
              values={{ name: workspace.name }}
            />
          </SettingsNotice>
        </div>
      )}
    </div>
  )
}
