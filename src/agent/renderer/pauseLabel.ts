import type { AppTFunction } from '../../shared/i18n'

export function pauseLabel(elapsed: number, t: AppTFunction) {
  const minutes = Math.floor(elapsed / 60000)
  if (minutes < 60) return null
  const hours = Math.floor(minutes / 60)
  if (hours >= 24) return t('agent:pause.days', { count: Math.round(minutes / 1440) })
  return minutes % 60
    ? t('agent:pause.hoursMinutes', { hours, minutes: minutes % 60 })
    : t('agent:pause.hours', { hours })
}
