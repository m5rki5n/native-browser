import { Menu, MenuItem, gamepadContextMenuClasses, showContextMenu } from 'decky-frontend-lib'
import { VFC } from 'react'
import BrowserTabHandler from '../classes/BrowserTabHandler'
import { host } from '../classes/Host'
import { TabManager } from '../classes/TabManager'
import { useMenuHold } from '../lib/menuHold'
import { toaster } from '../lib/toaster'

interface PageMenuInfo {
    link: string
    image: string
    selection: string
    editable: boolean
    referrer?: string
}

async function copy(view: Window, text: string) {
    try {
        await view.navigator.clipboard.writeText(text)
    } catch {
        toaster.show('Could not copy', 'Steam did not allow it')
    }
}

interface PageMenuProps extends PageMenuInfo {
    tabManager: TabManager
    tab: BrowserTabHandler
}

/** The right-click menu for the thing under the pointer */
export function showPageMenu(tabManager: TabManager, tab: BrowserTabHandler, info: PageMenuInfo) {
    showContextMenu(<PageMenu tabManager={tabManager} tab={tab} {...info} />)
}

const PageMenu: VFC<PageMenuProps> = ({ tabManager, tab, link, image, selection, editable, referrer }) => {
    useMenuHold()
    const view: Window = tabManager.windowRouter?.BrowserWindow ?? window
    // The page gets the focus back when the menu closes, and needs it for these
    const edit = (command: string) => setTimeout(() => host.send({ t: 'edit', id: tab.id, command }), 150)
    const words = selection.trim().replace(/\s+/g, ' ')
    const separator = <div className={gamepadContextMenuClasses.ContextMenuSeparator} />
    const item = (label: string, onClick: () => void) => <MenuItem onClick={onClick}>{label}</MenuItem>
    return (
        <Menu label='Page'>
            {link && item('Open Link in New Tab', () => void tabManager.createTab(link, undefined, tab.id, undefined, referrer))}
            {link && item('Copy Link', () => void copy(view, link))}
            {image && item('Save Image', () => host.send({ t: 'save', id: tab.id, url: image }))}
            {image && !image.startsWith('data:') && item('Copy Image Address', () => void copy(view, image))}
            {(link || image) && (words || editable) && separator}
            {selection && editable && item('Cut', () => edit('cut'))}
            {selection && item('Copy', () => edit('copy'))}
            {editable && item('Paste', () => edit('paste'))}
            {editable && item('Select All', () => edit('selectAll'))}
            {words && !editable && item(`Search for “${words.length > 24 ? words.slice(0, 24) + '…' : words}”`,
                () => void tabManager.createTab(tabManager.addressFor('? ' + words), undefined, tab.id))}
            {(link || image || words || editable) && separator}
            {item('Back', () => tab.goBack())}
            {item('Refresh Page', () => host.send({ t: 'reload', id: tab.id }))}
            {item('Copy Page Address', () => void copy(view, tab.page.url))}
        </Menu>
    )
}
