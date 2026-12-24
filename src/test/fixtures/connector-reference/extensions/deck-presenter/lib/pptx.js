// Reads a .pptx into a plain slide model: per slide its background, layout
// decorations and items (text boxes, pictures, lines) with positions in inches
// and the text styles inherited from layout and master. Pictures come back as
// data URLs. Works in the panel and in node (for tests).
import { readZip } from "./zip.js"

// ---- tiny XML reader -------------------------------------------------------
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }
const unesc = s => s.replace(/&(#x?[0-9a-fA-F]+|\w+);/g, (m, e) =>
  e[0] === "#" ? String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENT[e] ?? m))
export function parseXml(src) {
  const root = { name: "#root", attrs: {}, kids: [], text: "" }
  const stack = [root]
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g
  let m
  while ((m = re.exec(src))) {
    const top = stack[stack.length - 1]
    if (m[1] !== undefined) { top.text += m[1]; continue }
    if (m[6] !== undefined) { top.text += unesc(m[6]); continue }
    if (!m[3]) continue
    if (m[2]) { stack.pop(); continue }
    const attrs = {}
    m[4].replace(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g, (_, k, a, b) => { attrs[k] = unesc(a ?? b); return "" })
    const el = { name: m[3], attrs, kids: [], text: "" }
    top.kids.push(el)
    if (!m[5]) stack.push(el)
  }
  return root.kids[0]
}
const kid = (el, name) => el?.kids.find(k => k.name === name) || null
const kidsOf = (el, name) => (el ? el.kids.filter(k => k.name === name) : [])
function all(el, name, out = []) {
  if (!el) return out
  for (const k of el.kids) { if (k.name === name) out.push(k); all(k, name, out) }
  return out
}
const first = (el, name) => all(el, name)[0] || null

// ---- helpers ---------------------------------------------------------------
const EMU = 914400
const MAP = { bg1: "lt1", tx1: "dk1", bg2: "lt2", tx2: "dk2" }
const norm = p => { const out = []; for (const s of p.split("/")) { if (s === "..") out.pop(); else if (s && s !== ".") out.push(s) } return out.join("/") }
const dir = p => p.split("/").slice(0, -1).join("/")

