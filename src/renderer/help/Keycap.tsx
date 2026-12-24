import type { ReactNode } from 'react'

export function Keycap({ children, onFill = false }: { children: ReactNode; onFill?: boolean }) {
  return <kbd data-testid="keycap" className={`inline-block whitespace-nowrap rounded-[5px] border border-b-2 px-[7px] py-0.5 text-[12px] leading-4 font-normal [font-family:inherit] ${onFill
    ? 'bg-white/[0.12] border-white/30 text-white'
    : 'bg-surface-3 border-strong text-primary'}`}>{children}</kbd>
}
