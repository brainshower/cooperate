import React from 'react'

interface Props {
  x:number
  y:number
  left:number
  top:number
  working:boolean
  reduced:boolean
}
export function QuickChatLine({x,y,left,top,working,reduced}:Props) {
  const mid = (x + left) / 2
  const end = top + 23
  const reverse = `M${left} ${end} C${mid} ${end} ${mid} ${y} ${x} ${y}`
  // The 900 ms travel repeats every 1350 ms. The 700 ms ring runs on its own
  // cycle starting at arrival, overlapping the next departure by 250 ms.
  const motion = <animateMotion path={reverse} dur="1.35s" keyTimes="0;0.666667;1" keyPoints="0;1;1" calcMode="linear" repeatCount="indefinite"/>
  return <g color="rgb(var(--agent-rgb))">
    <path data-quick-line="" data-testid="quick-chat-line" d={`M${x} ${y} C${mid} ${y} ${mid} ${end} ${left} ${end}`} stroke="currentColor" strokeOpacity=".8" strokeWidth={working && reduced ? 3 : 2} strokeLinecap="round" fill="none"/>
    <circle cx={x} cy={y} r={3} fill="currentColor"/>
    {working && !reduced && <g fill="var(--status-working)">
      <g>
        <animate attributeName="opacity" values="1;1;0;0" keyTimes="0;0.666667;0.667;1" dur="1.35s" repeatCount="indefinite"/>
        {Array.from({length:16},(_,i)=><path key={i} d={reverse} pathLength={100} stroke="var(--status-working)" fill="none" strokeWidth={1+i/5} strokeOpacity={(i+1)/16} strokeDasharray="1.6 200">
          <animate attributeName="stroke-dashoffset" values={`${24-i*1.5};${-76-i*1.5};${-76-i*1.5}`} keyTimes="0;0.666667;1" dur="1.35s" repeatCount="indefinite"/>
        </path>)}
        <g>{motion}<circle r={8.5} opacity=".2"/><circle r={5} style={{filter:'drop-shadow(0 0 9px var(--status-working))'}}/><circle r={2.2} fill="var(--surface-1)"/></g>
      </g>
      <circle cx={x} cy={y} fill="none" opacity="0" stroke="var(--status-working)" strokeWidth={2}>
        <animate attributeName="r" begin="0.9s" values="4;24;24" keyTimes="0;0.518519;1" dur="1.35s" repeatCount="indefinite"/>
        <animate attributeName="opacity" begin="0.9s" values="1;0;0" keyTimes="0;0.518519;1" dur="1.35s" repeatCount="indefinite"/>
      </circle>
    </g>}
  </g>
}
