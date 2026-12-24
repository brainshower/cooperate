import { createContext } from 'react'
import type { ChatView } from '../../shared/types'

// Other conversation hosts retain the existing transcript and controls.
export const ReadingContext = createContext<ChatView | undefined>(undefined)
