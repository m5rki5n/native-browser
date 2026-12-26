import { GamepadButton } from 'decky-frontend-lib'
import type BrowserTabHandler from './BrowserTabHandler'
import type { TabManager } from './TabManager'
import { pointer } from './Pointer'
import { menuIsOpen } from '../lib/menuHold'
import { note } from '../lib/diagnostics'
import { focusElement, focusedElement } from '../lib/focus'

const steamApp = 769
const directions = [GamepadButton.DIR_UP, GamepadButton.DIR_DOWN, GamepadButton.DIR_LEFT, GamepadButton.DIR_RIGHT]
// Steam's names for the areas that take over the controller. Anything else, such as the top bar, must not take it from a page.
const menuAreas = /modal|dialog|menu|popup|popover|overlay|keyboard|quickaccess|dropdown|picker/i

const navigation = () => (window as any).FocusNavController ?? (window as any).GamepadNavTree?.m_context?.m_controller

/**
 * Decides who has the controller: the web page or something of Steam's. Never both.
 * While the page has it, the sticks, D-pad and mouse buttons are taken before Steam's own selection can react to them.
 */
export class PageInput {
    installed = false
    owner = ''
    private tabManager: TabManager
    /** Buttons whose press was taken, so that the release is too */
    private taken = new Set<number>()
    private lastReclaim = 0
    /** The address box was chosen on purpose. The next use of the stick or a mouse button ends that. */
    private lent = false
    private repeat?: ReturnType<typeof setTimeout>
    private unregister: (() => void)[] = []
    private static focusedApp = steamApp

    constructor(tabManager: TabManager) { this.tabManager = tabManager }

    /** For as long as the plugin is loaded, because Steam only tells about changes */
    static watchFocusedApp() {
        try {
            return (SteamClient as any).System.UI.RegisterForFocusChangeEvents((event: any) => {
                PageInput.focusedApp = event?.focusedApp?.appid || steamApp
            })?.unregister as (() => void) | undefined
        } catch { return undefined }
    }

    lend() { this.lent = true }

    private reclaims: number[] = []

    start() {
        const controller = navigation()
        if (typeof controller?.SetCatchAllGamepadInput === 'function') {
            const registration = controller.SetCatchAllGamepadInput(this.onButton)
            this.unregister.push(() => registration?.Unregister?.())
            this.installed = true
        } else note('Steam has no input hook, using its selection events')
        pointer.onDpad = this.onDpad
        const timer = setInterval(this.update, 32)
        this.unregister.push(() => clearInterval(timer))
        this.update()
    }

    stop() {
        this.unregister.splice(0).forEach(unregister => unregister())
        this.installed = false
        this.taken.clear()
        clearTimeout(this.repeat)
        pointer.onDpad = undefined
        pointer.suspend(false)
    }

    /** The web page on screen, if there is one that a pointer is for */
    private get page(): BrowserTabHandler | undefined {
        const tab = this.tabManager.isShown ? this.tabManager.getActiveTabHandler() : undefined
        return tab?.takesPointer ? tab : undefined
    }

    /** What has the controller instead of the page, or nothing */
    private get taker(): string {
        const steam = this.tabManager.windowRouter as any
        if (PageInput.focusedApp !== steamApp) return 'another app'
        if (steam?.MenuStore?.m_eOpenSideMenu) return 'side menu'
        if (steam?.VirtualKeyboardManager?.IsShowingVirtualKeyboard?.Value) return 'keyboard'
        if (menuIsOpen()) return 'menu'
        const active = navigation()?.GetActiveNavTree?.()
        if (active && active !== this.area && (active.BIsModal?.() || menuAreas.test(active.id ?? ''))) return `${active.id}`
        return ''
    }

    private get element(): HTMLElement | null {
        return this.tabManager.windowRouter?.BrowserWindow?.document?.querySelector('.tabbedBrowserContainer .focus-container') ?? null
    }

    /** Steam's focus area around the page */
    private get area(): any {
        for (let element: any = this.element; element; element = element.parentElement) if (element.__nav_tree) return element.__nav_tree
        return undefined
    }

    private skipped = 0
    /** Another app is in front of Steam */
    static get away() { return PageInput.focusedApp !== steamApp }

    private update = () => {
        // Nothing here changes behind another app, so hardly look
        if (PageInput.away && this.owner === 'another app' && ++this.skipped % 20) return
        const page = this.page
        const taker = page ? this.taker : ''
        const owner = !page ? 'Steam' : taker || 'page'
        if (owner !== this.owner) {
            this.owner = owner
            note(`controller: ${owner}`)
            if (owner !== 'page') {
                clearTimeout(this.repeat)
                page?.release()
            }
        }
        pointer.suspend(!!taker, taker === 'another app')
        if (owner === 'page') this.reclaim(page!)
        else if (!page) this.keepHomeFocus()
    }

