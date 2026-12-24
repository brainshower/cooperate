export interface Match { id:string; offset:number; range:Range }

// ChatThread mounts all messages, including those outside the viewport. Read
// the rendered prose so Markdown syntax and hidden rows cannot become hits.
export function findInChat(host:HTMLElement,query:string):Match[] {
  if (query.length<2) return []
  const hits:Match[]=[]
  const pattern=new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'giu')
  const walker=document.createTreeWalker(host,NodeFilter.SHOW_TEXT)
  const offsets=new Map<string,number>()
  let block:Element|null=null
  let row=''
  let text=''
  const nodes:{node:Node;at:number}[]=[]
  function finish() {
    const base=offsets.get(row) ?? 0
    let i=0
    for (const hit of text.matchAll(pattern)) {
      const range=document.createRange()
      while (nodes[i+1]?.at<=hit.index) i++
      range.setStart(nodes[i].node,hit.index-nodes[i].at)
      const end=hit.index+hit[0].length
      while (nodes[i+1]?.at<end) i++
      range.setEnd(nodes[i].node,end-nodes[i].at)
      hits.push({id:row,offset:base+hit.index,range})
    }
    offsets.set(row,base+text.length)
    nodes.length=0
    text=''
  }
  let node:Node|null
  while ((node=walker.nextNode())) {
    const parent=node.parentElement
    const id=parent?.closest<HTMLElement>('[data-message-id]')?.dataset.messageId
    if (!id || !parent || parent.closest('[hidden],svg,[data-mermaid-diagram],[data-work-box],[data-work-mark],[aria-hidden=true]')) continue
    const container=parent.closest('p,li,td,th,pre,div,h1,h2,h3,h4,h5,h6')
    if (block!==container || row!==id) finish()
    row=id
    block=container
    nodes.push({node,at:text.length})
    text+=node.textContent
  }
  finish()
  return hits
}
