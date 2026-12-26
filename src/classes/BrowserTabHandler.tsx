import { windowRouter } from "../init"
import { FooterLegendProps, GamepadButton, GamepadEvent, Tab as _Tab, afterPatch, showContextMenu, showModal, sleep } from 'decky-frontend-lib'
import { BrowserTab } from "../components/BrowserTab"
import { BrowserTabCloser } from "../components/BrowserTabCloser"
import { TabManager } from "./TabManager"
import { BrowserContextMenu } from "../components/BrowserContextMenu"
import { setFullscreen } from "../lib/fullscreen"
import { pageHasController } from "../lib/menuHold"
import { searchBarNavFocusable } from '../components/SearchBarInput'
import { FallbackSearchModal } from '../components/FallbackSearchModal'
import { searchBarState } from '../patches/searchBarPatch'
import { host } from './Host'
import { note } from '../lib/diagnostics'
import { activateArea } from '../lib/focus'
import { rollOver } from '../lib/keyboardRoll'
import { virtualKeyboardContainerClasses } from '../lib/staticClasses'
import { pointer } from './Pointer'
import { killBrowser } from '../lib/utils'
import { ReactElement } from 'react'
import { SP_Window } from '../init'

interface Tab extends Omit<_Tab, 'content'> {
    content: ReactElement;
}

export enum OnCancelType {
    NONE,
    CLOSE_TAB,
    KILL_BROWSER
}

export default class BrowserTabHandler {
    title: string
    id: string
    tab: Tab
    browser: BrowserInternal
    onTitleChange?: () => void;
    navNode?: NavNode | null
    targetId?: string
    hasTarget: boolean = false
    /** True while the tab shows the built-in home page */
    isHome = false
    onHomeChange?: () => void
    /** The folder shown in place of the home page, '' for Downloads */
    filesFolder?: string
    /** Another built-in page shown in place of the home page */
    tool?: 'apps' | 'storage' | 'store'
    /** Goes up when the files should start over at another folder */
    filesVisit = 0
    /** Opened right at this folder from elsewhere, so B leaves from there instead of going up */
    filesTop?: string
    loading = false
    closing = false
    onFilesChange?: () => void
    /** What B does on the home page, if not leaving the browser */
    homeBack?: () => void
    /** The tab whose link opened this one */
    /** The last window this page wanted to open and was not allowed to */
    popup?: { url: string, host: string, referrer?: string }
    openerId?: string
    page = { url: '', host: '', blocking: false, blocked: 0 }
    zoom = 1
    rememberTimer?: ReturnType<typeof setTimeout>
    constructor(id: string, browser: BrowserInternal, tabManager: TabManager, onCancelType = OnCancelType.NONE) {
        this.prepareKeyboard(browser, tabManager.windowRouter?.VirtualKeyboardManager)
        /**
         * Broswer class subscribes Browser.OnFinishRequest to this message which should call
         *  setTimeout(() => {
                switch (this.m_gamepadBridge.GetGameInputSupportLevel().Value) {
                    case o.i6.Unknown:
                    case o.i6.PageUnloading:
                        this.m_gamepadBridge.SetGameInputSupportLevel(o.i6.None, 'OnFinishedRequest');
                }
            }, 1)
            at the end.
            We have to set the support level to unknown after their setTimeout runs
         */
        browser.m_browserView.on('finished-request', async (url: string, title: string) => {
            const inputSupport = browser.GetGameInputSupportLevel().Value;
            if (inputSupport === BrowserInputSupport.Unknown) {
                await sleep(10)
                browser.m_gamepadBridge.SetGameInputSupportLevel(inputSupport)
            }
        });
        browser.m_browserView.on('set-title', this.onSetTitle);

        // Steam's address bar loads whatever is typed. Let it search too, and stay empty on the home page.
        const loadUrl = browser.LoadURL.bind(browser)
        const addressOf = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(browser), 'DisplayURL')?.get
        browser.LoadURL = (input: string) => loadUrl(/^(data|about):/.test(input) ? input : tabManager.addressFor(input))
        if (addressOf) Object.defineProperty(browser, 'DisplayURL', {
            configurable: true,
            get: () => {
                const address = addressOf.call(browser) ?? ''
                return this.isHome || /^(data|about):|^http:\/\/127\.0\.0\.1:\d+\/tool\//.test(address) ? '' : address
            },
        })
        // @ts-ignore
        browser.SetGoBackOverride?.(() => { this.goBack(); return true })
        // What pages open in a new window, if the page's own script did not catch it
        browser.m_browserView.on('full-screen', (on: boolean) => this.onFullscreen(on))
        browser.m_browserView.on('new-tab', (url: string) => tabManager.openFromPage(url, id))
        browser.m_browserView.on('start-request', (url: string) => {
            if (this.isHome && !/^(data|about):/.test(url)) this.leaveHome()
        })

