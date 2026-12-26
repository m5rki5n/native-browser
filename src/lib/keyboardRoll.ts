import { virtualKeyboardContainerClasses } from './staticClasses'
import { note } from './diagnostics'

const className = virtualKeyboardContainerClasses?.VirtualKeyboardContainer

const canStyle = () => { try { return !!className && CSS.supports('selector(:has(a))') } catch { return false } }

/**
 * Steam takes its bottom bar away the moment the keyboard opens. Here the bar stays, and the keyboard rolls over it.
 * The styles put it below the keyboard and hide it once it is covered. Returns how to undo it.
 */
export function keepBottomBar(windowRouter: any, isShown: () => boolean) {
    const store = windowRouter?.FooterStore
    if (!canStyle() || typeof store?.BShowFooter !== 'function' || typeof store.m_bKeyboardVisible !== 'boolean') return () => { }
    const { BShowFooter } = store
    const patched = function (this: any) {
        return BShowFooter.call(store) || (store.m_bKeyboardVisible && !store.m_iHideFooterCount && isShown())
    }
    try { store.BShowFooter = patched } catch (e) { note(`bottom bar: ${e}`) }
    return () => { if (store.BShowFooter === patched) delete store.BShowFooter }
}

/**
 * A web page lies on top of Steam's interface, so the keyboard cannot cover it. Instead, the page's lower edge moves up
 * together with the keyboard's upper edge, which looks the same.
 */
export function rollOver(browserView: any, getWindow: () => Window | undefined, isOpen: () => boolean) {
    if (!className || typeof browserView?.SetBounds !== 'function') return
    const setBounds = browserView.SetBounds.bind(browserView)
    let last = [NaN, NaN, NaN, NaN]
    let frame = 0
    browserView.SetBounds = (...bounds: number[]) => {
        const [x, y, width, height] = bounds
        const view = getWindow()
        view?.cancelAnimationFrame(frame)
        const [lastX, lastY, lastWidth, before] = last
        const same = Math.abs(x - lastX) < 1 && Math.abs(y - lastY) < 1 && Math.abs(width - lastWidth) < 1
        const keyboard = same && before - height > 80 && isOpen() ? view?.document.querySelector(`.${className} > *`) : undefined
        if (!view || !keyboard) { last = bounds; setBounds(...bounds); return }
        const start = view.performance.now()
        let now = before
        const step = () => {
            const wanted = Math.min(now, Math.max(height, Math.ceil(keyboard.getBoundingClientRect().top - y)))
            const over = wanted <= height + 1 || !keyboard.isConnected || view.performance.now() - start > 400
            if (over) { last = bounds; setBounds(...bounds); return }
            // Each step makes the page arrange itself anew, so leave out the ones nobody sees
            if (now - wanted >= 6) { now = wanted; last = [x, y, width, now]; setBounds(x, y, width, now) }
            frame = view.requestAnimationFrame(step)
        }
        step()
    }
}
