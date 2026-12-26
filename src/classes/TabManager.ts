import { routePath } from '../init'
import { Navigation } from 'decky-frontend-lib'
import { backendService } from './BackendService'
import { Logger } from "../lib/log"
import { homeToken, windowRouter } from "../init"
import { historyOf } from '../lib/returnPath'
import BrowserTabHandler, { OnCancelType } from "./BrowserTabHandler"
import isURL from "validator/lib/isURL"
import { v4 as uuidv4 } from "uuid"
import { SearchEngine, settingsManager } from "./SettingsManager"
import { host, HostMessage } from './Host'
import { pointer } from './Pointer'
import { status } from '../pluginState'
import { toaster } from '../lib/toaster'
import { note } from '../lib/diagnostics'
import { killBrowser } from '../lib/utils'
import { hideTabLabel, showTabLabel } from '../lib/tabLabel'
import { cursorStyles } from '../lib/cursor'
import { PageInput } from './PageInput'
import { showLoading } from '../lib/loadingBar'
import { shortcuts } from './Shortcuts'
import { openInApp } from '../components/OpenWithModal'
import { showPageMenu } from '../components/PageMenu'

const tmLogger = new Logger('Tab Manager');
export class TabManager {
    tabHandlers: BrowserTabHandler[]
    fallbackUrl: string
    browserViewName: string
    windowRouter: any
    headerStore: any
    activeTab: string
    onNewTab?: () => void
    onCloseTab?: () => void
    defaultSearchEngine: SearchEngine
    loadTabPromise: Promise<void> | undefined
    closedUrls: string[] = []
    private attaching = new Map<string, (ok: boolean) => void>()
    constructor(windowRouter: any) {
        this.fallbackUrl = homeToken
        this.browserViewName = 'NativeTabbedBrowser'
        this.tabHandlers = []
        this.windowRouter = windowRouter
        this.headerStore = windowRouter?.HeaderStore
        this.activeTab = ""
        this.defaultSearchEngine = SearchEngine.GOOGLE
    }

    createTab = async (Url?: string, onCancelType = OnCancelType.NONE, openerId?: string, filesFolder?: string, referrer?: string, tool?: BrowserTabHandler['tool']) => {
        // Without a page to fade, everything below has to happen at once
        if (!this.closing && this.fadesOut) await this.leavePage()
        const id = uuidv4()
        const url = filesFolder !== undefined || tool ? homeToken : (Url && Url !== homeToken) ? Url : (settingsManager.settings.homeUrl || this.fallbackUrl)
        const browser = this.windowRouter?.CreateBrowserView(this.browserViewName)
        browser.LoadURL(`data:text/plain,${id}`)
        const tabHandler = new BrowserTabHandler(id, browser, this, onCancelType)
        tabHandler.openerId = openerId
        tabHandler.filesFolder = filesFolder
        tabHandler.tool = tool
        this.tabHandlers.push(tabHandler)
        this.setActiveTabById(id)
        const home = url === homeToken
        tabHandler.isHome = home
        // The page must be connected before it loads, so nothing gets past the ad blocker
        tabHandler.ready = (async () => {
            await waitForUniqueUriLoad(browser, id).catch(({ msg }) => tmLogger.warn(msg))
            await host.waitUntilRunning(2000)
            tabHandler.hasTarget = await this.attach(id)
            note(`tab connected: ${tabHandler.hasTarget}, helper: ${host.status}`)
        })().catch(e => note(`tab setup: ${e}`))
        this.showLabel()
        if (home) {
            tabHandler.onSetTitle('')
            tabHandler.showPageLayer(false)
        } else {
            await tabHandler.ready
            // Sites often send visitors who come from nowhere to their home page
            if (!(referrer && tabHandler.hasTarget && host.send({ t: 'visit', id, url, referrer }))) browser.LoadURL(url)
        }
        if (this.onNewTab) this.onNewTab()
    }

    /** Connect a tab to the helper. Browsing still works without it. */
    attach(id: string) {
        const tab = this.tabHandlers.find(tab => tab.id === id)
        if (!host.send({ t: 'attach', id, targetId: tab?.targetId, url: tab?.page.url })) return Promise.resolve(false)
        return new Promise<boolean>(resolve => {
            const timer = setTimeout(() => { this.attaching.delete(id); resolve(false) }, 2500)
            this.attaching.set(id, ok => { clearTimeout(timer); this.attaching.delete(id); resolve(ok) })
        })
    }

