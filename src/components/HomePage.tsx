import { DialogButton, Focusable, Menu, MenuItem, TextField, gamepadContextMenuClasses, showContextMenu, showModal } from 'decky-frontend-lib'
import { ReactNode, VFC, useEffect, useRef, useState } from 'react'
import { FaDownload, FaFolderOpen, FaHdd, FaKey, FaPlus, FaShoppingBag, FaTerminal, FaThLarge } from 'react-icons/fa'
import BrowserTabHandler from '../classes/BrowserTabHandler'
import { TabManager } from '../classes/TabManager'
import { favoritesManager } from '../classes/FavoritesManager'
import { settingsManager } from '../classes/SettingsManager'
import { host } from '../classes/Host'
import { shortcuts } from '../classes/Shortcuts'
import { note } from '../lib/diagnostics'
import { focusElement } from '../lib/focus'
import { useMenuHold } from '../lib/menuHold'
import { AppsPage } from './AppsPage'
import { openAppStore, openPasswords } from './Passwords'
import { DownloadRow } from './DownloadRow'
import { FilesPage } from './FilesPage'
import { StoragePage } from './StoragePage'
import { ShortcutModal } from './ShortcutModal'
import { SiteIcon, hostName } from './SiteIcon'

function favorites(folder: any = favoritesManager.favorites, path: string[] = ['Favorites']): { title: string, url: string, path: string[] }[] {
    return Object.entries(folder ?? {}).flatMap(([name, value]) =>
        typeof value === 'string' ? [{ title: name.replace(/_P$/, ''), url: value, path: [...path, name] }] : favorites(value, [...path, name]))
}

const Section: VFC<{ title: string, children: ReactNode }> = ({ title, children }) => <>
    <div className='nb-title'>{title}</div>
    {children}
</>

interface CardAction {
    label: string
    run: () => void
    destructive?: boolean
}

const CardMenu: VFC<{ title: string, actions: CardAction[], more?: () => void }> = ({ title, actions, more }) => {
    useMenuHold()
    return (
        <Menu label={title}>
            {/* @ts-ignore */}
            {actions.map(({ label, run, destructive }) => <MenuItem key={label} onClick={run} className={destructive ? gamepadContextMenuClasses.Destructive : undefined}>{label}</MenuItem>)}
            <div className={gamepadContextMenuClasses.ContextMenuSeparator} />
            <MenuItem onClick={() => setTimeout(() => more?.(), 100)}>Browser Options</MenuItem>
        </Menu>
    )
}

/** The buttons at the bottom are the same for every card. Options opens the card's own menu. */
const Card: VFC<{ title: string, detail?: string, icon: ReactNode, onClick: () => void, actions?: CardAction[], more?: () => void }> =
    ({ title, detail, icon, onClick, actions, more }) => (
        <DialogButton className='nb-card' onClick={onClick}
            {...(actions && { onMenuButton: () => showContextMenu(<CardMenu title={title} actions={actions} more={more} />), onMenuActionDescription: 'Options' })}>
            <div className='nb-icon'>{icon}</div>
            <div className='nb-text'>
                <div className='nb-name'>{title}</div>
                {detail && <div className='nb-detail'>{detail}</div>}
            </div>
        </DialogButton>
    )

