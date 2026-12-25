import { DialogButton, Focusable, Menu, MenuItem, TextField, gamepadContextMenuClasses, showContextMenu } from 'decky-frontend-lib'
import { VFC, useEffect, useRef, useState } from 'react'
import { FaStar, FaWindowMaximize } from 'react-icons/fa'
import BrowserTabHandler from '../classes/BrowserTabHandler'
import { InstalledApp, externalApps } from '../classes/ExternalApps'
import { settingsManager } from '../classes/SettingsManager'
import { focusElement } from '../lib/focus'
import { useMenuHold } from '../lib/menuHold'
import { addToSteam } from './AddToSteamModal'
import { openApp } from './Passwords'

const favorites = () => settingsManager.settings.favoriteApps ?? []

const AppIcon: VFC<{ id: string }> = ({ id }) => {
    const [icon, setIcon] = useState<string | null>()
    useEffect(() => { let here = true; void externalApps.icon(id).then(icon => { if (here) setIcon(icon) }); return () => { here = false } }, [id])
    return icon ? <img src={icon} style={{ width: 40, height: 40, objectFit: 'contain' }} onError={() => setIcon(null)} /> : <FaWindowMaximize style={{ width: 40, opacity: .5 }} />
}

const AppMenu: VFC<{ app: InstalledApp, redraw: () => void, more?: () => void }> = ({ app, redraw, more }) => {
    useMenuHold()
    const favorite = favorites().includes(app.id)
    return (
        <Menu label={app.name}>
            <MenuItem onClick={() => void openApp(app)}>{externalApps.isRunning(app.id) ? 'Go to App' : 'Open'}</MenuItem>
            {externalApps.isRunning(app.id) && <MenuItem onClick={() => { externalApps.close(app.id); setTimeout(redraw, 1500) }}>Close App</MenuItem>}
            <MenuItem onClick={() => {
                settingsManager.setSetting('favoriteApps', favorite ? favorites().filter(id => id !== app.id) : [...favorites(), app.id])
                redraw()
            }}>{favorite ? 'Remove from Favorites' : 'Add to Favorites'}</MenuItem>
            <MenuItem onClick={() => void addToSteam(externalApps.launch(app.id))}>Add to Steam</MenuItem>
            <div className={gamepadContextMenuClasses.ContextMenuSeparator} />
            <MenuItem onClick={() => setTimeout(() => more?.(), 100)}>Browser Options</MenuItem>
        </Menu>
    )
}

/** Everything installed on this device, opened without adding it to the Steam library */
export const AppsPage: VFC<{ tabHandler: BrowserTabHandler, footer: any, onLeave: () => void }> = ({ tabHandler, footer, onLeave }) => {
    const [apps, setApps] = useState<InstalledApp[]>()
    const [error, setError] = useState('')
    const [query, setQuery] = useState('')
    const [, refresh] = useState(0)
    const redraw = () => refresh(count => count + 1)
    const page = useRef<HTMLDivElement>(null)
    useEffect(() => {
        let here = true
        externalApps.all().then(apps => {
            if (!here) return
            setApps(apps)
            setTimeout(() => focusElement(page.current?.querySelector<HTMLElement>('.nb-app')), 40)
        }, e => here && setError(e.message))
        return () => { here = false }
    }, [])
    useEffect(() => { tabHandler.homeBack = onLeave; return () => { tabHandler.homeBack = undefined } })

    const wanted = (apps ?? []).filter(({ name, comment }) => `${name} ${comment}`.toLowerCase().includes(query.trim().toLowerCase()))
    const groups = [
        { title: 'Favorites', list: favorites().map(id => wanted.find(app => app.id === id)).filter((app): app is InstalledApp => !!app) },
        { title: 'All Apps', list: wanted.filter(({ id }) => !favorites().includes(id)) },
    ].filter(({ list }) => list.length)
    return (
        <Focusable className='nb-home' {...footer} ref={page} onCancelButton={onLeave} onCancelActionDescription='Back'>
            <style>{`
                .nb-apps { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 10px; }
                .nb-app.DialogButton { display: flex !important; align-items: center; gap: 14px; min-width: 0; width: 100%; height: 68px; padding: 0 14px; text-align: left; }
                .nb-app .nb-icon { width: 40px; justify-content: center; }
            `}</style>
            <Focusable className='nb-search'>
                <TextField value={query} onChange={evt => setQuery(evt.target.value)}
                    // @ts-ignore
                    placeholder='Search your apps' />
            </Focusable>
            {error && <div className='nb-detail'>{error}</div>}
            {apps && !groups.length && <div className='nb-detail'>{query ? 'No app matches' : 'No apps found'}</div>}
            {groups.map(({ title, list }) => <div key={title}>
                <div className='nb-title'>{title}</div>
                <Focusable className='nb-apps'>
                    {list.map(app => <DialogButton key={app.id} className='nb-app' onClick={() => void openApp(app)}
                        onMenuButton={() => showContextMenu(<AppMenu app={app} redraw={redraw} more={footer.onMenuButton} />)} onMenuActionDescription='Options'>
                        <div className='nb-icon'><AppIcon id={app.id} /></div>
                        <div className='nb-text'>
                            <div className='nb-name'>{app.name}</div>
                            <div className='nb-detail'>{externalApps.isRunning(app.id) ? 'Open' : app.comment}</div>
                        </div>
                        {title === 'Favorites' && <FaStar style={{ marginLeft: 'auto', flex: 'none', opacity: .5, fontSize: 12 }} />}
                    </DialogButton>)}
                </Focusable>
            </div>)}
        </Focusable>
    )
}