    pageInput = new PageInput(this)

    /** True while the browser is the page Steam shows. Set by the page itself. */
    isShown = false

    /** Which tab this is, shown in Steam's top bar for a moment in place of a permanent tab row */
    showLabel() {
        const count = this.tabHandlers.length
        const tab = this.getActiveTabHandler()
        if (!tab || this.closing || count < 2 || !status.noTabBar || !this.isShown) return
        const title = tab.isHome ? tab.homeTitle : /^(data|about):/.test(tab.title) ? tab.page.host || 'New tab' : tab.title
        showTabLabel(this.windowRouter?.BrowserWindow, title, `${this.getActiveTabIndex() + 1} of ${count}`)
    }

    /** Where the pointer's script stands, for the settings panel */
    script = 'no page yet'

    sendSettings() {
        const { adblock, allowAds, pointerSpeed, systemPointer, darkSites, forceDark } = settingsManager.settings
        host.send({ t: 'settings', settings: { adblock: adblock !== false, allowAds: allowAds ?? [], pointerSpeed: pointerSpeed ?? 1, systemPointer: systemPointer !== false, cursor: cursorStyles, darkSites: darkSites !== false, forceDark: !!forceDark } })
    }

    toggleAds() {
        const { page, id } = this.getActiveTabHandler()
        if (!page.host) return
        const allowed = settingsManager.settings.allowAds ?? []
        settingsManager.setSetting('allowAds', allowed.includes(page.host) ? allowed.filter(site => site !== page.host) : [...allowed, page.host])
        this.sendSettings()
        setTimeout(() => host.send({ t: 'reload', id }), 150)
    }

    setZoom(level: number) {
        const tab = this.getActiveTabHandler()
        tab.zoom = Math.max(0.5, Math.min(3, Math.round(level * 100) / 100))
        host.send({ t: 'zoom', id: tab.id, level: tab.zoom })
    }

    /** Point the helper at the tab on screen, or at none while Steam shows something else. */
    syncActive = () => {
        const tab = this.isShown ? this.getActiveTabHandler() : undefined
        // Steam's own pages are made for controllers. A pointer there would move together with their selection.
        const target = tab && !tab.isHome && !tab.hasNativeControls ? tab.id : null
        this.tabHandlers.forEach(handler => handler.release())
        host.send({ t: 'active', id: target })
        this.showProgress()
        pointer.setEnabled(!!target)
    }

