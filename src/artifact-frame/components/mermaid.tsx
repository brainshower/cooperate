// `@/components/mermaid` — a Mermaid diagram in the frame theme's colours.
// Strict security: no scripts, no links that leave the frame.
import { useEffect, useId, useState } from 'react'

let loaded: Promise<typeof import('mermaid').default> | null = null
function loadMermaid() {
  loaded ??= import('mermaid').then(module => module.default)
  return loaded
}

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

function themeVariables() {
  return {
    background: cssVar('--background'),
    primaryColor: cssVar('--card'),
    primaryTextColor: cssVar('--foreground'),
    primaryBorderColor: cssVar('--border'),
    secondaryColor: cssVar('--secondary'),
    tertiaryColor: cssVar('--muted'),
    lineColor: cssVar('--muted-foreground'),
    textColor: cssVar('--foreground'),
    mainBkg: cssVar('--card'),
    nodeBorder: cssVar('--input'),
    clusterBkg: cssVar('--muted'),
    titleColor: cssVar('--foreground'),
    edgeLabelBackground: cssVar('--background'),
    fontFamily: getComputedStyle(document.body).fontFamily,
  }
}

/** Re-render when the viewer pushes a new theme (main.tsx dispatches it). */
function useThemeVersion(): number {
  const [version, setVersion] = useState(0)
  useEffect(() => {
    const bump = () => setVersion(v => v + 1)
    window.addEventListener('artifact:theme', bump)
    return () => window.removeEventListener('artifact:theme', bump)
  }, [])
  return version
}

export function Mermaid({ chart, className }: { chart: string; className?: string }) {
  const id = `mermaid-${useId().replace(/[^a-zA-Z0-9]/g, '')}`
  const version = useThemeVersion()
  const [svg, setSvg] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    let cancelled = false
    void loadMermaid().then(async mermaid => {
      mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'base', themeVariables: themeVariables() })
      try {
        const result = await mermaid.render(`${id}-${version}`, chart)
        if (!cancelled) { setSvg(result.svg); setError('') }
      } catch (reason) {
        if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason))
      }
    })
    return () => { cancelled = true }
  }, [chart, id, version])
  if (error) return <pre className={className} style={{ whiteSpace: 'pre-wrap', color: 'var(--destructive)' }}>{error}</pre>
  return <div className={className} data-mermaid="" dangerouslySetInnerHTML={{ __html: svg }} />
}

export default Mermaid
