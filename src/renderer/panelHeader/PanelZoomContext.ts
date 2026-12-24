import { createContext } from 'react'
export const PanelZoomContext = createContext<{ zoom: number; contentZoom?: number; reset(): void }>({ zoom: 1, reset: () => {} })
