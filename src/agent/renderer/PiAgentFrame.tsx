import {quickFiles,quickResources} from './QuickOutcomeLines'
import {useChatsStore} from '../../renderer/stores/chatsStore'
import { TimelinePane, useTimeline } from './timeline/TimelinePane'
import { TimelineContext } from './timeline/TimelineShading'
import { requestChatJump } from './chatJumpRequests'
import { useSettingsStore } from '../../renderer/stores/settingsStore'
import { useSlideOutPrefs, slideOutWidth } from './slideout/slideOutPrefs'
import { useMemo } from 'react'
import { useCodingStore } from './codingStore'
import { directAgentKey } from './directChatSession'
import { MediaSection, mediaItems } from './sections/MediaSection'
// The agent window frame
// (REQ-027, REQ-031, REQ-037): the header, an optional read-only banner, the
// chat, and the slide-out beside it (docked at ≥640px) or over it.

import { agentFindKey, FindBar } from './find/FindBar'
import { useCallback, useContext, useState } from 'react'
import { ReadingContext } from './readingContext'
import { readingColumn, conversationWidth } from './readingColumn'
import type { ViewProps } from './header/ViewMenu'
import './reading.css'
import { CateAgentPanelChrome } from './AgentPanelChrome'
import { useAgentOverview, useElementWidth } from './header/agentHeaderHooks'
import { SlideOut } from './slideout/SlideOut'
import { slideOutOverlays, useSlideOutOpen } from './slideout/slideOutPrefs'
import { SubAgentsSection } from './sections/SubAgentsSection'
import { ResourcesSection } from './sections/ResourcesSection'
import { ToolsSection, useToolOverviewRows } from './sections/ToolsSection'
import { FilesSection } from './sections/FilesSection'
import { SkillsSection, useRequestSkills } from './sections/SkillsSection'
import { ReopenedBanner } from './ReopenedBanner'
import { PanelZoomContext } from '../../renderer/panelHeader/PanelZoomContext'

/** At or below this width the header chip collapses to its dot (REQ-027 AC6). */
export const HEADER_NARROW_WIDTH = 360

