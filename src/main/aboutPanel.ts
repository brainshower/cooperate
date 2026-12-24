import { BRAND } from '../shared/brand'
import type { Theme } from '../shared/theme'
import { windowThemeCss } from './windows/windowThemeCss'

export interface BuildDetails {
  commit: string
  dirty: boolean
  timestamp: string
}

declare const __BUILD_DETAILS__: BuildDetails

export function readBuildDetails(): BuildDetails {
  return __BUILD_DETAILS__
}

export function formatBuildDetails({ commit, dirty, timestamp }: BuildDetails): string {
  return `commit ${commit}${dirty ? ' (dirty)' : ''}, built ${timestamp}`
}

export function aboutWindowSize({ width, height }: { width: number; height: number }) {
  // Electron's work area is already scaled by the OS. A 4K screen set to
  // "looks like 1920 × 1080" gets the same dialog as a logical 1920 × 1080 screen.
  const large = Math.max(width, height) >= 3000 && Math.min(width, height) >= 1700
  return {
    width: Math.min(large ? 660 : 500, width),
    height: Math.min(large ? 450 : 350, height),
  }
}

const htmlText = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

export function aboutPage(
  name: string,
  version: string,
  { commit, timestamp }: BuildDetails,
  logo: string,
  theme: Theme,
  now = new Date(),
): string {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>About ${htmlText(name)}</title>
<style>
  :root { ${windowThemeCss(theme, ['surface-0', 'text-primary'])} font: clamp(16px, 3.25vw, 22px)/1.45 system-ui, sans-serif; overflow-wrap: anywhere; }
  body { margin: 0; background: var(--surface-0); color: var(--text-primary); }
  main { box-sizing: border-box; min-height: 100vh; display: grid; align-content: center; justify-items: center; padding: 1.25rem; text-align: center; }
  img { width: 3rem; height: 3rem; margin-bottom: .5rem; }
  h1 { margin: 0; font-size: 2rem; line-height: 1.15; }
  p { margin: .35rem 0 0; }
  .version { font-size: 1.2rem; font-weight: 600; }
  dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: .25rem .75rem; margin: 1rem 0 0; text-align: left; }
  dd { margin: 0; }
  code, time { font-variant-numeric: tabular-nums; }
  footer { margin-top: 1rem; }
</style>
<main>
  <img src="${htmlText(logo)}" alt="">
  <h1>${htmlText(name)}</h1>
  <p class="version">Version ${htmlText(version)}</p>
  <dl>
    <dt>Commit</dt><dd><code>${htmlText(commit)}</code></dd>
    <dt>Built (UTC)</dt><dd><time>${htmlText(timestamp)}</time></dd>
  </dl>
  <footer>© ${now.getFullYear()} ${htmlText(BRAND.copyrightHolder)}</footer>
</main>
</html>`
}