    onHostMessage = (message: HostMessage) => {
        const tab = this.tabHandlers.find(({ id }) => id === message.id)
        switch (message.t) {
            case 'status':
                if (message.status === 'running') {
                    // The helper is new or has restarted
                    this.sendSettings()
                    this.tabHandlers.forEach(({ id, targetId, hasTarget }) => { if (targetId && !hasTarget) void this.attach(id) })
                    this.syncActive()
                } else this.tabHandlers.forEach(tab => { tab.hasTarget = false })
                break
            case 'input':
                pointer.source = message.status
                note(`stick input: ${message.status}`)
                break
            case 'pointer-mode':
                pointer.mode = message.mode
                note(`pointer: ${message.mode}`)
                break
            case 'menu':
                if (tab && tab.id === this.activeTab && this.isShown) showPageMenu(this, tab, message.menu)
                break
            case 'script':
                this.script = `${message.status} on ${message.host || 'blank page'}`
                note(`page script: ${this.script}`)
                break
            case 'loading':
                if (!tab) break
                tab.loading = message.loading
                if (tab.id === this.activeTab) this.showProgress()
                break
            case 'fullscreen':
                tab?.onFullscreen(message.on)
                break
            case 'plain-type':
                if (message.key) tab?.typeSteamsWay(message.key)
                break
            case 'plain-back':
                tab?.browser.m_browserView.GoBack()
                break
            case 'icon':
                if (tab && message.icon) this.rememberIcon(tab.page.host, message.icon)
                break
            case 'attached':
                if (tab && message.targetId) tab.targetId = message.targetId
                if (tab) tab.hasTarget = !message.error
                this.attaching.get(message.id!)?.(!message.error)
                break
            case 'detached':
                if (!tab) break
                tab.hasTarget = false
                note(`tab lost: ${tab.page.host}`)
                setTimeout(() => { if (this.tabHandlers.includes(tab) && !tab.hasTarget) void this.attach(tab.id).then(() => this.syncActive()) }, 300)
                break
            case 'page':
                if (!tab) break
                if (tab.page.url !== message.url && tab.zoom !== 1) setTimeout(() => host.send({ t: 'zoom', id: tab.id, level: tab.zoom }), 300)
                if (tab.page.url !== message.url) tab.popup = undefined
                tab.page = { url: message.url, host: message.host, blocking: message.blocking, blocked: message.blocked }
                this.remember(tab)
                break
            case 'memory':
                toaster.show('Memory ran out', `${message.host} was closed so the system keeps working`)
                break
            case 'popup':
                if (tab) tab.popup = { url: message.url, host: message.host, referrer: message.referrer }
                break
            case 'blocked':
                if (tab) tab.page.blocked = message.blocked
                break
            case 'pointer':
                if (message.visible) pointer.visibleIn = message.id
                else if (pointer.visibleIn === message.id) pointer.visibleIn = undefined
                break
            case 'edit':
                if (tab && tab.id === this.activeTab && this.isShown) tab.focusPageText()
                break
            case 'home':
                if (!tab || tab.isHome) break
                // A tab opened by a link goes back to the page it came from
                if (this.tabHandlers.some(({ id }) => id === tab.openerId)) this.closeTab(tab.id)
                else tab.showHome()
                break
            case 'app':
                if (tab && tab.id === this.activeTab && this.isShown) void openInApp(message.url, { from: message.host, direct: message.direct })
                break
            case 'open':
                if (tab) this.openFromPage(message.url, tab.id, message.referrer)
                break
            case 'download':
                if (message.state === 'done') toaster.show('Download finished', message.name, this.openDownloads)
                else if (message.state === 'failed') toaster.show('Download failed', message.name, this.openDownloads)
                else if (message.state === 'active' && !message.received) toaster.show('Downloading', message.name, this.openDownloads)
                break
        }
    }

    private lastOpened = { url: '', time: 0 }

    /** Steam can report the same link in more than one way */
    openFromPage(url: string, openerId?: string, referrer?: string) {
        const now = performance.now()
        if (!status.running || !/^https?:/.test(url) || (url === this.lastOpened.url && now - this.lastOpened.time < 1200)) return
        this.lastOpened = { url, time: now }
        void this.createTab(url, OnCancelType.NONE, openerId, undefined, referrer)
    }

    /** While this browser is on screen, nothing on it may open Steam's own browser page instead */
    keepLinks() {
        const undo: (() => void)[] = []
        const keep = (url: string) => {
            note("link kept from Steam's browser")
            this.openFromPage(url, this.activeTab)
        }
        const isLink = (url: unknown): url is string => this.isShown && typeof url === 'string' && /^https?:/.test(url)
        const navigator = this.windowRouter?.Navigator
        for (const name of ['ExternalWeb', 'SteamWeb', 'SteamWebTab']) {
            const original = navigator?.[name]
            if (typeof original !== 'function') continue
            const replacement = (url: any, ...rest: any[]) => isLink(url) ? keep(url) : original.call(navigator, url, ...rest)
            try { navigator[name] = replacement } catch { }
            if (navigator[name] === replacement) undo.push(() => { navigator[name] = original })
            else note(`Steam does not allow keeping links from ${name}`)
        }
        // Whatever still gets through: leave Steam's page at once
        const history: any = historyOf(this.windowRouter)
        const stop = history?.listen(() => {
            const { pathname, state } = history.location
            const url = state?.url ?? state?.state?.url
            if (!/\/(externalweb|steamweb)$/.test(pathname) || !isLink(url)) return
            setTimeout(() => { history.goBack(); setTimeout(keep, 200, url) })
        })
        if (typeof stop === 'function') undo.push(stop)
        return () => undo.forEach(restore => { try { restore() } catch { } })
    }

    private get fadesOut() {
        const tab = this.isShown ? this.getActiveTabHandler() : undefined
        return !!tab && !tab.isHome && tab.hasTarget
    }