        this.title = 'data:text/html,<body><%2Fbody>'
        this.id = id
        this.manager = tabManager
        this.browser = browser
        this.navNode = null
        const outerTabActionProps: FooterLegendProps = {
            //X button
            onSecondaryButton: () => tabManager.closeTab(id),

            //Y button
            onOptionsButton: () => tabManager.createTab(),

            // start button
            onMenuButton: () => {
                const shownContextMenu: { instance: any } = { instance: null }
                shownContextMenu.instance = showContextMenu(<BrowserContextMenu menu={shownContextMenu} tabManager={tabManager} />)
            },
            onButtonUp: (evt: GamepadEvent) => {
                if ([GamepadButton.OK, GamepadButton.TRIGGER_RIGHT].includes(evt.detail.button)) this.release()
            },
            onButtonDown: (evt: GamepadEvent) => {
                pageHasController()
                switch (evt.detail.button) {
                    case GamepadButton.OK:
                        if (!this.isHome && this.pointerVisible) this.press()
                        break

                    case GamepadButton.REAR_LEFT_LOWER:
                        //right shift (left shift + tab will open main menu)                                                                       )
                        SteamClient.Input.ControllerKeyboardSetKeyState(105, true)
                        //tab
                        SteamClient.Input.ControllerKeyboardSetKeyState(43, true)
                        SteamClient.Input.ControllerKeyboardSetKeyState(43, false)
                        SteamClient.Input.ControllerKeyboardSetKeyState(105, false)
                        break

                    case GamepadButton.REAR_RIGHT_LOWER:
                        //tab
                        SteamClient.Input.ControllerKeyboardSetKeyState(43, true)
                        SteamClient.Input.ControllerKeyboardSetKeyState(43, false)
                        break

                    // The triggers are the mouse buttons
                    case GamepadButton.TRIGGER_RIGHT:
                        if (this.takesPointer) this.press()
                        break

                    case GamepadButton.TRIGGER_LEFT:
                        if (this.takesPointer && !evt.detail.is_repeat) this.rightClick()
                        break

                    case GamepadButton.REAR_LEFT_UPPER:
                        //page back
                        this.goBack()
                        break

                    case GamepadButton.REAR_RIGHT_UPPER:
                        //page forward
                        if (!this.isHome) browser.m_browserView.GoForward()
                        break

                    case GamepadButton.SELECT:
                        //focus searchbar or show search modal
                        if (!searchBarState.useFallbackSearch && searchBarNavFocusable && searchBarNavFocusable.BTakeFocus) {
                            tabManager.pageInput.lend()
                            searchBarNavFocusable.BTakeFocus();
                        }
                        else showModal(<FallbackSearchModal tabManager={tabManager} />)
                        break
                }

            },
            // One row at most. The other buttons still work.
            onOKActionDescription: '',
            onSecondaryActionDescription: 'Close Tab',
            onOptionsActionDescription: 'New Tab',
            onMenuActionDescription: 'Options',
            onCancelActionDescription: 'Back'
        }

        if (onCancelType === OnCancelType.KILL_BROWSER) {
            outerTabActionProps.onCancelButton = () => killBrowser();
            outerTabActionProps.onCancelActionDescription = 'Kill Browser';
        }
        if (onCancelType === OnCancelType.CLOSE_TAB) {
            outerTabActionProps.onCancelButton = () => tabManager.closeTab(id, true);
            outerTabActionProps.onCancelActionDescription = 'Close Tab';
        }

