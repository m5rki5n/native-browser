import { Focusable, GamepadEvent, FooterLegendProps, GamepadButton, sleep, GamepadEventDetail } from "decky-frontend-lib";
import { VFC, useContext, useEffect, useState } from "react";
import { HomePage } from './HomePage';
import BrowserTabHandler from '../classes/BrowserTabHandler';
import { pointer } from '../classes/Pointer';
import { pageHasController } from '../lib/menuHold';
import { BrowserContainer } from "./native-components/BrowserContainer";
import { TabManager } from "../classes/TabManager";
import { BrowserMountAnimationContext } from "./TabbedBrowser";
import { browserClasses } from '../lib/staticClasses';

interface BrowserTabProps {
    tabHandler: BrowserTabHandler
    browser: any
    tabId: string
    tabManager: TabManager
    getNavNode: Function
    clearNavNode: Function
    focusableActionProps: FooterLegendProps
}

export const BrowserTab: VFC<BrowserTabProps> = (props: BrowserTabProps) => {
    const { tabHandler, tabManager, focusableActionProps } = props
    const [home, setHome] = useState(tabHandler.isHome)
    useEffect(() => {
        tabHandler.onHomeChange = () => { setHome(tabHandler.isHome); tabManager.syncActive() }
        setHome(tabHandler.isHome)
        return () => { tabHandler.onHomeChange = undefined }
    }, [])
    const { done } = useContext(BrowserMountAnimationContext)
    if (!done) return <></>
    return home ? <HomePage tabManager={tabManager} tabHandler={tabHandler} footer={focusableActionProps} /> : <PageTab {...props} />
}

const PageTab: VFC<BrowserTabProps> = (props: BrowserTabProps) => {
    const containerClass = 'focus-container';
    const { tabHandler, browser, tabId, tabManager, getNavNode, clearNavNode, focusableActionProps } = props
    const browserMountAnimation = useContext(BrowserMountAnimationContext)
    if (!browserMountAnimation.done) return <></>;

    const [opening, setOpening] = useState(tabHandler.opening)
    useEffect(() => {
        tabHandler.onOpened = () => setOpening(false)
        setOpening(tabHandler.opening)
        return () => { tabHandler.onOpened = undefined; clearNavNode() }
    }, [])

    const element = (
        <Focusable
            className={containerClass}
            noFocusRing={true}
            onGamepadFocus={async (evt: CustomEvent<GamepadEventDetail & { focusedNode?: NavNode }>) => {
                // @ts-ignore
                if (evt.target?.classList?.contains?.(containerClass)) { //only fire from top level element focused
                    await sleep(1); //defer is necessary so that focus tracks correctly
                    evt.detail.focusedNode?.BChildTakeFocus()
                }
            }}

            //A button
            onOKButton={(evt: GamepadEvent) => {
                if (tabHandler.pointerVisible) {
                    tabHandler.press()
                    return
                }
                if (browser.m_gamepadBridge.GetGameInputSupportLevel().Value !== BrowserInputSupport.Full) {
                    SteamClient.Input.ControllerKeyboardSetKeyState(88, true)
                    SteamClient.Input.ControllerKeyboardSetKeyState(88, false)
                }
            }}

            onGamepadDirection={(evt: GamepadEvent) => {
                pageHasController()
                // Normally these are taken before they get here
                if (tabManager.pageInput.installed) return
                const { button } = evt.detail
                // Steam reports the stick right after this, so wait before treating it as the D-pad
                setTimeout(() => { if (!pointer.moving) tabHandler.pressDirection(button) })
            }}
            {...focusableActionProps}
        >
            <BrowserContainer
                browser={browser}
                className={browserClasses?.ExternalBrowserContainer}
                visible={tabManager.activeTab === tabId && !opening}
                hideForModals={true}
                external={true}
                displayURLBar={false}
                autoFocus={false}
            />
        </Focusable >
    )
    getNavNode(element)
    return element
}