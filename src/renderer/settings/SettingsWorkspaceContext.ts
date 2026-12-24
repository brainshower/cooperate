import { createContext } from 'react'
export const SettingsWorkspaceContext = createContext<{ id: string; name: string } | undefined>(undefined)
