import { useAppStore } from '../stores/appStore'

// A diagram or pasted picture has no workspace path. Keep its data out of
// saved layouts and the recent-files list, and release it with its panel.
const images = new Map<string,string>()
export function inlineImage(panelId:string) { return images.get(panelId) }

export function openInlineImage(workspaceId:string, title:string, src:string) {
  if (!src.startsWith('data:image/')) return
  const store=useAppStore.getState()
  const id=store.createDocument(workspaceId,undefined,'image')
  if (!id) return
  images.set(id,src)
  store.updatePanelTitle(workspaceId,id,title)
  const stop=useAppStore.subscribe(state=>{
    if (state.workspaces.find(ws=>ws.id===workspaceId)?.panels[id]) return
    images.delete(id)
    stop()
  })
}
