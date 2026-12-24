import { expect, type Locator, type Page, type TestInfo } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { colorContrastRatio } from '../../src/shared/colors'

export type SlideoutCaptureOptions = {
  /** Puts the slideout in the state to capture, in each theme (a hover, a focus). */
  prepare?: () => Promise<void>
  /** The redline checks for this state, in each theme; `agent` is the theme's agent color. */
  check?: (theme: { theme: string; agent: string }) => Promise<void>
  /** Also open and capture the ⋯ menu when the slideout has one (default true). */
  menu?: boolean
}

/** Capture actual window chrome and all specified themes, including opened menu. The checks
 *  every slideout shares (header, width, buttons, question text, choices) are made here; the
 *  checks for one state come from the caller's `check`, so they stay in the test. */
export async function captureSlideout(page: Page, slideout: Locator, label: string, info: TestInfo, options: SlideoutCaptureOptions = {}) {
  const folder = info.outputPath('design-evidence'); mkdirSync(folder, { recursive: true })
  await slideout.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  const measurements: unknown[] = []
  for (const theme of ['dark-cold', 'dark-warm', 'clay-light', 'light-subtle', 'one-light']) {
    await page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
    await options.prepare?.()
    await expect(slideout.locator('[data-slideout-header]')).toHaveCSS('height', '35px')
    await expect(slideout).toHaveCSS('width', '330px')
    const agent = await page.evaluate(() => { const probe=document.createElement('span');probe.style.color='rgb(var(--agent-rgb))';document.body.append(probe);const value=getComputedStyle(probe).color;probe.remove();return value })
    const primary = slideout.getByRole('button', {name:/^(Send|Done|Accept|Finish approval|Give it back|Grant ownership|Yes|Close)$/})
    for (const button of await primary.all()) {
      const [fill, label] = await button.evaluate(el => {
        const style = getComputedStyle(el)
        const context = document.createElement('canvas').getContext('2d')!
        return [style.backgroundColor, style.color].map(color => {
          context.clearRect(0, 0, 1, 1)
          context.fillStyle = color
          context.fillRect(0, 0, 1, 1)
          const rgb = Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3))
          return `#${rgb.map(channel => channel.toString(16).padStart(2, '0')).join('')}`
        })
      })
      expect(colorContrastRatio(fill, label), `${theme}: primary button text contrast`).toBeGreaterThanOrEqual(4.5)
      await expect(button).toHaveCSS('height', '26px')
      await expect(button).toHaveCSS('border-radius', '7px')
    }
    for (const text of await slideout.locator('[data-question-text]').all()) await expect(text).toHaveCSS('font-size','13px')
    for (const choice of await slideout.locator('[role=radio], [role=checkbox]').all()) { await expect(choice).toHaveCSS('font-size','12.5px');await expect(choice).toHaveCSS('padding','7px 9px') }
    await options.check?.({ theme, agent })
    measurements.push({ theme, form: await slideout.getAttribute('data-placement'), rect: await slideout.boundingBox(), elements: await slideout.evaluate(el => {
      const selectors = [':scope', '[data-slideout-resize]', '[data-slideout-resize] > div > div', '[data-slideout-header]' , '[data-question]', '[data-question-text]', '[data-question-number]', '[role=radio]', '[role=checkbox]', 'textarea', 'button', '[data-agent-note]', '[data-worker-details]', '[data-worker-model-picker]', '[role=alert]', '[role=status]', '[role=menu]', '[role=menuitem]', 'p', '[data-question-number]', 'button span', 'input', 'label']
      return Object.fromEntries(selectors.map(selector => [selector, (selector === ':scope' ? [el] : [...el.querySelectorAll(selector)]).map(item => {
        const s = getComputedStyle(item)
        return { text: item.textContent?.trim().slice(0,100), width:s.width,height:s.height,cursor:s.cursor,outline:s.outline,transition:s.transition,focused:item===document.activeElement,fontSize:s.fontSize,fontWeight:s.fontWeight,color:s.color,background:s.backgroundColor,border:s.border,radius:s.borderRadius,padding:s.padding,lineHeight:s.lineHeight,gap:s.gap,margin:s.margin,shadow:s.boxShadow,opacity:s.opacity }
      })]))
    }) })
    await page.screenshot({ path: path.join(folder, `${label}.${theme}.png`) })
    await slideout.screenshot({ path: path.join(folder, `${label}.${theme}.slideout.png`) })
    const more = slideout.getByRole('button', { name: 'More', exact: true })
    if (options.menu !== false && await more.count()) {
      await more.click()
      await expect(slideout.getByRole('menu')).toHaveCSS('width', '230px')
      await page.screenshot({ path: path.join(folder, `${label}-menu.${theme}.png`) })
      await slideout.getByRole('menu').screenshot({ path: path.join(folder, `${label}-menu.${theme}.slideout.png`) })
      measurements.push({theme, menu: await slideout.getByRole('menu').evaluate(el => [el, ...el.querySelectorAll('button,p')].map(item => {const s=getComputedStyle(item);return {text:item.textContent,width:s.width,height:s.height,padding:s.padding,margin:s.margin,fontSize:s.fontSize,lineHeight:s.lineHeight,color:s.color,background:s.backgroundColor,radius:s.borderRadius,border:s.border,shadow:s.boxShadow}}))})
      await more.click()
    }
  }
  writeFileSync(path.join(folder, `${label}.json`), JSON.stringify(measurements, null, 2))
}