export function PiAgentFrame({ marked, chatId, rootPath, workspaceId, actorId, panelId, chatRunning = false, readOnly = false, archived, quick, reading, children }: {
  marked?: boolean
  chatId?: string
  rootPath?: string
  reading?: Pick<ViewProps, 'view' | 'onChange'>
  workspaceId: string
  actorId?: string
  chatRunning?: boolean
  panelId?: string
  archived?: boolean
  readOnly?: boolean
  quick?: boolean
  children: React.ReactNode
}) {
  const [finding,setFinding]=useState(false)
  const find=()=>{
    setFinding(true)
    area.current?.querySelector<HTMLInputElement>('[data-chat-find] input')?.select()
  }
  const [area, areaWidth] = useElementWidth<HTMLDivElement>()
  const available = area.current ? conversationWidth(area.current) : areaWidth
  const fontSize = area.current ? parseFloat(getComputedStyle(area.current).fontSize) || 16 : 16
  const layout = reading && readingColumn(available, fontSize, reading.view.width)
  const [ref, width] = useElementWidth<HTMLDivElement>()
  const { zoom, contentZoom = zoom } = useContext(PanelZoomContext)
  const openKey = `${workspaceId}:panel:${panelId ?? actorId ?? 'default'}`
  const open = useSlideOutOpen(state => state.panels[openKey] ?? false)
  const setOpen = useCallback((value: boolean) => useSlideOutOpen.getState().setOpen(openKey, value), [openKey])
  // Canvas width includes its border; the inner frame is narrower by those pixels.
  const panelWidth = ref.current?.closest<HTMLElement>('[data-node-id]')?.offsetWidth ?? width * contentZoom
  const overview = useAgentOverview(workspaceId, actorId)
  useRequestSkills(workspaceId, actorId, overview?.actor.host, open)
  const overlay = slideOutOverlays(width, 'panel')
  const close = useCallback(() => setOpen(false), [setOpen])
  const pi = overview?.actor.host !== 'terminal'
  const tools = useToolOverviewRows(actorId, workspaceId)
  const [opened, show] = useState(false)
  const messages = useCodingStore(state => chatId && (open || opened) ? state.panels[directAgentKey(chatId)]?.messages : undefined)
  const media = useMemo(() => open ? mediaItems(messages ?? []) : [], [open,messages])
  const timeline = useTimeline(rootPath, marked ? chatId : undefined)
  const [active, setActive] = useState(0)
  const data = opened ? timeline : undefined
  const right = useSlideOutPrefs(state => state.width)
  const over = width - (open && !overlay ? slideOutWidth(right,width,true) : 0) < 640
  const model = useSettingsStore(state => (state.agentTimelineModel ?? state.agentDefaultModel)?.model)
  function select(index:number) {
    if (!data) return
    const entry = data.entries[index]
    const transcript = area.current?.querySelector<HTMLElement>('[data-pi-transcript]')
    const part = transcript?.querySelector<HTMLElement>('[data-timeline-part="' + index + '"]')
    if (part) {
      part.dispatchEvent(new CustomEvent('cate-chat-jump',{bubbles:true}))
      part.scrollIntoView({block:'start'})
    } else requestChatJump({chatId:data.chatId, role:'user', entryId:entry.startEntryId, text:''})
    setActive(index)
  }
  const chats = useChatsStore(state => state.chatsByRoot[rootPath ?? ''])
  const fromQuick = chatId && chats ? quickResources(chats,chatId) : []
  const filesFromQuick = chatId && chats ? quickFiles(chats,chatId) : []
  const empty = !filesFromQuick.length && !fromQuick.length && !media.length && !tools.length && (!overview || (!overview.subAgents?.length && (!pi || (!overview.resources?.length && !overview.files?.length && !overview.skills?.length))))
  return (
    <div ref={ref} onKeyDown={reading ? event=>agentFindKey(event,find) : undefined} data-cate-agent-host="panel" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <CateAgentPanelChrome
        timeline={timeline ? { open:opened, toggle:()=>show(value=>!value) } : undefined}
        finding={finding}
        onFind={find}
        reading={reading && { ...reading, available, fontSize }}
        workspaceId={workspaceId}
        actorId={actorId}
        overview={overview}
        chatRunning={chatRunning}
        slideOutOpen={open}
        onToggleSlideOut={() => setOpen(!open)}
        narrow={panelWidth > 0 && panelWidth <= HEADER_NARROW_WIDTH}
        readOnly={readOnly}
      />
      {readOnly && !archived && !quick && <ReopenedBanner />}
      <div className="relative flex min-h-0 flex-1">
        {data && <TimelinePane data={data} messages={messages} overlay={over} active={active} model={model ?? ''}
          onSelect={select} onClose={()=>show(false)}/>}
        {/* Overlaid, a click on the chat closes the slide-out (REQ-031 AC6). */}
        <div ref={area} data-testid="agent-reading-area" data-reading-area={reading?.view.width}
          style={layout && available ? {
            '--reading-column': layout.column + 'px',
            '--reading-box': layout.composer + 'px',
            '--reading-wide': layout.fills + 'px',
            '--reading-side': layout.side + 'px',
          } as React.CSSProperties : undefined}
          className="flex min-h-0 min-w-0 flex-1 flex-col" onPointerDownCapture={open && overlay ? close : undefined}>
          {finding && <FindBar onClose={()=>setFinding(false)} />}
          <TimelineContext.Provider value={{data, active, onActive:setActive}}>
            <ReadingContext.Provider value={reading?.view}>{children}</ReadingContext.Provider>
          </TimelineContext.Provider>
        </div>
        <SlideOut open={open} onClose={close} hostWidth={width} overlay={overlay} empty={empty}>
          {actorId && <>
            <SubAgentsSection actorId={actorId} workspaceId={workspaceId} />
            <ResourcesSection additional={fromQuick} actorId={actorId} workspaceId={workspaceId} />
            <FilesSection additional={filesFromQuick} actorId={actorId} workspaceId={workspaceId} />
            {chatId && <MediaSection chatId={chatId} items={media} workspaceId={workspaceId} rootPath={rootPath}/>}
            <ToolsSection rows={tools} />
            <SkillsSection actorId={actorId} workspaceId={workspaceId} />
          </>}
        </SlideOut>
      </div>
    </div>
  )
}
