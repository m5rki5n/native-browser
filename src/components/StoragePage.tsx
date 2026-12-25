import { ConfirmModal, DialogButton, Focusable, Menu, MenuItem, gamepadContextMenuClasses, showContextMenu, showModal } from 'decky-frontend-lib'
import { VFC, useEffect, useRef, useState } from 'react'
import { FaFile, FaFolder, FaGhost, FaHdd, FaSteam } from 'react-icons/fa'
import BrowserTabHandler from '../classes/BrowserTabHandler'
import { FolderSizes, StorageOverview, StoredItem, storage } from '../classes/Files'
import { tabManager } from '../classes/TabManager'
import { focusElement } from '../lib/focus'
import { useMenuHold } from '../lib/menuHold'
import { toaster } from '../lib/toaster'
import { settingsManager } from '../classes/SettingsManager'
import { size } from './DownloadRow'

const overview = (id: string) => (window as any).appStore?.GetAppOverviewByAppID(Number(id))
const shortcutType = 1073741824

/** Steam forgets the name of a shortcut together with it, so keep them */
export function rememberShortcuts() {
    const apps: any[] = Array.from((window as any).appStore?.m_mapApps?.values?.() ?? [])
    const known = settingsManager.settings.shortcutNames ?? {}
    const temporary = settingsManager.settings.temporaryShortcuts ?? []
    const names = { ...known }
    for (const app of apps) if (app?.app_type === shortcutType && app.display_name && !temporary.includes(app.appid)) names[app.appid >>> 0] = app.display_name
    if (JSON.stringify(names) !== JSON.stringify(known)) settingsManager.setSetting('shortcutNames', names)
}

/** A game's prefix and shader cache together */
interface Game { id: string, name: string, state: 'used' | 'uninstalled' | 'gone', items: StoredItem[], hint: string[], game: string }

/** What Steam and the files say about each number */
function gamesOf(items: StoredItem[]): Game[] {
    const found = new Map<string, Game>()
    // Nothing may look abandoned only because Steam has not loaded its library
    const store = (window as any).appStore
    const knows = !!store?.m_bIsInitialized
    for (const item of items) {
        const app = overview(item.id)
        const shortcut = app?.app_type === shortcutType
        const game: Game = found.get(item.id) ?? { id: item.id, name: item.name || app?.display_name || settingsManager.settings.shortcutNames?.[item.id] || (item.was !== '*' && item.was) || '', state: item.installed || shortcut || !knows ? 'used' : app ? 'uninstalled' : 'gone', items: [], hint: [], game: item.game }
        game.items.push(item)
        if (item.hint.length) game.hint = item.hint
        found.set(item.id, game)
    }
    return [...found.values()]
}

const GameMenu: VFC<{ game: Game, onDelete: (items: StoredItem[]) => void, more?: () => void }> = ({ game, onDelete, more }) => {
    useMenuHold()
    const prefix = game.items.find(({ kind }) => kind === 'prefix')
    const shaders = game.items.filter(({ kind }) => kind === 'shaders')
    const name = game.name || 'this game'
    const ask = (title: string, text: string, items: StoredItem[]) => showModal(<ConfirmModal strTitle={title} strDescription={text} strOKButtonText='Delete' onOK={() => onDelete(items)} />)
    return (
        <Menu label={game.name || game.hint[0] || `Unknown Game ${game.id}`}>
            {prefix && <MenuItem onClick={() => tabManager.showFiles(`${prefix.path}/pfx/drive_c`)}>Open Its Windows Drive</MenuItem>}
            {prefix && <MenuItem onClick={() => tabManager.showFiles(`${prefix.path}/pfx/drive_c/users/steamuser`)}>Open Its Saves and Settings</MenuItem>}
            {game.game && <MenuItem onClick={() => tabManager.showFiles(game.game)}>Open Game Folder</MenuItem>}
            <div className={gamepadContextMenuClasses.ContextMenuSeparator} />
            {!!shaders.length && <MenuItem onClick={() => ask('Delete the Shader Cache?', `Steam makes it again. ${game.name || 'The game'} may stutter a little at first.`, shaders)}>Delete Shader Cache</MenuItem>}
            {/* @ts-ignore */}
            {prefix && <MenuItem className={gamepadContextMenuClasses.Destructive} onClick={() => ask('Delete the Prefix?',
                `This deletes the Windows files of ${name} for good. Saves that are not in the cloud are gone too.${game.state === 'used' ? ' The game is still in your library, and starts over like new.' : ''}`, game.items)}>Delete Prefix</MenuItem>}
            <div className={gamepadContextMenuClasses.ContextMenuSeparator} />
            <MenuItem onClick={() => setTimeout(() => more?.(), 100)}>Browser Options</MenuItem>
        </Menu>
    )
}

