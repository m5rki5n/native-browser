import { VFC } from 'react';
import myFont from "../../assets/FORCED_SQUARE.ttf"
import { cursorStyles } from '../lib/cursor'
import { warnN } from "../lib/log";
import { status } from '../pluginState';
import { tabManager } from '../classes/TabManager';
import { browserClasses, classes, spinnerClasses, virtualKeyboardContainerClasses } from '../lib/staticClasses';
import { gamepadDialogClasses, gamepadTabbedPageClasses } from 'decky-frontend-lib';

const tabBarPadding = 2
//tabHeight is defined by component and should not be changed
const tabHeight = 34
export const tabBarHeight = tabBarPadding * 2 + tabHeight
export const tabContentRealY = Math.round((tabBarHeight + 40) * 1.5) //40px offset for header
export const tabContentRealHeight = 800 - Math.round((80 + tabBarHeight) * 1.5) //80px for header + footer

/** A single tab needs no tab bar: its address is already at the top */
export const showTabBar = () => !status.noTabBar && tabManager.tabHandlers.length > 1

export const BrowserStyling: VFC<{}> = () => {
    return <style>{`
    ${cursorStyles}
    @font-face {
        font-family: MyFont;
        src: url('${myFont}') format('truetype');
    }

    .tabAddonExit * {
        font-family: MyFont !important;
    }

    .${classes.tabbedBrowserContainer} .${gamepadTabbedPageClasses.Floating} .${gamepadTabbedPageClasses.TabContentsScroll} {
        clip: initial
    }
    .${classes.tabbedBrowserContainer} .${gamepadTabbedPageClasses.Right}>.${gamepadTabbedPageClasses.ContentTransition}.${gamepadTabbedPageClasses.Enter},
    .${classes.tabbedBrowserContainer} .${gamepadTabbedPageClasses.Right}>.${gamepadTabbedPageClasses.ContentTransition}.${gamepadTabbedPageClasses.EnterActive},
    .${classes.tabbedBrowserContainer} .${gamepadTabbedPageClasses.Right}>.${gamepadTabbedPageClasses.ContentTransition}.${gamepadTabbedPageClasses.Exit},
    .${classes.tabbedBrowserContainer} .${gamepadTabbedPageClasses.Right}>.${gamepadTabbedPageClasses.ContentTransition}.${gamepadTabbedPageClasses.ExitActive},
    .${classes.tabbedBrowserContainer} .${gamepadTabbedPageClasses.Left}>.${gamepadTabbedPageClasses.ContentTransition}.${gamepadTabbedPageClasses.Enter},
    .${classes.tabbedBrowserContainer} .${gamepadTabbedPageClasses.Left}>.${gamepadTabbedPageClasses.ContentTransition}.${gamepadTabbedPageClasses.EnterActive},
    .${classes.tabbedBrowserContainer} .${gamepadTabbedPageClasses.Left}>.${gamepadTabbedPageClasses.ContentTransition}.${gamepadTabbedPageClasses.Exit},
    .${classes.tabbedBrowserContainer} .${gamepadTabbedPageClasses.Left}>.${gamepadTabbedPageClasses.ContentTransition}.${gamepadTabbedPageClasses.ExitActive} {
        transform: initial;
    }
    .${classes.tabbedBrowserContainer} .${gamepadTabbedPageClasses.TabHeaderRowWrapper} {
        ${showTabBar() ? '' : 'display: none;'}
        background: transparent;
    }
    .${classes.tabbedBrowserContainer} .${gamepadTabbedPageClasses.FixCenterAlignScroll} {
        padding: ${tabBarPadding}px 0px;
    }
    .${classes.tabbedBrowserContainer} .${gamepadTabbedPageClasses.TabContentsScroll} {
        bottom: var(--gamepadui-current-footer-height);
        padding: 0;
    }
    .${classes.tabbedBrowserContainer} .${browserClasses?.ExternalBrowserContainer} {
        background: transparent;
        top: ${showTabBar() ? tabBarHeight : 0}px;
    }
    ${spinnerClasses ? `
    .${classes.tabbedBrowserContainer} .${spinnerClasses.ContainerBackground} {
        background: transparent;
    }
    .${classes.tabbedBrowserContainer} .${spinnerClasses.LoadingStatus} {
        display: none;
    }` : ''}
    .${classes.destructiveModal} button.${gamepadDialogClasses.Button}.DialogButton.gpfocus.Primary {
        background: #de3618;
        color: #fff
    }
    ${virtualKeyboardContainerClasses ? `
    /* The web page is a native layer drawn above the Steam UI, so the keyboard must take up layout space for the page to
       shrink out of its way. Themes that overlay the keyboard (e.g. CSS Loader "Transparent Keyboard" uses position: absolute)
       leave it hidden behind the page, so restore Steam's default positioning while the browser is shown. */
    .${virtualKeyboardContainerClasses.VirtualKeyboardContainer} {
        position: relative !important;
        animation: none !important;
    }
    /* Steam lets the keyboard slide in over what is there and makes room for it at the end. Over a web page that slide is
       hidden, so only the bottom bar would vanish, and the keyboard would pop up later. Make room first, and be quick. */
    div:has(> .${virtualKeyboardContainerClasses.VirtualKeyboardContainer}) {
        animation: none !important;
    }
    .${virtualKeyboardContainerClasses.VirtualKeyboardContainer}::before,
    .${virtualKeyboardContainerClasses.VirtualKeyboardContainer} > * {
        animation: nb-keyboard .22s cubic-bezier(.2, .7, .3, 1) !important;
    }
    @keyframes nb-keyboard { from { transform: translateY(100%) } }
    /* The bottom bar stays until the keyboard has rolled over it */
    body:has(.${virtualKeyboardContainerClasses.VirtualKeyboardContainer}) #Footer {
        z-index: 5000 !important;
        animation: nb-covered 0s .24s forwards;
    }
    @keyframes nb-covered { to { visibility: hidden } }
    body:has(.${virtualKeyboardContainerClasses.VirtualKeyboardContainer}) .${classes.tabbedBrowserContainer} .${gamepadTabbedPageClasses.TabContentsScroll} {
        bottom: 0;
    }` : ''}
    `}
    </style>
}

export function appendStyles(_window?: Window) {
    if (!_window) warnN('Styling', 'No SP Window')
    else {

        let style = _window.document.createElement('style')

        style.textContent = `
    .${classes.destructiveModal} button.${gamepadDialogClasses.Button}.DialogButton.gpfocus.Primary {
        background: #de3618;
        color: #fff
    }
    `

        _window.document.head.appendChild(style);
    }
}