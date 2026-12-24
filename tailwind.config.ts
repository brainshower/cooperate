import type { Config } from 'tailwindcss'

export default {
  content: [
    './src/renderer/index.html',
    './src/renderer/**/*.{ts,tsx}',
    './src/agent/renderer/**/*.{ts,tsx}',
    './src/skills/renderer/**/*.{ts,tsx}',
  ],
  // Tab tint classes are declared in src/shared/panels.ts, outside the content
  // globs; the context readout's is the first with no renderer-side literal.
  safelist: ['text-[var(--panel-context)]', 'text-[var(--panel-outline)]', 'text-[var(--panel-artifact)]', 'text-[var(--panel-extension)]'],
  darkMode: 'class',
  theme: {
    extend: {
      // Any bare `border` — or an invalid `border-*/NN` opacity modifier on a
      // custom utility class like `border-subtle` — falls back to this via
      // Preflight, instead of Tailwind's default bright gray-200. Keeps stray
      // borders theme-subtle on every theme.
      borderColor: {
        DEFAULT: 'var(--border-subtle)',
      },
      colors: {
        'canvas-bg': 'var(--canvas-bg)',
        'canvas-bg-light': 'var(--canvas-bg-alt)',
        'focus-blue': 'var(--focus-blue)',
        'node-border': 'var(--border-subtle)',
        'grid-dot': 'var(--grid-dot)',
        'grid-line': 'var(--grid-line)',
        'status-working': 'var(--status-working)',
        'status-waiting': 'var(--status-waiting)',
        'status-needs-input': 'var(--status-needs-input)',
        'status-failed': 'var(--status-failed)',
        'status-finished': 'var(--status-finished)',
        'voice-new': 'var(--voice-new)',
        'voice-continue': 'var(--voice-continue)',
        'voice-dictate': 'var(--voice-dictate)',
        'voice-recording': 'var(--voice-recording)',
        'surface-history': 'var(--surface-history)',
        'surface-history-raised': 'var(--surface-history-raised)',
        'section-agents': 'var(--section-agents)',
        'section-resources': 'var(--section-resources)',
        'section-files': 'var(--section-files)',
        'activity-green': 'var(--activity-green)',
        'activity-orange': 'var(--activity-orange)',
        'attention-fill': 'var(--attention-fill)',
        'primary-fill': 'var(--primary-fill)',
        'primary-fill-hover': 'var(--primary-fill-hover)',
        'titlebar-bg': 'var(--titlebar-bg)',
        'surface-0': 'var(--surface-0)',
        'surface-1': 'var(--surface-1)',
        'surface-2': 'var(--surface-2)',
        'surface-3': 'var(--surface-3)',
        'surface-4': 'var(--surface-4)',
        'surface-5': 'var(--surface-5)',
        'surface-6': 'var(--surface-6)',
        'surface-selected': 'var(--surface-selected)',
        'surface-border': 'var(--border-subtle)',
        'agent': 'rgb(var(--agent-rgb) / <alpha-value>)',
        'agent-light': 'rgb(var(--agent-light-rgb) / <alpha-value>)',
      },
      animation: {
        'pulse-activity': 'pulseActivity 1s ease-in-out infinite alternate',
        'sidebar-view-in': 'sidebarViewIn 200ms ease-out',
      },
      keyframes: {
        pulseActivity: {
          '0%': { opacity: '0.4' },
          '100%': { opacity: '1' },
        },
        sidebarViewIn: {
          '0%': { opacity: '0', transform: 'translateY(4px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
      },
    },
  },
  plugins: [],
} satisfies Config