export const StoragePage: VFC<{ tabHandler: BrowserTabHandler, footer: any, onLeave: () => void }> = ({ tabHandler, footer, onLeave }) => {
    const [data, setData] = useState<StorageOverview>()
    const [sizes, setSizes] = useState<{ [path: string]: number }>({})
    const [folder, setFolder] = useState<FolderSizes>()
    const [looking, setLooking] = useState('')
    const [error, setError] = useState('')
    const here = useRef(true)
    const page = useRef<HTMLDivElement>(null)
    const first = (row = '.nb-stored') => setTimeout(() => focusElement(page.current?.querySelector<HTMLElement>(row)), 40)

    useEffect(() => {
        rememberShortcuts()
        storage<StorageOverview>('overview').then(async next => {
            if (!here.current) return
            setData(next)
            first()
            // One after the other, so that the drive stays usable meanwhile
            for (const { path } of next.items) {
                const bytes = await storage<number>('size', { path }).catch(() => 0)
                if (!here.current) return
                setSizes(sizes => ({ ...sizes, [path]: bytes }))
            }
        }, e => here.current && setError(e.message))
        return () => { here.current = false }
    }, [])

    const look = async (path: string) => {
        if (looking) return
        setLooking(path)
        try {
            const next = await storage<FolderSizes>('inside', { path })
            if (here.current) { setFolder(next); first('.nb-file') }
        } catch (e: any) { toaster.show('Could not look inside', e.message) }
        if (here.current) setLooking('')
    }
    const remove = async (items: StoredItem[]) => {
        let freed = 0
        for (const { path } of items) {
            try {
                await storage('remove', { path })
                freed += sizes[path] ?? 0
                setData(data => data && { ...data, items: data.items.filter(item => item.path !== path) })
            } catch (e: any) { toaster.show('Could not delete it', e.message); return }
        }
        toaster.show('Deleted', freed ? `${size(freed)} freed` : '')
    }

    const up = () => folder ? folder.parent ? void look(folder.parent) : (setFolder(undefined), void first()) : onLeave()
    useEffect(() => { tabHandler.homeBack = up; return () => { tabHandler.homeBack = undefined } })

    const total = (game: Game) => game.items.reduce((sum, { path }) => sum + (sizes[path] ?? 0), 0)
    const measured = (game: Game) => game.items.every(({ path }) => path in sizes)
    const all = gamesOf(data?.items ?? []).sort((a, b) => total(b) - total(a))
    // A shader cache alone holds nothing anyone would miss, so those need no names
    const scraps = all.filter(game => game.state === 'gone' && game.items.every(({ kind }) => kind === 'shaders'))
    const games = all.filter(game => !scraps.includes(game))
    const Row: VFC<{ game: Game }> = ({ game }) => {
        const menu = () => showContextMenu(<GameMenu game={game} onDelete={items => void remove(items)} more={footer.onMenuButton} />)
        const cache = game.items.filter(({ kind }) => kind === 'shaders').reduce((sum, { path }) => sum + (sizes[path] ?? 0), 0)
        const detail = [game.items.some(({ kind }) => kind === 'prefix') ? 'Prefix' : '', cache > 1e6 ? `Shaders ${size(cache)}` : '', game.name ? '' : game.hint.length ? `Has files from ${game.hint.join(', ')}` : game.items[0].shortcut ? 'A Non-Steam game that was removed' : 'Not in your library', `No. ${game.id}`]
        return (
            <DialogButton className='nb-file nb-stored' onClick={menu} onMenuButton={menu} onMenuActionDescription='Options'>
                <div className='nb-icon'>{game.state === 'used' ? <FaSteam /> : <FaGhost style={{ opacity: .6 }} />}</div>
                <div className='nb-text'>
                    <div className='nb-name'>{game.name || game.hint[0] || (game.items[0].shortcut ? 'Removed Non-Steam Game' : 'Unknown Game')}</div>
                    <div className='nb-detail'>{detail.filter(Boolean).join(' · ')}</div>
                </div>
                <div className='nb-detail'>{measured(game) ? size(total(game)) : '…'}</div>
            </DialogButton>
        )
    }
    const group = (state: Game['state'], title: string, text: string) => {
        const list = games.filter(game => game.state === state)
        if (!list.length) return null
        const sum = list.reduce((sum, game) => sum + total(game), 0)
        return <div key={state}>
            <div className='nb-title'>{title}{sum ? ` · ${size(sum)}` : ''}</div>
            <div className='nb-detail nb-explain'>{text}</div>
            <Focusable className='nb-files'>{list.map(game => Row({ game }))}</Focusable>
        </div>
    }

    return (
        <Focusable className='nb-home' {...footer} ref={page} onCancelButton={up} onCancelActionDescription='Back'>
            <style>{`
                .nb-stored.DialogButton { height: 54px; }
                .nb-explain { margin: -4px 0 10px; white-space: normal; }
                .nb-drives { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 10px; }
                .nb-drive.DialogButton { height: auto; padding: 14px 16px; text-align: left; }
                .nb-drive .nb-name { font-size: 16px; margin-bottom: 4px; }
                .nb-fill { height: 8px; margin-top: 10px; border-radius: 4px; overflow: hidden; background: #ffffff1f; }
                .nb-fill > div { height: 100%; background: #1a9fff; }
                .nb-fill > .nb-tight { background: #e35e4b; }
            `}</style>
            {error && <div className='nb-detail'>{error}</div>}
            {folder ? <>
                <div className='nb-title nb-path'>{folder.path.split('/').slice(-3).join(' / ')} · {size(folder.total)}{looking ? ' · Measuring…' : ''}</div>
                <Focusable className='nb-files' key={folder.path}>
                    {folder.entries.map(entry => <DialogButton key={entry.path} className='nb-file' onClick={() => entry.folder ? void look(entry.path) : tabManager.showFiles(folder.path)}
                        onOKActionDescription={entry.folder ? 'Look Inside' : 'Show in Files'} onMenuButton={() => tabManager.showFiles(entry.folder ? entry.path : folder.path)} onMenuActionDescription='Show in Files'>
                        <div className='nb-icon'>{entry.folder ? <FaFolder color='#66c0f4' /> : <FaFile />}</div>
                        <div className='nb-text'><div className='nb-name'>{entry.name}</div>
                            <div className='nb-fill' style={{ height: 4, marginTop: 4 }}><div style={{ width: `${folder.total ? entry.size / folder.total * 100 : 0}%` }} /></div></div>
                        <div className='nb-detail'>{size(entry.size)}</div>
                    </DialogButton>)}
                    {!folder.entries.length && <DialogButton className='nb-file' onClick={up}>This folder is empty</DialogButton>}
                </Focusable>
            </> : data ? <>
                <div className='nb-title'>Drives</div>
                <Focusable className='nb-drives'>
                    {data.drives.map(({ name, path, total, free }) => <DialogButton key={path} className='nb-drive nb-stored' onClick={() => void look(path)} onOKActionDescription='Look Inside'>
                        <div className='nb-name'><FaHdd style={{ marginRight: 10, verticalAlign: -2 }} />{name}</div>
                        <div className='nb-detail'>{looking === path ? 'Measuring, this can take a minute…' : `${size(free)} free of ${size(total)}`}</div>
                        <div className='nb-fill'><div className={free / total < .1 ? 'nb-tight' : ''} style={{ width: `${(1 - free / total) * 100}%` }} /></div>
                    </DialogButton>)}
                </Focusable>
                {group('gone', 'Leftovers', 'These belong to games that are not in your library. You removed them, or they belong to another account on this device. Saves may still be inside.')}
                {!!scraps.length && <div>
                    <div className='nb-title'>Old Shader Caches</div>
                    <Focusable className='nb-files'><DialogButton className='nb-file nb-stored' onClick={() => showModal(<ConfirmModal strTitle='Delete Old Shader Caches?' strDescription='They belong to nothing in your library, and hold no saves.' strOKButtonText='Delete' onOK={() => void remove(scraps.flatMap(({ items }) => items))} />)}>
                        <div className='nb-icon'><FaGhost style={{ opacity: .6 }} /></div>
                        <div className='nb-text'><div className='nb-name'>Clean Up {scraps.length} Old Shader {scraps.length === 1 ? 'Cache' : 'Caches'}</div>
                            <div className='nb-detail'>From games and apps that are gone</div></div>
                        <div className='nb-detail'>{size(scraps.reduce((sum, game) => sum + total(game), 0))}</div>
                    </DialogButton></Focusable>
                </div>}
                {group('uninstalled', 'Not Installed', 'You own these games, but they are not installed. Their prefixes may hold saves for later.')}
                {group('used', 'In Use', 'Prefixes hold the Windows files, settings and often the saves of a game.')}
                {!!data.loose.length && <div>
                    <div className='nb-title'>Game Folders without a Game</div>
                    <div className='nb-detail nb-explain'>Steam does not list these as installed. Look inside before you delete anything.</div>
                    <Focusable className='nb-files'>{data.loose.map(({ name, path }) => <DialogButton key={path} className='nb-file' onClick={() => tabManager.showFiles(path)}>
                        <div className='nb-icon'><FaFolder color='#66c0f4' /></div><div className='nb-text'><div className='nb-name'>{name}</div></div>
                    </DialogButton>)}</Focusable>
                </div>}
            </> : !error && <DialogButton className='nb-file' onClick={() => { }}>Looking at your drives…</DialogButton>}
        </Focusable>
    )
}