    /**
     * Steam drops its selection when the mouse passes over its bars, and then selects the first thing it finds there.
     * The page has to get it back, or buttons like B and L1 would go to the battery icon.
     */
    private reclaim(page: BrowserTabHandler, now = false) {
        if (pointer.moving) this.lent = false
        if (this.lent) return
        const element = this.element
        const area = this.area
        if (!element || !area) return
        const focused = area.GetLastFocusedNode?.()?.Element as HTMLElement | undefined
        const active = navigation()?.GetActiveNavTree?.()
        if (focused && element.contains(focused) && (!active || active === area)) return
        // Someone typing in the address bar keeps it until the stick is used again
        const typing = element.ownerDocument.activeElement
        if (!now && !pointer.moving && typing instanceof (element.ownerDocument.defaultView as any).HTMLInputElement && !element.contains(typing)) return
        if (!now && performance.now() - this.lastReclaim < 100) return
        this.lastReclaim = performance.now()
        // If something else keeps taking it, going on would only wear out the whole interface
        if (!now && !pointer.moving) {
            this.reclaims = this.reclaims.filter(time => this.lastReclaim - time < 4000)
            if (this.reclaims.length >= 8) {
                if (this.reclaims.length === 8) { this.reclaims.push(this.lastReclaim); note('something keeps taking the selection, leaving it') }
                return
            }
            this.reclaims.push(this.lastReclaim)
        }
        if (active && active !== area) area.Activate?.(true)
        page.takeFocus()
        const after = area.GetLastFocusedNode?.()?.Element
        if (!after || !element.contains(after)) element.focus?.()
    }

    private get home(): HTMLElement | null {
        const tab = this.tabManager.isShown ? this.tabManager.getActiveTabHandler() : undefined
        return tab?.isHome ? this.tabManager.windowRouter?.BrowserWindow?.document?.querySelector('.tabbedBrowserContainer .nb-home') ?? null : null
    }

    private lastHome?: { element: HTMLElement, index: number }

    /** When the selected item disappears, Steam selects something in its top bar. Stay near where it was instead. */
    private keepHomeFocus() {
        const { home } = this
        if (!home || this.taker) return
        const focused = focusedElement(home)
        const items = [...home.querySelectorAll<HTMLElement>('button, input')]
        if (focused && home.contains(focused)) {
            if (focused !== this.lastHome?.element || !this.lastHome) this.lastHome = { element: focused, index: Math.max(0, items.indexOf(focused)) }
            else this.lastHome.index = Math.max(0, items.indexOf(focused))
        } else if (this.lastHome && !this.lastHome.element.isConnected && items.length) focusElement(items[Math.min(this.lastHome.index, items.length - 1)])
    }

    /** Steam asks this before doing anything with a button. True means it is taken care of. */
    private onButton = (button: number, down: boolean, repeated: boolean) => {
        try {
            const page = this.page
            if (!down && this.taken.delete(button)) {
                if (button === GamepadButton.OK || button === GamepadButton.TRIGGER_RIGHT) page?.release()
                return true
            }
            const tab = this.tabManager.isShown ? this.tabManager.getActiveTabHandler() : undefined
            if (down && button === GamepadButton.CANCEL && tab?.isHome && tab.homeBack && !this.taker) {
                this.taken.add(button)
                if (!repeated) tab.homeBack()
                return true
            }
            if (!page || this.taker) return false
            // The helper reads the stick, and onDpad gets the D-pad. Steam's selection gets neither.
            if (directions.includes(button)) return true
            if (!down) return false
            const click = button === GamepadButton.TRIGGER_RIGHT || (button === GamepadButton.OK && page.pointerVisible && !this.lent)
            if (click || button === GamepadButton.TRIGGER_LEFT) {
                this.taken.add(button)
                if (repeated) return true
                this.lent = false
                if (click) page.press()
                else page.rightClick()
                return true
            }
            this.reclaim(page, true)
        } catch (e) { note(`input: ${e}`) }
        return false
    }

    private onDpad = (button: number, down: boolean) => {
        clearTimeout(this.repeat)
        if (!down || !this.installed) return
        const act = () => {
            const page = this.page
            if (!page || this.taker) return false
            page.pressDirection(button)
            return true
        }
        const again = () => { if (act()) this.repeat = setTimeout(again, 110) }
        if (act()) this.repeat = setTimeout(again, 400)
    }
}