    /** Lets the page on screen fade out before another tab takes its place */
    async leavePage() {
        const tab = this.getActiveTabHandler()
        if (tab?.fullscreen) host.send({ t: 'leave-fullscreen', id: tab.id })
        if (!this.fadesOut || !host.send({ t: 'leave', id: tab.id })) return
        await new Promise<void>(resolve => {
            const finish = () => { stop(); clearTimeout(timer); resolve() }
            const stop = host.listen(({ t, id }) => { if (t === 'left' && id === tab.id) finish() })
            // A busy page must not hold up the switch
            const timer = setTimeout(finish, 170)
        })
    }

    showProgress() {
        const tab = this.isShown ? this.getActiveTabHandler() : undefined
        showLoading(this.windowRouter?.BrowserWindow, !!tab?.loading && !tab.isHome)
    }

    /** From a notification, which can also come while Steam shows something else */
    openDownloads = () => {
        if (this.isShown) return this.showFiles('')
        Navigation.Navigate(routePath)
        setTimeout(() => this.showFiles(''), 700)
    }

    /** The files in Downloads or elsewhere, in a tab of their own. There is only one of those. */
    showFiles(folder?: string) {
        const tab = this.tabHandlers.find(tab => tab.isHome && tab.filesFolder !== undefined)
        const top = folder?.startsWith('/') ? folder : undefined
        if (!tab) {
            void this.createTab(homeToken, undefined, this.activeTab, folder ?? '')
            // Without a page to fade, the tab is there already
            const made = this.tabHandlers.find(tab => tab.isHome && tab.filesFolder !== undefined)
            if (made) made.filesTop = top
            return
        }
        if (folder !== undefined) {
            tab.filesFolder = folder
            tab.filesTop = top
            tab.filesVisit++
        }
        if (tab.id === this.activeTab) return tab.onFilesChange?.()
        tab.openerId = this.activeTab
        this.setActiveTabById(tab.id)
        this.showLabel()
    }

    /** The apps on this device or what fills it, in a tab of its own */
    showTool(tool: NonNullable<BrowserTabHandler['tool']>) {
        const tab = this.tabHandlers.find(tab => tab.isHome && tab.tool === tool)
        if (!tab) {
            void this.createTab(homeToken, undefined, this.activeTab, undefined, undefined, tool)
            return
        }
        if (tab.id === this.activeTab) return
        tab.openerId = this.activeTab
        this.setActiveTabById(tab.id)
        this.showLabel()
    }

    /** The text editor or a terminal */
    async openTool(kind: 'edit' | 'terminal', path = '') {
        try {
            const response = await backendService.serverApi!.callPluginMethod<any, { result?: string, error?: string }>('tool', { kind, path })
            const { result, error } = response.success ? response.result : { result: undefined, error: 'The plugin did not answer' }
            if (!result) throw new Error(error)
            const open = this.tabHandlers.find(tab => tab.page.url === result)
            if (open) this.setActiveTabById(open.id)
            else await this.createTab(result, undefined, this.activeTab)
            if (kind === 'terminal') void this.showKeyboardFor(result)
        } catch (e: any) { toaster.show(kind === 'edit' ? 'Could not edit it' : 'Could not open a terminal', e.message) }
    }

    /** A terminal is for typing, so its keyboard opens by itself once it is there */
    private async showKeyboardFor(url: string) {
        for (let i = 0; i < 60; i++) {
            await new Promise(resolve => setTimeout(resolve, 100))
            const tab = this.getActiveTabHandler()
            if (tab?.page.url !== url || !tab.hasTarget || tab.loading || !this.isShown) continue
            await new Promise(resolve => setTimeout(resolve, 350))
            if (this.isShown && this.getActiveTabHandler() === tab) tab.focusPageText()
            return
        }
    }

    private rememberIcon(site: string, icon: string) {
        const at = (url: string) => { try { return new URL(url).hostname === site } catch { return false } }
        const { recent = [] } = settingsManager.settings
        this.icons.set(site, icon)
        if (recent.some(item => at(item.url) && item.icon !== icon)) settingsManager.setSetting('recent', recent.map(item => at(item.url) ? { ...item, icon } : item))
        if (shortcuts.list.some(item => at(item.url) && item.icon !== icon)) shortcuts.save(shortcuts.list.map(item => at(item.url) ? { ...item, icon } : item))
    }

