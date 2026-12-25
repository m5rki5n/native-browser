import { ConfirmModal, DialogButton, Focusable, TextField, showModal } from 'decky-frontend-lib'
import { VFC, useEffect, useRef, useState } from 'react'
import { FaCheck, FaTimes, FaWindowMaximize } from 'react-icons/fa'
import BrowserTabHandler from '../classes/BrowserTabHandler'
import { externalApps } from '../classes/ExternalApps'
import { StoreApp, StoreDetail, StoreList, store } from '../classes/Store'
import { tabManager } from '../classes/TabManager'
import { focusElement } from '../lib/focus'
import { toaster } from '../lib/toaster'

const Icon: VFC<{ id: string, size: number }> = ({ id, size }) => store.icons.get(id) ? <img src={store.icons.get(id)!} style={{ width: size, height: size, objectFit: 'contain' }} />
    : <FaWindowMaximize style={{ width: size, fontSize: size * .55, opacity: store.icons.has(id) ? .5 : .15 }} />

const Bar: VFC<{ percent: number }> = ({ percent }) => <div className='nb-fill'><div style={{ width: `${Math.max(2, percent)}%` }} /></div>

/** Long texts in steps, so that the D-pad can move through them */
function pieces(lines: string[]) {
    const found: string[][] = []
    let length = 0
    for (const line of lines) {
        if (!found.length || length + line.length > 450) { found.push([]); length = 0 }
        found[found.length - 1].push(line)
        length += line.length
    }
    return found
}

/** Everything about one app */
const AppDetail: VFC<{ app: StoreApp, onChange: () => void }> = ({ app, onChange }) => {
    const [detail, setDetail] = useState<StoreDetail>()
    const [installed, setInstalled] = useState(app.installed)
    const [shot, setShot] = useState(0)
    const [error, setError] = useState('')
    useEffect(() => {
        let here = true
        store.detail(app.id).then(detail => { if (here) { setDetail(detail); setInstalled(detail.installed) } }, e => here && setError(e.message))
        return () => { here = false }
    }, [])
    const job = store.job?.id === app.id ? store.job : undefined
    const update = store.updates.some(({ id }) => id === app.id)
    const change = async (action: 'install' | 'remove' | 'update') => {
        if (!await store.run(action, app)) return
        if (action !== 'update') setInstalled(action === 'install')
        onChange()
    }
    const open = async () => {
        toaster.show(app.name, 'Opening…')
        try { await externalApps.open({ id: `${app.id}.desktop`, name: app.name }) } catch (e: any) { toaster.show(app.name, e.message) }
    }
    const shots = detail?.shots ?? []
    return <>
        <Focusable className='nb-about'>
            <Icon id={app.id} size={88} />
            <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 24, fontWeight: 700 }}>{app.name}</div>
                <div className='nb-detail'>{[app.developer, detail?.version && `Version ${detail.version}`, detail?.license].filter(Boolean).join(' · ')}</div>
                <div style={{ marginTop: 6 }}>{app.summary}</div>
            </div>
            <Focusable className='nb-buttons'>
                {job ? <DialogButton onClick={() => store.cancel()}><FaTimes style={{ marginRight: 8 }} />{job.percent}%</DialogButton> :
                    installed ? <>
                        <DialogButton className='nb-main' onClick={() => void open()}>Open</DialogButton>
                        {update && <DialogButton onClick={() => void change('update')}>Update</DialogButton>}
                        <DialogButton onClick={() => showModal(<ConfirmModal strTitle={`Remove ${app.name}?`} strDescription='Its settings stay on this device.' strOKButtonText='Remove' onOK={() => void change('remove')} />)}>Remove</DialogButton>
                    </> : <DialogButton className='nb-main' onClick={() => void change('install')}>Install</DialogButton>}
            </Focusable>
        </Focusable>
        {job && <Bar percent={job.percent} />}
        {error && <div className='nb-detail'>{error}</div>}
        {!!shots.length && <DialogButton className='nb-shot' onClick={() => setShot((shot + 1) % shots.length)} onOKActionDescription={shots.length > 1 ? 'Next Picture' : ' '}>
            <img key={shots[shot]} src={shots[shot]} />
            {shots.length > 1 && <div className='nb-detail'>{shot + 1} of {shots.length}</div>}
        </DialogButton>}
        {detail && pieces(detail.text).map((lines, i) => <Focusable key={i} {...{ focusableIfNoChildren: true } as any} className='nb-story' onActivate={() => { }}>{lines.map((line, i) => <p key={i}>{line}</p>)}</Focusable>)}
        {detail?.home && <DialogButton style={{ width: 'auto', marginTop: 12 }} onClick={() => void tabManager.createTab(detail.home, undefined, tabManager.activeTab)}>Website</DialogButton>}
    </>
}

