import { isCssColor, type AppColorKey, type Theme } from '../../shared/theme'
import { BASE_DARK, BASE_LIGHT } from '../../shared/themes'

/** Palette for standalone window HTML, including settings edited directly on disk. */
export function windowThemeCss(theme: Theme, keys: readonly AppColorKey[]): string {
  const light = theme.type === 'light'
  const base = light ? BASE_LIGHT : BASE_DARK
  const colors = keys.map(key => {
    const color = theme.app[key]
    return `--${key}:${isCssColor(color) ? color : base[key]};`
  })
  return `color-scheme:${light ? 'light' : 'dark'};${colors.join('')}`
}
