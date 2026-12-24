import type { ButtonHTMLAttributes, ReactNode } from 'react'
export default function Chip({ leading, trailing, children, className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { leading?: ReactNode; trailing?: ReactNode }) {
  return <button type="button" className={`inline-flex h-[22px] shrink-0 items-center gap-[5px] rounded-[6px] border border-subtle bg-surface-2 px-[8px] text-[10.5px] text-secondary ${className}`} {...props}>{leading}{children}{trailing}</button>
}
