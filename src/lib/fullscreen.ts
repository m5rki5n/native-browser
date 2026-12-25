import { browserClasses } from './staticClasses'
import { note } from './diagnostics'

let restore: (() => void) | undefined

/** Where the page belongs on screen. Not every element around it has a size of its own. */
const pageArea = (view: Window) => {
    const inside = [browserClasses?.ExternalBrowserContainer, 'focus-container'].filter(Boolean)
        .map(name => view.document.querySelector(`.tabbedBrowserContainer .${name}`)).filter(Boolean) as Element[]
    return inside.find(element => { const { width, height } = element.getBoundingClientRect(); return width > 0 && height > 0 }) ?? inside[0]
}

/**
 * Gives a video the whole screen, over Steam's bars. Steam does this for its own pages by fixing them to the window, but
 * anything around the page that has a transform or the like keeps it inside its own area.
 */
export function setFullscreen(view: Window | undefined, page: any, on: boolean) {
    restore?.()
    restore = undefined
    if (!view) return
    const area = pageArea(view) as HTMLElement | undefined
    if (on) {
        const changed: [HTMLElement, string | null][] = []
        for (let element: HTMLElement | null = area ?? null; element && element !== view.document.body; element = element.parentElement) {
            const { transform, filter, perspective, contain, willChange } = view.getComputedStyle(element)
            const backdrop = view.getComputedStyle(element).getPropertyValue('backdrop-filter')
            if ([transform, filter, perspective, backdrop].every(value => !value || value === 'none') && (!contain || contain === 'none') && !/transform|filter|perspective/.test(willChange)) continue
            changed.push([element, element.getAttribute('style')])
            for (const name of ['transform', 'filter', 'perspective', 'backdrop-filter', 'contain', 'transition', 'animation']) element.style.setProperty(name, 'none', 'important')
            element.style.setProperty('will-change', 'auto', 'important')
        }
        restore = () => changed.forEach(([element, style]) => style === null ? element.removeAttribute('style') : element.setAttribute('style', style))
    }
    if (!page) return
    const place = () => {
        const current = pageArea(view)
        const bounds = on ? { left: 0, top: 0, width: view.innerWidth, height: view.innerHeight } : current?.getBoundingClientRect()
        if (!bounds?.width || !bounds.height) return
        try { page.SetBounds(bounds.left, bounds.top, bounds.width, bounds.height) } catch (e) { note(`fullscreen: ${e}`) }
    }
    // Steam places the page itself as well, so have the last word
    for (const delay of [0, 60, 250]) setTimeout(() => { if (!!restore === on) place() }, delay)
    note(`fullscreen: ${on}`)
}