export const StorePage: VFC<{ tabHandler: BrowserTabHandler, footer: any, onLeave: () => void }> = ({ tabHandler, footer, onLeave }) => {
    const [list, setList] = useState<StoreList>()
    const [category, setCategory] = useState('')
    const [query, setQuery] = useState('')
    const [shown, setShown] = useState<StoreApp>()
    const [busy, setBusy] = useState(true)
    const [error, setError] = useState('')
    const [settled, setSettled] = useState(false)
    const [, refresh] = useState(0)
    const page = useRef<HTMLDivElement>(null)
    const turn = useRef(0)
    const select = (what: string) => setTimeout(() => focusElement(page.current?.querySelector(what) as HTMLElement | null), 40)

    const load = async (more = false) => {
        const mine = ++turn.current
        setBusy(true)
        try {
            const next = await store.browse(query, category, more ? list!.apps.length : 0)
            if (mine !== turn.current) return
            setList(more ? { ...next, apps: [...list!.apps, ...next.apps] } : next)
            setError('')
            void store.loadIcons(next.apps.map(({ id }) => id))
            if (!settled) {
                select('.nb-app')
                setTimeout(() => setSettled(true), 180)
            }
        } catch (e: any) { if (mine === turn.current) { setError(e.message); setSettled(true) } }
        if (mine === turn.current) setBusy(false)
    }
    useEffect(() => {
        const stop = store.listen(() => refresh(count => count + 1))
        void store.checkUpdates()
        return () => { stop(); turn.current = -1 }
    }, [])
    useEffect(() => {
        const timer = setTimeout(() => void load(), query ? 200 : 0)
        return () => clearTimeout(timer)
    }, [query, category])

    const back = useRef(0)
    const show = (app?: StoreApp) => {
        if (app) back.current = list!.apps.indexOf(app)
        setShown(app)
        if (app) select('.nb-buttons button')
        else setTimeout(() => focusElement(page.current?.querySelectorAll<HTMLElement>('.nb-app')[back.current]), 40)
    }
    const up = () => shown ? show() : onLeave()
    useEffect(() => { tabHandler.homeBack = up; return () => { tabHandler.homeBack = undefined } })
    const { job, updates } = store

    return (
        <Focusable className='nb-home' {...footer} ref={page} onCancelButton={up} onCancelActionDescription='Back'>
            <style>{`
                .nb-apps { display: grid; grid-template-columns: repeat(auto-fill, minmax(270px, 1fr)); gap: 10px; }
                .nb-app.DialogButton { display: flex !important; align-items: center; gap: 14px; min-width: 0; width: 100%; height: 72px; padding: 0 14px; text-align: left; }
                .nb-app .nb-icon { width: 44px; justify-content: center; }
                .nb-kinds { display: flex; flex-wrap: wrap; gap: 6px; margin: 4px 0 16px; }
                .nb-kinds button { width: auto !important; min-width: 0 !important; padding: 7px 14px !important; font-size: 13px; }
                .nb-kinds .nb-current:not(.gpfocus) { box-shadow: inset 0 -3px #1a9fff; }
                .nb-about { display: flex; align-items: center; gap: 22px; margin-bottom: 14px; animation: nb-up .22s ease-out; }
                .nb-buttons { display: flex; gap: 8px; flex: none; }
                .nb-buttons button { width: auto !important; min-width: 110px !important; }
                .nb-main:not(.gpfocus) { background: #1a9fff !important; color: #fff !important; }
                .nb-shot.DialogButton { height: auto; padding: 8px; margin: 14px 0; text-align: center; background: #ffffff0f; }
                .nb-shot img { max-width: 100%; height: 40vh; object-fit: contain; animation: nb-in .25s ease-out; }
                .nb-story { max-width: 860px; line-height: 1.5; padding: 4px 8px; }
                .nb-story p { margin: 0 0 10px; }
            `}</style>
            {shown ? <AppDetail key={shown.id} app={shown} onChange={() => {
                setList(list => list && { ...list, apps: list.apps.map(app => app.id === shown.id ? { ...app, installed: !app.installed } : app) })
            }} /> : <>
                <div style={{ minHeight: 50 }}>{settled && <Focusable className='nb-search'>
                    <TextField value={query} onChange={evt => setQuery(evt.target.value)}
                        // @ts-ignore
                        placeholder='Search apps' />
                </Focusable>}</div>
                {settled && <Focusable className='nb-kinds'>
                    {['', 'Installed', ...list?.categories ?? []].map(name => <DialogButton key={name} className={name === category ? 'nb-current' : ''} onClick={() => setCategory(name)}>{name || 'Popular'}</DialogButton>)}
                    {!!updates.length && <DialogButton disabled={!!job} onClick={() => void store.run('update')}>Update All ({updates.length})</DialogButton>}
                </Focusable>}
                {job && <div style={{ marginBottom: 14 }}>
                    <div className='nb-detail'>{{ install: 'Installing', remove: 'Removing', update: 'Updating' }[job.action]} {list?.apps.find(({ id }) => id === job.id)?.name ?? (job.id || 'your apps')} · {job.percent}%</div>
                    <Bar percent={job.percent} />
                </div>}
                {error && <Focusable><DialogButton onClick={() => void load()}>{error}. Try again</DialogButton></Focusable>}
                {!list && busy && <div className='nb-detail'>Loading the list of apps. The first time can take a minute…</div>}
                {list && !list.apps.length && !busy && <div className='nb-detail'>Nothing found</div>}
                <Focusable className='nb-apps' key={category}>
                    {list?.apps.map(app => <DialogButton key={app.id} className='nb-app' onClick={() => show(app)}>
                        <div className='nb-icon'><Icon id={app.id} size={44} /></div>
                        <div className='nb-text' style={{ flex: 1 }}>
                            <div className='nb-name'>{app.name}</div>
                            <div className='nb-detail'>{updates.some(({ id }) => id === app.id) ? 'Update available' : app.summary}</div>
                        </div>
                        {app.installed && <FaCheck style={{ flex: 'none', opacity: .5, fontSize: 12 }} />}
                    </DialogButton>)}
                </Focusable>
                {list?.more && <DialogButton style={{ marginTop: 14 }} disabled={busy} onClick={() => void load(true)}>Show More</DialogButton>}
            </>}
        </Focusable>
    )
}