        this.tab = {
            id: id,
            title: '',
            content: <BrowserTab
                tabHandler={this}
                browser={this.browser}
                tabId={id}
                tabManager={tabManager}
                getNavNode={this.getNavNode}
                clearNavNode={this.clearNavNode}
                focusableActionProps={{ ...outerTabActionProps }}
            />,
            renderTabAddon: () => <div style={{ display: 'flex', gap: '8px', flexDirection: 'row' }}>
                <BrowserTabCloser close={() => tabManager.closeTab(id)} />
            </div>,
            footer: outerTabActionProps
        }
    }

    closeBrowser() {
        if (this.fullscreen) setFullscreen(windowRouter?.BrowserWindow, undefined, false)
        host.send({ t: 'detach', id: this.id })
        this.browser.m_browserView.SetFocus(false)
        setTimeout(() => this.browser.Destroy(), 200)
    }

    //make sure this is an arrow function so 'this' keeps its reference as this class instance
    get homeTitle() { return this.tool ? { apps: 'Apps', storage: 'Storage', store: 'App Store' }[this.tool] : this.filesFolder !== undefined ? 'Files' : 'Home' }

    onSetTitle = (title: string) => {
        if (this.isHome) title = this.homeTitle
        if (title !== this.title) {
            this.title = title
            if (title.length > 30) title = title.slice(0, 30)
            this.tab.title = title
            if (this.onTitleChange) this.onTitleChange()
        }
    }
    registerOnTitleChange(handler: () => void) {
        this.onTitleChange = handler
    }

    /** Settles once the helper is attached to this tab, or could not be */
    ready: Promise<unknown> = Promise.resolve()

    async loadUrl(url: string) {
        if (this.isHome) {
            this.leaveHome()
            await this.ready
        }
        this.browser.LoadURL(url)
    }

    private leaveHome() {
        this.isHome = false
        this.onHomeChange?.()
        this.showPageLayer(true)
    }

    private manager: TabManager
    fullscreen = false

    /** Steam and the page both report this. Whichever comes first counts. */
    onFullscreen(on: boolean) {
        if (!!on === this.fullscreen) return
        this.fullscreen = !!on
        // Leaving always counts, also when another tab has taken over in the meantime
        if (!on || this.manager.activeTab === this.id) setFullscreen(windowRouter?.BrowserWindow, this.browser.m_browserView, !!on)
    }

    goBack() {
        if (this.fullscreen) {
            host.send({ t: 'leave-fullscreen', id: this.id })
            return
        }
        if (this.isHome) return
        if (!this.hasTarget || !host.send({ t: 'back', id: this.id })) this.browser.m_browserView.GoBack()
    }

    /** What Steam does to its store page behind an open menu: blur it, and keep it underneath */
    setBehindMenu(behind: boolean) {
        // The menu gets the button's release instead of the page
        if (behind) this.release()
        const view = this.browser.m_browserView as any
        try {
            view.AddGlass?.(behind, 'darkblur')
            view.SetWindowStackingOrder?.(behind ? 0 : 1)
        } catch (e) { note(`menu: ${e}`) }
    }

    /** Pages are a native layer above Steam's interface. On the home page it must not cover anything or take input. */
    showPageLayer(visible: boolean) {
        try {
            if (!visible) this.browser.m_browserView.SetFocus(false)
            // @ts-ignore
            this.browser.m_browserView.SetVisible?.(visible)
        } catch (e) { note(`page layer: ${e}`) }
    }

    showHome() {
        this.isHome = true
        this.filesFolder = undefined
        this.tool = undefined
        this.onFilesChange?.()
        this.showPageLayer(false)
        this.browser.LoadURL('about:blank')
        this.onSetTitle('Home')
        this.onHomeChange?.()
    }

    private pressed = false
    private pressedAt = 0

    /** A held down keeps the button held, to select text or drag */
    press() {
        // Steam can report one press in two ways
        if (this.pressed || performance.now() - this.pressedAt < 40) return
        this.pressed = true
        this.pressedAt = performance.now()
        host.send({ t: 'press', id: this.id, down: true })
    }

    release() {
        if (!this.pressed) return
        this.pressed = false
        // Pages can miss a click that is over at once
        setTimeout(() => host.send({ t: 'press', id: this.id, down: false }), Math.max(0, 40 - (performance.now() - this.pressedAt)))
    }

    /** The D-pad pages up and down, and presses left and right */
    pressDirection(button: number) {
        if (this.hasNativeControls) return
        const key = { [GamepadButton.DIR_UP]: 75, [GamepadButton.DIR_DOWN]: 78, [GamepadButton.DIR_LEFT]: 80, [GamepadButton.DIR_RIGHT]: 79 }[button]
        if (!key) return
        // The D-pad goes back to moving between things on the page
        if (this.pointerVisible) host.send({ t: 'release', id: this.id })
        SteamClient.Input.ControllerKeyboardSetKeyState(key, true)
        SteamClient.Input.ControllerKeyboardSetKeyState(key, false)
    }

    rightClick() {
        host.send({ t: 'press', id: this.id, button: 'right', down: true })
        setTimeout(() => host.send({ t: 'press', id: this.id, button: 'right', down: false }), 50)
    }

    /** Steam's own pages move a selection with the stick */
    get hasNativeControls() {
        return this.browser.GetGameInputSupportLevel().Value === BrowserInputSupport.Full
    }

    get takesPointer() {
        return !this.isHome && !this.hasNativeControls
    }

    get pointerVisible() {
        return pointer.visibleIn === this.id
    }

    private wantsKeyboard = false
    /** Its keyboard is there already, but the page is not. What is typed meanwhile waits in "early". */
    opening = false
    private early: string[] = []
    onOpened?: () => void

    /** For pages that are there to type in. Shows the keyboard at once and the page when it is ready. */
    async openForTyping(url: string) {
        this.opening = true
        let until = performance.now() + 8000
        // Without the helper nothing tells when the page is there
        void this.ready?.then(() => { if (!this.hasTarget) until = performance.now() + 1200 })
        const view = this.manager.windowRouter?.BrowserWindow as Window | undefined
        const keyboard = virtualKeyboardContainerClasses && `.${virtualKeyboardContainerClasses.VirtualKeyboardContainer} > *`
        const mine = () => this.manager.isShown && this.manager.activeTab === this.id
        // Once the empty tab is on screen, or that would take the controller away from the keyboard again
        await sleep(40)
        if (mine()) this.focusPageText()
        while (performance.now() < until && (this.page.url !== url || !this.hasTarget || this.loading)) {
            await sleep(40)
            const { BIsActive } = this.browser.m_refKeyboard as any
            if (keyboard && mine() && BIsActive?.()) activateArea(view?.document.querySelector(keyboard))
        }
        await sleep(60)
        this.opening = false
        this.onOpened?.()
        this.early.splice(0).forEach(key => this.type(key))
        // Closed in the meantime means it should stay closed
        await sleep(60)
        if (keyboard && mine() && (this.browser.m_refKeyboard as any).BIsActive?.()) activateArea(view?.document.querySelector(keyboard))
    }

    /**
     * For each letter, Steam's keyboard takes the focus away from a page, gives it back, and is then told to open again.
     * Typing quickly, or a page that loses its focus for a moment, could make that go on without end. So letters go
     * straight to the page here, and the keyboard opens and closes only when that changes something.
     */
    private prepareKeyboard(browser: BrowserInternal, manager: any) {
        let keyboard = browser.m_refKeyboard as any
        if (typeof manager?.CreateVirtualKeyboardRef === 'function') {
            try { keyboard = manager.CreateVirtualKeyboardRef({ onTextEntered: (key: string) => this.type(key) }) } catch { }
        }
        if (!keyboard) return
        const { ShowVirtualKeyboard: show, HideVirtualKeyboard: hide } = keyboard
        const born = performance.now()
        let closing: ReturnType<typeof setTimeout> | undefined
        let shown: number[] = []
        let first = true
        keyboard.ShowVirtualKeyboard = () => {
            clearTimeout(closing)
            closing = undefined
            const wanted = this.wantsKeyboard
            this.wantsKeyboard = false
            if (keyboard.BIsActive?.()) return
            const now = performance.now()
            // Some pages select a text box while they open. Nobody asked for the keyboard then.
            if (!wanted && first && now - born < 3000) { first = false; return }
            shown = shown.filter(time => now - time < 4000)
            if (!wanted && shown.length >= 3) {
                if (shown.length === 3) note('the keyboard kept opening, stopped that')
                shown.push(now)
                return
            }
            shown.push(now)
            show()
        }
        keyboard.HideVirtualKeyboard = () => {
            // A page that is still loading has no text field yet
            if (this.opening) return
            closing ??= setTimeout(() => {
                closing = undefined
                // Another text field may have it by now
                if (keyboard.BIsActive?.() !== false) hide()
            }, 200)
        }
        browser.m_refKeyboard = keyboard
        rollOver(browser.m_browserView, () => this.manager?.windowRouter?.BrowserWindow, () => !!keyboard.BIsActive?.())
        // Shows up in problem reports
        let changes = 0
        let since = performance.now()
        browser.m_browserView.on('focus-changed', () => {
            changes += 1
            if (performance.now() - since < 5000) return
            if (changes > 40) note(`the page's focus changed ${changes} times`)
            changes = 0
            since = performance.now()
        })
    }

    private type(key: string) {
        if (this.opening) { this.early.push(key); return }
        if (this.hasTarget && !this.hasNativeControls && host.send({ t: 'type', id: this.id, key })) return
        this.typeSteamsWay(key)
    }

    typeSteamsWay(key: string) { (this.browser as any).OnVirtualKeyboardPress?.(key) }

    /**
     * Steam opens the keyboard by itself when a text box gains focus, but not for one the page had already focused.
     * Opening it for this tab also points typing at the page instead of the address bar, with nothing to redraw.
     */
    focusPageText() {
        this.wantsKeyboard = true
        const keyboard = this.browser.m_refKeyboard as any
        // @ts-ignore
        if (!this.navNode?.BFocusWithin?.()) this.takeFocus()
        keyboard?.SetAsCurrentVirtualKeyboardTarget?.()
        keyboard?.ShowVirtualKeyboard?.()
    }

    getNavNode = (browserTabElement: any) => {
        if (!this.navNode) {
            afterPatch(browserTabElement.type, 'render', (_: any, ret: any) => {
                this.navNode = ret.props.value
                return ret
            }, { singleShot: true })
        }
    }

    clearNavNode = () => {
        this.navNode = null
    }

    takeFocus() {
        this.navNode?.BTakeFocus(3)
    }

}