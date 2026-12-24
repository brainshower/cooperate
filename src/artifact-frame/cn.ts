// shadcn's `cn` helper. The upstream sources import it from "cn"; the frame
// build aliases that id here (the upstream files stay unmodified).
import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
