import type { ButtonHTMLAttributes } from 'react'
import { Gear } from '@phosphor-icons/react'
import { HeaderIconButton } from './HeaderIconButton'
/** A panel without settings sections has no gear and leaves no header gap. */
export function SettingsButton({ sections, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; sections: readonly string[] }) {
  return sections.length > 0 ? <HeaderIconButton {...props}><Gear size={13} /></HeaderIconButton> : null
}