    private icons = new Map<string, string>()

    private remember(tab: BrowserTabHandler) {
        const { url, host: site } = tab.page
        if (!/^https?:/.test(url) || !site || site === '127.0.0.1' || !settingsManager.settingsLoaded) return
        clearTimeout(tab.rememberTimer)
        // Wait for the title, and skip pages that only redirect
        tab.rememberTimer = setTimeout(() => {
            if (tab.page.url !== url) return
            const recent = (settingsManager.settings.recent ?? []).filter(item => {
                try { return new URL(item.url).hostname !== site } catch { return false }
            })
            const title = tab.title && !tab.title.startsWith('data:') && tab.title !== 'Home' ? tab.title : site
            settingsManager.setSetting('recent', [{ url, title, ...(this.icons.has(site) && { icon: this.icons.get(site) }) }, ...recent].slice(0, 12))
        }, 4000)
    }

    reopenTab() {
        const url = this.closedUrls.pop()
        if (url) void this.createTab(url)
    }

    private closing = false

    async closeTab(id: string, killIfLastTab = false) {
        if (killIfLastTab && this.tabHandlers.length === 1) {
            killBrowser()
            return
        }
        const leaving = this.tabHandlers.find(tab => tab.id === id)
        if (!leaving || leaving.closing) return
        leaving.closing = true
        if (id === this.activeTab && this.fadesOut) await this.leavePage()
        this.closing = true
        try { this.removeTab(id) } finally { this.closing = false }
        if (this.tabHandlers.length < 2) hideTabLabel()
        else this.showLabel()
    }

    private removeTab(id: string) {
        const index = this.tabHandlers.findIndex(tabHandler => tabHandler.id === id)
        if (index < 0) return
        const { url } = this.tabHandlers[index].page
        if (/^https?:/.test(url)) this.closedUrls = [...this.closedUrls, url].slice(-10)
        this.tabHandlers[index].closeBrowser()
        if (this.tabHandlers.length === 1) this.createTab()
        if (id === this.activeTab) {
            const opener = this.getTabIndexById(this.tabHandlers[index].openerId ?? '')
            this.setActiveTabByIndex(opener >= 0 ? opener : index === 0 ? index + 1 : index - 1)
        }
        this.tabHandlers.splice(index, 1)
        if (this.onCloseTab) this.onCloseTab()
    }

    createDefaultTabs() {
        if (!settingsManager.settingsLoaded) {
            tmLogger.warn('Settings have not loaded when trying to create default tabs. Using fallback url to create tab instead.')
            this.createTab()
        } else {
            for (let i = 0; i < settingsManager.settings.defaultTabs.length; i++) {
                const tab = settingsManager.settings.defaultTabs[i]
                const tabPromise = this.createTab(tab)
                if (i === settingsManager.settings.defaultTabs.length - 1) {
                    this.loadTabPromise = tabPromise
                }
            }
        }
    }

    setActiveBrowserHeaderByIndex(index: number) {
        this.headerStore?.SetCurrentBrowserAndBackstack(this.tabHandlers[index].browser, true, true)
        setTimeout(this.syncActive)
    }

    setActiveBrowserHeader() {
        const index = this.getActiveTabIndex()
        this.setActiveBrowserHeaderByIndex(index)
    }

    setActiveTabByIndex(index: number) {
        const id = this.tabHandlers[index].id
        this.activeTab = id
        this.setActiveBrowserHeaderByIndex(index)
    }

    setActiveTabById(id: string) {
        this.activeTab = id
        this.setActiveBrowserHeader()
    }

    getTabIndexById(id: string) {
        return this.tabHandlers.findIndex(tabHandler => tabHandler.id === id)
    }

    getActiveTabIndex() {
        return this.tabHandlers.findIndex(tabHandler => tabHandler.id === this.activeTab)
    }

    getActiveTabHandler() {
        return this.tabHandlers[this.getActiveTabIndex()]
    }

    getTabIdByTargetId(targetId: string) {
        return this.tabHandlers.find(tabHandler => tabHandler.targetId === targetId)?.id
    }

    getActiveTabBrowserView() {
        return this.getActiveTabHandler().browser.m_browserView
    }

    getActiveTabUrlRequested() {
        const tab = this.getActiveTabHandler()
        return tab.isHome ? '' : tab.page.url || tab.browser.m_URLRequested
    }

