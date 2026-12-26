import { keepBottomBar } from '../lib/keyboardRoll'
import { VFC, createContext, useEffect, useState } from "react"
import { Navigation, Tabs } from "decky-frontend-lib"
import { TabManager } from "../classes/TabManager"
import { note, watchForStalls } from '../lib/diagnostics'
import { status } from '../pluginState'
import { keepCursorVisible } from '../classes/Pointer'
import { host } from '../classes/Host'
import { PageInput } from '../classes/PageInput'
import { updates } from '../classes/Updates'
import { setFullscreen } from '../lib/fullscreen'
import { hideTabLabel } from '../lib/tabLabel'
import { SteamSpinner } from "decky-frontend-lib"
import { BrowserStyling, showTabBar, tabBarHeight } from './styling'

interface TabbedBrowserProps {
    tabManager: TabManager
}

export const BrowserMountAnimationContext = createContext<{ done: boolean }>({ done: false })

export let rerenderBrowser = () => { }

export const TabbedBrowser: VFC<TabbedBrowserProps> = ({ tabManager }) => {
    const [update, setUpdate] = useState(false)
    const [activeTab, setActiveTab] = useState<string | null>(tabManager.tabHandlers.length > 0 ? tabManager.activeTab : null)
    const [mountAnimationFinished, setMountAnimationFinished] = useState(false)

    const activateTab = async (id: string) => {
        if (id !== tabManager.activeTab) {
            await tabManager.leavePage()
            if (!tabManager.isShown || tabManager.getTabIndexById(id) < 0) return
        }
        tabManager.setActiveTabById(id)
        tabManager.showLabel()
        setActiveTab(id)
        // Once it is on screen
        setTimeout(() => host.send({ t: 'enter', id }), 60)
    }
    const onTitleChange = () => {
        setUpdate(state => !state)
    }

    const onCloseTab = () => {
        setActiveTab(tabManager.activeTab)
        const id = tabManager.activeTab
        setTimeout(() => host.send({ t: 'enter', id }), 60)
    }

    const onNewTab = () => {
        tabManager.tabHandlers[tabManager.tabHandlers.length - 1].registerOnTitleChange(onTitleChange)
        setActiveTab(tabManager.activeTab)
    }

    if (!status.running) {
        status.running = true
        tabManager.createDefaultTabs()
    }

    useEffect(() => {
        rerenderBrowser = () => setUpdate(state => !state)
        host.wake()
        tabManager.isShown = true
        tabManager.syncActive()
        void updates.checkSoon()
        // Steam blurs only its own store page behind menus, so do the same for the tab on screen
        let menu = 0
        const restoreCursor = keepCursorVisible()
        const releaseLinks = tabManager.keepLinks()
        const releaseBar = keepBottomBar(tabManager.windowRouter, () => tabManager.isShown)
        const { pageInput } = tabManager
        pageInput.start()
        let native = false
        const menuTimer = setInterval(() => {
            if (PageInput.away) return
            const nowNative = !!tabManager.getActiveTabHandler()?.hasNativeControls
            if (nowNative !== native) {
                native = nowNative
                tabManager.syncActive()
            }
            const open = tabManager.windowRouter?.MenuStore?.m_eOpenSideMenu ?? 0
            if (open === menu) return
            menu = open
            const tab = tabManager.getActiveTabHandler()
            if (tab && !tab.isHome) tab.setBehindMenu(!!open)
        }, 32)
        note('opened')
        const stopWatching = watchForStalls()
        ;(async () => {
            // A slow or missing helper must never keep the browser from opening
            await Promise.race([tabManager.loadTabPromise, new Promise(resolve => setTimeout(resolve, 4000))])
            tabManager.setActiveBrowserHeader()
            setActiveTab(tabManager.activeTab)
            tabManager.registerOnNewTab(onNewTab)
            tabManager.registerOnCloseTab(onCloseTab)
            tabManager.tabHandlers.forEach(tabHandler => tabHandler.registerOnTitleChange(onTitleChange))
            setTimeout(() => {
                setMountAnimationFinished(true)
                note('ready')
            }, 800)

        })()

        return () => {
            clearInterval(menuTimer)
            hideTabLabel()
            pageInput.stop()
            restoreCursor()
            releaseBar()
            tabManager.tabHandlers.forEach(tab => {
                if (!tab.fullscreen) return
                host.send({ t: 'leave-fullscreen', id: tab.id })
                tab.fullscreen = false
                setFullscreen(tabManager.windowRouter?.BrowserWindow, tab.browser.m_browserView, false)
            })
            releaseLinks()
            if (menu) tabManager.getActiveTabHandler()?.setBehindMenu(false)
            tabManager.isShown = false
            host.rest(() => !status.running || tabManager.tabHandlers.every(({ isHome }) => isHome))
            setTimeout(tabManager.syncActive)
            stopWatching()
            note('left')
            if (tabManager.browserViewName === tabManager.headerStore?.GetCurrentBrowserAndBackstack().browser.name) {
                tabManager.headerStore?.SetCurrentBrowserAndBackstack(null, false)
            }
        }
    }, [])

    tabManager.tabHandlers.forEach(tabHandler => {
        const footerActions = tabHandler.tab.content?.props.focusableActionProps
        if (showTabBar()) {
            if (footerActions?.onCancelButton) delete footerActions.onCancelButton;
            footerActions.onCancelActionDescription = 'Back';
            
        } else {
            if (!footerActions?.onCancelButton) footerActions.onCancelButton = tabHandler.tab.footer?.onCancelButton ??
                // Back through the pages to the home page, then out of the browser
                (() => tabHandler.isHome ? Navigation.NavigateBack() : tabHandler.goBack());
            footerActions.onCancelActionDescription = tabHandler.tab.footer?.onCancelActionDescription;
        }
    })

    return (
        <div style={{ marginTop: '40px', height: 'calc(100% - 40px)', '--browser-tabs': `${showTabBar() ? tabBarHeight : 0}px` } as any} className="tabbedBrowserContainer">
            <BrowserStyling />
            {!activeTab ? <SteamSpinner /> :
                <BrowserMountAnimationContext.Provider value={{ done: mountAnimationFinished }}>
                    <Tabs
                        activeTab={activeTab}
                        onShowTab={activateTab}
                        tabs={tabManager.tabHandlers.map(tabHandler => tabHandler.tab)}
                        autoFocusContents={true}
                    />
                </BrowserMountAnimationContext.Provider>
            }
        </div >
    )
}