export async function parsePptx(buffer) {
  const z = readZip(buffer)
  const dom = async p => { const t = await z.text(p); return t ? parseXml(t) : null }
  async function rels(p) {
    const rp = `${dir(p)}/_rels/${p.split("/").pop()}.rels`
    const d = await dom(rp); const out = {}
    for (const r of all(d, "Relationship")) out[r.attrs.Id] = r.attrs.TargetMode === "External" ? null : norm(`${dir(p)}/${r.attrs.Target}`)
    return out
  }
  const presPath = "ppt/presentation.xml"
  const pres = await dom(presPath)
  if (!pres) throw new Error("This file isn't a PowerPoint deck (ppt/presentation.xml is missing).")
  const prel = await rels(presPath)
  const sz = first(pres, "p:sldSz")
  const size = { w: sz ? +sz.attrs.cx / EMU : 13.333, h: sz ? +sz.attrs.cy / EMU : 7.5 }

  const themePath = Object.values(prel).find(v => v && /theme\d*\.xml$/.test(v)) || "ppt/theme/theme1.xml"
  const theme = await dom(themePath)
  const scheme = {}
  for (const c of first(theme, "a:clrScheme")?.kids || []) {
    const s = first(c, "a:srgbClr"), y = first(c, "a:sysClr")
    scheme[c.name.slice(2)] = s ? s.attrs.val : y ? y.attrs.lastClr : "000000"
  }
  const color = el => {
    if (!el) return null
    const s = first(el, "a:srgbClr"); if (s) return "#" + s.attrs.val
    const c = first(el, "a:schemeClr"); if (c) return "#" + (scheme[MAP[c.attrs.val] || c.attrs.val] || "000000")
    return null
  }
  // Theme line widths (pt) for <a:lnRef idx="n"> on shapes styled by the theme.
  const lnW = all(first(theme, "a:lnStyleLst"), "a:ln").map(l => (+l.attrs.w || 12700) / 12700)
  // Outer shadows: explicit <a:effectLst> on the shape wins (an empty one means none);
  // otherwise the theme effect style picked by <a:effectRef idx>. Units: inches.
  const fxStyles = all(first(theme, "a:effectStyleLst"), "a:effectStyle").map(s => first(s, "a:outerShdw"))
  const PRST = { black: "000000", white: "FFFFFF", gray: "808080", red: "FF0000", blue: "0000FF", green: "008000" }
  function shadowOf(c) {
    const spPr = kid(c, "p:spPr"); const lst = kid(spPr, "a:effectLst")
    let sh = null, ref = null
    if (lst) sh = kid(lst, "a:outerShdw")
    else { ref = first(kid(c, "p:style"), "a:effectRef"); if (ref && +ref.attrs.idx > 0) sh = fxStyles[+ref.attrs.idx - 1] || null }
    if (!sh) return null
    const ce = sh.kids[0]; if (!ce) return null
    let hex = "000000"
    if (ce.name === "a:srgbClr") hex = ce.attrs.val
    else if (ce.name === "a:prstClr") hex = PRST[ce.attrs.val] || "000000"
    else if (ce.name === "a:schemeClr") hex = ce.attrs.val === "phClr" ? (ref && color(ref) || "#000000").slice(1) : scheme[MAP[ce.attrs.val] || ce.attrs.val] || "000000"
    else if (ce.name === "a:sysClr") hex = ce.attrs.lastClr || "000000"
    const al = kid(ce, "a:alpha"); const a = al ? +al.attrs.val / 100000 : 1
    const dist = (+sh.attrs.dist || 0) / EMU, dir = (+sh.attrs.dir || 0) / 60000 * Math.PI / 180
    const n = i => parseInt(hex.slice(i, i + 2), 16)
    return { dx: dist * Math.cos(dir), dy: dist * Math.sin(dir), blur: (+sh.attrs.blurRad || 0) / EMU, color: `rgba(${n(0)},${n(2)},${n(4)},${a})` }
  }
  const LINE_GEOS = /^(line|lineInv|straightConnector1|bentConnector[2-5]|curvedConnector[2-5])$/
  // A line or connector: its path kind, transform, colour, width, dash and arrow ends.
  function lineOf(c, g) {
    const spPr = kid(c, "p:spPr"); const ln = kid(spPr, "a:ln")
    if (ln && kid(ln, "a:noFill")) return null
    const ref = first(kid(c, "p:style"), "a:lnRef")
    const col = (ln && color(kid(ln, "a:solidFill"))) || (ref && color(ref)) || "#E2E8F0"
    const w = ln?.attrs.w ? +ln.attrs.w / 12700 : ref ? lnW[(+ref.attrs.idx || 1) - 1] || 1 : 1
    const x = first(spPr, "a:xfrm"); const pg = first(spPr, "a:prstGeom")
    const adj = {}
    for (const gd of all(pg, "a:gd")) { const m = /val\s+(-?\d+)/.exec(gd.attrs.fmla || ""); if (m) adj[gd.attrs.name] = +m[1] }
    const end = e => e && e.attrs.type && e.attrs.type !== "none" ? { type: e.attrs.type, w: e.attrs.w || "med", len: e.attrs.len || "med" } : null
    return {
      k: "line", g, color: col, shadow: shadowOf(c), width: w, geo: pg ? pg.attrs.prst : "line", adj,
      rot: x?.attrs.rot ? +x.attrs.rot / 60000 : 0, flipH: x?.attrs.flipH === "1", flipV: x?.attrs.flipV === "1",
      dash: first(ln, "a:prstDash")?.attrs.val || "solid", head: end(kid(ln, "a:headEnd")), tail: end(kid(ln, "a:tailEnd")),
    }
  }
  // Line and paragraph spacing of a <a:pPr>/<a:lvlNpPr>: ln is a multiple of single
  // spacing (spcPct), lnPt an exact line height in points (spcPts); bef/aft in points.
  function spacing(p) {
    const o = {}
    const lp = kid(kid(p, "a:lnSpc"), "a:spcPct"), lt = kid(kid(p, "a:lnSpc"), "a:spcPts")
    if (lp) { o.ln = +lp.attrs.val / 100000; o.lnPt = undefined } else if (lt) { o.lnPt = +lt.attrs.val / 100; o.ln = undefined }
    const af = kid(kid(p, "a:spcAft"), "a:spcPts"); if (af) o.aft = +af.attrs.val / 100
    const bf = kid(kid(p, "a:spcBef"), "a:spcPts"); if (bf) o.bef = +bf.attrs.val / 100
    return o
  }
  const xf = sp => {
    const x = first(sp, "a:xfrm"); if (!x) return null
    const o = kid(x, "a:off"), e = kid(x, "a:ext"); if (!o || !e) return null
    return [+o.attrs.x / EMU, +o.attrs.y / EMU, +e.attrs.cx / EMU, +e.attrs.cy / EMU]
  }
  const phkey = sp => {
    const ph = first(sp, "p:ph"); if (!ph) return null
    const t = ph.attrs.type || "body", i = ph.attrs.idx || "0"
    return t === "title" || t === "ctrTitle" ? "title|0" : `${t}|${i}`
  }
  function lvl1(sp) {
    const st = {}
    const p = first(sp, "a:lvl1pPr")
    if (p) {
      const d = first(p, "a:defRPr")
      if (d) {
        if (d.attrs.sz) st.sz = +d.attrs.sz / 100
        if (d.attrs.b) st.b = d.attrs.b === "1"
        if (d.attrs.i) st.i = d.attrs.i === "1"
        if (d.attrs.cap === "all") st.caps = true
        if (d.attrs.spc) st.spc = +d.attrs.spc / 100
        const c = color(d); if (c) st.color = c
      }
      if (p.attrs.algn) st.algn = p.attrs.algn
      Object.assign(st, spacing(p))
      const bu = first(p, "a:buChar"); if (bu) st.bullet = bu.attrs.char
    }
    const bp = first(sp, "a:bodyPr"); if (bp?.attrs.anchor) st.anchor = bp.attrs.anchor
    // "Shrink text on overflow": PowerPoint stores the scale it applied.
    const af = kid(bp, "a:normAutofit")
    if (af?.attrs.fontScale) st.scale = +af.attrs.fontScale / 100000
    if (af?.attrs.lnSpcReduction) st.lnRed = +af.attrs.lnSpcReduction / 100000
    return st
  }
  const masterPath = Object.values(prel).find(v => v && /slideMasters\/slideMaster\d+\.xml$/.test(v))
  const master = masterPath ? await dom(masterPath) : null
  const mrel = masterPath ? await rels(masterPath) : {}
  const MS = { title: lvl1(first(master, "p:titleStyle")), body: lvl1(first(master, "p:bodyStyle")) }

  function shapesOf(d, rel, php, userOnly) {
    const items = []
    const tree = first(d, "p:spTree"); if (!tree) return items
    for (const c of tree.kids) {
      const nv = first(c, "p:cNvPr"); const name = nv ? nv.attrs.name : ""
      const key = phkey(c)
      if (userOnly && key) continue
      const lp = key && php ? php[key] : null
      if (c.name === "p:pic") {
        const b = first(c, "a:blip"); if (!b) continue
        const src = rel[b.attrs["r:embed"]]; const g = xf(c) || lp?.g
        if (!src || !g) continue
        const pg = first(c, "a:prstGeom"); const geo = pg ? pg.attrs.prst : lp?.geo || "rect"
        const al = first(c, "a:alphaModFix"); const alpha = al ? +al.attrs.amt / 100000 : 1
        const ln = first(kid(c, "p:spPr"), "a:ln")
        const ring = ln && ln.attrs.w ? [+ln.attrs.w / 12700, color(ln)] : lp?.ring || null
        items.push({ k: "img", name, g, src, geo, alpha, ring, shadow: shadowOf(c) })
      } else if (c.name === "p:cxnSp") {
        const g = xf(c); const l = g && lineOf(c, g); if (l) items.push({ ...l, name })
      } else if (c.name === "p:sp") {
        let g = xf(c); let st = {}
        if (lp) { g = g || lp.g; st = { ...lp.st } }
        if (key) st = { ...(key.startsWith("title|") ? MS.title : MS.body), ...st }
        Object.assign(st, lvl1(c))
        if (!g) continue
        const spPr = kid(c, "p:spPr")
        const fill = spPr ? color(kid(spPr, "a:solidFill")) : null
        const pg = first(spPr, "a:prstGeom"); const geo = pg ? pg.attrs.prst : "rect"
        if (LINE_GEOS.test(geo) && !first(c, "a:t")) { const l = lineOf(c, g); if (l) items.push({ ...l, name }); continue }
        const lnEl = kid(spPr, "a:ln")
        const stroke = lnEl && !kid(lnEl, "a:noFill") ? color(kid(lnEl, "a:solidFill")) : null
        const outline = stroke ? [lnEl.attrs.w ? +lnEl.attrs.w / 12700 : 0.75, stroke] : null
        const paras = []
        for (const p of all(c, "a:p")) {
          const runs = []
          for (const r of kidsOf(p, "a:r")) {
            const t = all(r, "a:t").map(x => x.text).join("")
            const rp = kid(r, "a:rPr"); const rs = {}
            if (rp) {
              if (rp.attrs.b) rs.b = rp.attrs.b === "1"
              if (rp.attrs.i) rs.i = rp.attrs.i === "1"
              if (rp.attrs.u) rs.u = rp.attrs.u !== "none"
              if (rp.attrs.strike) rs.strike = rp.attrs.strike !== "noStrike"
              const lt = kid(rp, "a:latin")?.attrs.typeface; if (lt && !lt.startsWith("+")) rs.font = lt
              if (rp.attrs.sz) rs.sz = +rp.attrs.sz / 100
              if (kid(rp, "a:solidFill")) { const cc = color(rp); if (cc) rs.color = cc }
            }
            runs.push([t, rs])
          }
          const ppr = kid(p, "a:pPr"); const ps = {}
          if (ppr) {
            const bu = kid(ppr, "a:buChar"); if (bu) ps.bullet = bu.attrs.char
            if (kid(ppr, "a:buNone")) ps.bullet = null
            if (ppr.attrs.algn) ps.algn = ppr.attrs.algn
            Object.assign(ps, spacing(ppr))
          }
          if (runs.some(([t]) => t)) paras.push({ runs, ...ps })
        }
        if (!paras.length && !fill && !outline) continue
        items.push({ k: "text", name, g, st, paras, fill, outline, shadow: shadowOf(c), geo, ph: key ? key.split("|")[0] : null })
      }
    }
    return items
  }
  const bgOf = d => { const b = first(d, "p:bg"); return b ? color(b) : null }

  const layouts = {}
  const slides = []
  const masterDeco = master ? shapesOf(master, mrel, null, true) : []
  for (const sid of all(first(pres, "p:sldIdLst"), "p:sldId")) {
    const sp = prel[sid.attrs["r:id"]]; if (!sp) continue
    const d = await dom(sp); const rel = await rels(sp)
    const lp = Object.values(rel).find(v => v && v.includes("slideLayout"))
    if (lp && !layouts[lp]) {
      const ld = await dom(lp); const lrel = await rels(lp); const php = {}
      for (const c of first(ld, "p:spTree")?.kids || []) {
        const k = phkey(c); const g = xf(c)
        if (!k || !g) continue
        const pg = first(c, "a:prstGeom"); const ln = first(kid(c, "p:spPr"), "a:ln")
        php[k] = { g, st: lvl1(c), geo: pg ? pg.attrs.prst : "rect", ring: ln && ln.attrs.w ? [+ln.attrs.w / 12700, color(ln)] : null }
      }
      layouts[lp] = { name: first(ld, "p:cSld")?.attrs.name || "", php, deco: shapesOf(ld, lrel, null, true), bg: bgOf(ld), show: ld.attrs.showMasterSp !== "0" }
    }
    const L = lp ? layouts[lp] : { name: "", php: {}, deco: [], bg: null, show: true }
    let deco = [...L.deco]
    if (L.show && d.attrs.showMasterSp !== "0") deco = [...masterDeco, ...deco]
    slides.push({ layout: L.name, bg: bgOf(d) || L.bg || (master && bgOf(master)) || "#FFFFFF", deco, items: shapesOf(d, rel, L.php) })
  }
  const media = {}
  const MT = { jpg: "jpeg", jpeg: "jpeg", png: "png", gif: "gif", svg: "svg+xml", webp: "webp", bmp: "bmp" }
  for (const s of slides) for (const it of [...s.deco, ...s.items]) {
    if (it.k !== "img" || media[it.src]) continue
    const b = await z.bytes(it.src); if (!b) continue
    const ext = it.src.split(".").pop().toLowerCase()
    media[it.src] = { type: `image/${MT[ext] || "png"}`, bytes: b }
  }
  return { size, slides, media }
}