    registerOnCloseTab(handler: () => void) {
        this.onCloseTab = handler
    }
    registerOnNewTab(handler: () => void) {
        this.onNewTab = handler
    }

    browserRequest(input: string) {
        const browserHandler = this.getActiveTabHandler()
        if (browserHandler.isHome || input !== browserHandler.browser.m_URLRequested) browserHandler.loadUrl(this.addressFor(input))
    }

    /** A web address as typed, or a search for anything else */
    addressFor(input: string) {
        // A leading question mark always searches
        if (input.startsWith('? ')) return getQueriedUrl(input.slice(2).trim(), settingsManager.settings.searchEngine || this.defaultSearchEngine)
        const text = input.trim()
        if (isURL(text, { protocols: ['https', 'http', 'ftp', 'file', 'smb'] }) ||
            isOtherProtocol(text, ['https', 'http', 'ftp', 'file', 'smb', 'chrome', 'steam']) ||
            isURL(localhostToIp(text))) return convertLocalhostIpIfNeeded(text)
        return getQueriedUrl(text, settingsManager.settings.searchEngine || this.defaultSearchEngine)
    }

    focusActiveBrowser() {
        this.getActiveTabHandler().takeFocus()
    }

    activeTabLoad(Url?: string) {
        if (!Url || Url === homeToken) this.activeTabLoadHome()
        else this.getActiveTabHandler().loadUrl(Url)
    }
    activeTabLoadHome() {
        const { homeUrl } = settingsManager.settings
        if (homeUrl) this.getActiveTabHandler().loadUrl(homeUrl)
        else this.getActiveTabHandler().showHome()
        this.syncActive()
    }

    saveActiveTabAsHomePage() {
        settingsManager.setSetting('homeUrl', this.getActiveTabUrlRequested())
    }

    closeAllTabs() {
        for (let i = 0; i < this.tabHandlers.length; i++) {
            this.tabHandlers[i].closeBrowser()
        }
        this.tabHandlers = []
    }

    openCefInspectorTab(targetId?: string) {
        const url = targetId ? 'localhost:8080/devtools/inspector.html?ws=localhost:8080/devtools/page/' + targetId : 'localhost:8080'
        this.createTab(url)
    }

    inspectActiveTab() {
        const targetId = this.getActiveTabHandler().targetId
        targetId && this.openCefInspectorTab(targetId)
    }
}

function isOtherProtocol(input: string, protocols: string[]) {
    for (let protocol of protocols) {
        if (input.startsWith(protocol + '://')) return true
    }
    return false
}

function localhostToIp(input: string) {
    if (input.includes('localhost')) return input.replace(/localhost/g, '127.0.0.1');
    return ''
}

function convertLocalhostIpIfNeeded(input: string) {
    let splitIp: string[]
    if (input.includes(':') && (splitIp = input.split(':'))[0] === '127.0.0.1') {
        splitIp[0] = 'localhost:'
        input = splitIp.join('')
    }
    return input
}

function getQueriedUrl(query: string, searchEngine: SearchEngine) {
    let prefix: string
    switch (searchEngine) {
        case SearchEngine.GOOGLE:
            prefix = 'https://www.google.com/search?q='
            break
        case SearchEngine.BING:
            prefix = 'https://www.bing.com/search?q='
            break
        case SearchEngine.YAHOO:
            prefix = 'https://search.yahoo.com/search?p='
            break
        case SearchEngine.DUCKDUCKGO:
            prefix = 'https://duckduckgo.com/?q='
            break
        case SearchEngine.CUSTOM:
            prefix = settingsManager.settings.customSearchUrl ?? 'https://www.google.com/search?q='
    }
    return prefix + encodeURIComponent(query)
}

function waitForUniqueUriLoad(browser: any, id: string) {
    let onFinish: any
    browser.m_browserView.on('finished-request', (title: string) => {
        if (title === `data:text/plain,${id}`) {
            onFinish?.()
        }
    })
    return Promise.race([new Promise((resolve) => {
        onFinish = resolve
    }),
    new Promise((resolve, reject) => {
        setTimeout(() => {
            reject({ msg: 'Could not load unique URI within time limit' })
        }, 1500)
    })])
}

export const tabManager = new TabManager(windowRouter)
