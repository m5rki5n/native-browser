import { DialogButton, Focusable, Menu, MenuItem, TextField, gamepadContextMenuClasses, showContextMenu } from 'decky-frontend-lib'
import { VFC, useEffect, useRef, useState } from 'react'
import { FaStar, FaWindowMaximize } from 'react-icons/fa'
import BrowserTabHandler from '../classes/BrowserTabHandler'
import { InstalledApp, externalApps } from '../classes/ExternalApps'
import { settingsManager } from '../classes/SettingsManager'
import { focusElement } from '../lib/focus'
import { useMenuHold } from '../lib/menuHold'
import { addToSteam } from './AddToSteamModal'
import { toaster } from '../lib/toaster'

const favorites = () => settingsManager.settings.favoriteApps ?? []

async function openApp(app: InstalledApp) {
    toaster.show(app.name, 'Opening…')
    try { await externalApps.open(app) } catch (e: any) { toaster.show(app.name, e.message) }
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
            {!!app.electron && <MenuItem onClick={() => {
                const software = !externalApps.usesSoftware(app)
                settingsManager.setSetting('softwareApps', { ...settingsManager.settings.softwareApps, [app.id]: software })
                toaster.show(app.name, software ? 'Starts without graphics acceleration' : 'Starts with graphics acceleration')
            }}>{externalApps.usesSoftware(app) ? 'Turn On Graphics Acceleration' : 'Turn Off Graphics Acceleration'}</MenuItem>}
            <MenuItem onClick={() => void addToSteam(externalApps.launch(app.id))}>Add to Steam</MenuItem>
            <div className={gamepadContextMenuClasses.ContextMenuSeparator} />
            <MenuItem onClick={() => setTimeout(() => more?.(), 100)}>Browser Options</MenuItem>
        </Menu>
    )
}

/** Everything installed on this device, opened without adding it to the Steam library */
export const AppsPage: VFC<{ tabHandler: BrowserTabHandler, footer: any, onLeave: () => void }> = ({ tabHandler, footer, onLeave }) => {
    const [apps, setApps] = useState(externalApps.lastList)
    // The search box comes a moment later. Steam selects the first thing there is, and that should be an app.
    const [settled, setSettled] = useState(false)
    const [error, setError] = useState('')
    const [query, setQuery] = useState('')
    const [, refresh] = useState(0)
    const redraw = () => refresh(count => count + 1)
    const page = useRef<HTMLDivElement>(null)
    useEffect(() => {
        let here = true
        const update = () => { if (here) redraw() }
        externalApps.all().then(apps => {
            if (!here) return
            setApps(apps)
            void externalApps.loadIcons([...favorites(), ...apps.map(({ id }) => id)].filter((id, i, all) => all.indexOf(id) === i), update)
        }, e => here && setError(e.message))
        return () => { here = false }
    }, [])
    const ready = !!apps
    useEffect(() => {
        if (!ready) return
        const select = setTimeout(() => focusElement(page.current?.querySelector('.nb-app') as HTMLElement | null), 40)
        const settle = setTimeout(() => setSettled(true), 180)
        return () => { clearTimeout(select); clearTimeout(settle) }
    }, [ready])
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
            <div style={{ minHeight: 50 }}>{(settled || !!error) && <Focusable className='nb-search'>
                <TextField value={query} onChange={evt => setQuery(evt.target.value)}
                    // @ts-ignore
                    placeholder='Search your apps' />
            </Focusable>}</div>
            {error && <div className='nb-detail'>{error}</div>}
            {apps && !groups.length && <div className='nb-detail'>{query ? 'No app matches' : 'No apps found'}</div>}
            {groups.map(({ title, list }) => <div key={title}>
                <div className='nb-title'>{title}</div>
                <Focusable className='nb-apps'>
                    {list.map(app => <DialogButton key={app.id} className='nb-app' onClick={() => void openApp(app)}
                        onMenuButton={() => showContextMenu(<AppMenu app={app} redraw={redraw} more={footer.onMenuButton} />)} onMenuActionDescription='Options'>
                        <div className='nb-icon'>{externalApps.icons.get(app.id) ? <img src={externalApps.icons.get(app.id)!} style={{ width: 40, height: 40, objectFit: 'contain' }} /> :
                            <FaWindowMaximize style={{ width: 40, opacity: externalApps.icons.has(app.id) ? .5 : .15 }} />}</div>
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