/** The new tab page, built from Steam's own controls. */
export const HomePage: VFC<{ tabManager: TabManager, tabHandler: BrowserTabHandler, footer: any }> = ({ tabManager, tabHandler, footer }) => {
    const [query, setQuery] = useState('')
    const [, refresh] = useState(0)
    const redraw = () => refresh(count => count + 1)
    useEffect(() => { tabHandler.onFilesChange = redraw; return () => { tabHandler.onFilesChange = undefined } }, [])
    useEffect(() => host.listen(({ t }) => { if (t === 'download' || t === 'status') refresh(count => count + 1) }), [])
    const open = (input: string) => { if (input.trim()) tabManager.browserRequest(input.trim()) }
    const saved = favorites()
    const active = host.downloads.filter(({ state }) => state === 'active')
    const recent = settingsManager.settings.recent ?? []

    useEffect(() => note('home shown'), [])
    const page = useRef<HTMLDivElement>(null)
    // Back to where the files were opened from
    const selectFiles = () => setTimeout(() => focusElement(tabManager.windowRouter?.BrowserWindow?.document?.querySelector('.nb-home .nb-downloads button') as HTMLElement | null), 60)
    const editShortcut = (url?: string) => showModal(
        <ShortcutModal tabManager={tabManager} shortcut={shortcuts.list.find(item => item.url === url)} onDone={redraw} />)

    const look = <style>{`
                .nb-home { height: 100%; overflow-y: scroll; padding: calc(var(--browser-tabs, 0px) + 28px) 40px 60px; box-sizing: border-box; scroll-padding: calc(var(--browser-tabs, 0px) + 80px) 0 80px; }
                .nb-home, .nb-files { animation: nb-in .2s ease-out; }
                @keyframes nb-in { from { opacity: 0; } }
                .nb-search { display: flex; gap: 10px; align-items: center; max-width: 720px; margin: 0 auto 10px; }
                .nb-search > :first-child { flex: 1; }
                .nb-search button { width: auto !important; min-width: 100px; }
                .nb-title { margin: 22px 0 10px; font-size: 14px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: #8b929a; }
                .nb-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 10px; }
                .nb-card.DialogButton { display: flex !important; align-items: center; gap: 12px; min-width: 0; width: 100%; height: 56px; padding: 0 14px; text-align: left; }
                .nb-icon { display: flex; font-size: 22px; flex: none; }
                .nb-text { min-width: 0; }
                .nb-name, .nb-detail { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; line-height: 1.3; }
                .nb-detail { font-size: 12px; opacity: .65; }
                .nb-more { opacity: .75; }
                .nb-places { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 14px; }
                .nb-places button { width: auto !important; min-width: 0 !important; padding: 8px 18px !important; }
                .nb-places .nb-current:not(.gpfocus) { box-shadow: inset 0 -3px #1a9fff; }
                .nb-places svg { font-size: 12px; vertical-align: -1px; }
                .nb-file.nb-chosen:not(.gpfocus) { background: #1a9fff33; }
                .nb-free { margin-left: auto; font-size: 12px; opacity: .65; }
                .nb-title.nb-path { text-transform: none; letter-spacing: 0; }
                .nb-files { display: flex; flex-direction: column; gap: 2px; }
                .nb-file.DialogButton { display: flex !important; align-items: center; gap: 14px; width: 100%; height: 42px; padding: 0 14px; text-align: left; }
                .nb-file .nb-icon { font-size: 17px; width: 20px; justify-content: center; }
                .nb-file .nb-text { flex: 1; font-size: 14px; }
                .nb-file > .nb-detail { flex: none; }
                .nb-date { width: 90px; text-align: right; }
            `}</style>
    const leave = () => {
        // Opened from a page: go back to it
        if (tabManager.tabHandlers.some(({ id }) => id === tabHandler.openerId)) {
            void tabManager.closeTab(tabHandler.id).then(() => { if (tabManager.getActiveTabHandler()?.isHome) selectFiles() })
            return
        }
        tabHandler.filesFolder = undefined
        tabHandler.tool = undefined
        tabHandler.onSetTitle('Home')
        redraw()
        selectFiles()
    }
    if (tabHandler.tool === 'storage') return <>{look}<StoragePage tabHandler={tabHandler} footer={footer} onLeave={leave} /></>
    if (tabHandler.tool === 'apps') return <>{look}<AppsPage tabHandler={tabHandler} footer={footer} onLeave={leave} /></>
    if (tabHandler.filesFolder !== undefined) return <>
        {look}
        <FilesPage tabManager={tabManager} tabHandler={tabHandler} footer={footer} start={tabHandler.filesFolder} key={`files ${tabHandler.filesVisit}`}
            onFolder={folder => { tabHandler.filesFolder = folder }} onLeave={leave} />
    </>

    return (
        <Focusable className='nb-home' {...footer} ref={page}>
            {look}
            <Focusable className='nb-search'>
                <TextField value={query} onChange={evt => setQuery(evt.target.value)}
                    onKeyDown={(evt: any) => { if (evt.key === 'Enter') open(query) }}
                    // @ts-ignore
                    placeholder='Search or enter a web address' strEnterKeyLabel='Go' onEnterKeyPress={() => (open(query), 'VKClose')} />
                <DialogButton onClick={() => open(query)}>Go</DialogButton>
            </Focusable>
            <Section title='Shortcuts'>
                <Focusable className='nb-grid'>
                    {shortcuts.list.map(({ title, url, icon }) => <Card key={url} title={title} icon={<SiteIcon url={url} icon={icon} />} onClick={() => open(url)} more={footer.onMenuButton}
                        actions={[
                            { label: 'Open in New Tab', run: () => void tabManager.createTab(url) },
                            { label: 'Edit', run: () => editShortcut(url) },
                            { label: 'Move Left', run: () => { shortcuts.move(url, -1); redraw() } },
                            { label: 'Move Right', run: () => { shortcuts.move(url, 1); redraw() } },
                            { label: 'Remove', run: () => { shortcuts.remove(url); redraw() }, destructive: true },
                        ]} />)}
                    <Card title='Add Shortcut' icon={<FaPlus className='nb-more' />} onClick={() => editShortcut()} />
                </Focusable>
            </Section>
            {saved.length > 0 && <Section title='Favorites'>
                <Focusable className='nb-grid'>
                    {saved.map(({ title, url, path }) => <Card key={path.join('/')} title={title} detail={hostName(url)} icon={<SiteIcon url={url} />} onClick={() => open(url)} more={footer.onMenuButton}
                        actions={[
                            { label: 'Open in New Tab', run: () => void tabManager.createTab(url) },
                            { label: 'Remove', run: () => { favoritesManager.delete(path); redraw() }, destructive: true },
                        ]} />)}
                </Focusable>
            </Section>}
            {recent.length > 0 && <Section title='Recent sites'>
                <Focusable className='nb-grid'>
                    {recent.map(({ title, url, icon }) => <Card key={url} title={title || hostName(url)} detail={hostName(url)} icon={<SiteIcon url={url} icon={icon} />} onClick={() => open(url)} more={footer.onMenuButton}
                        actions={[
                            { label: 'Open in New Tab', run: () => void tabManager.createTab(url) },
                            ...(shortcuts.has(url) ? [] : [{ label: 'Add to Shortcuts', run: () => { shortcuts.add({ title: title || hostName(url), url, ...(icon && { icon }) }); redraw() } }]),
                            { label: 'Remove', run: () => { settingsManager.setSetting('recent', recent.filter(item => item.url !== url)); redraw() }, destructive: true },
                        ]} />)}
                </Focusable>
            </Section>}
            <Section title='Files and Apps'>
                <Focusable className='nb-grid nb-downloads'>
                    <Card title='Downloads' icon={<FaDownload />} onClick={() => tabManager.showFiles('')} />
                    <Card title='All Files' icon={<FaFolderOpen />} onClick={() => tabManager.showFiles('~')} />
                    <Card title='Apps' icon={<FaThLarge />} onClick={() => tabManager.showTool('apps')} />
                    <Card title='App Store' icon={<FaShoppingBag />} onClick={() => void openAppStore()} />
                    <Card title='Passwords' icon={<FaKey />} onClick={() => void openPasswords()} />
                    <Card title='Terminal' icon={<FaTerminal />} onClick={() => void tabManager.openTool('terminal')} />
                    <Card title='Storage' icon={<FaHdd />} onClick={() => tabManager.showTool('storage')} />
                </Focusable>
            </Section>
            {active.length > 0 && <Section title='Downloading'>
                {active.map(entry => <DownloadRow key={entry.id} entry={entry} activeTab={tabManager.activeTab} onChange={redraw} />)}
            </Section>}
            <div className='nb-title' style={{ textTransform: 'none', fontWeight: 400, letterSpacing: 0 }}>
                Steam's web engine has known security flaws. Avoid untrusted sites and important accounts.
            </div>
        </Focusable>
    )
}
