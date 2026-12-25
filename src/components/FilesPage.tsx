import { ConfirmModal, DialogButton, Focusable, Menu, MenuItem, TextField, gamepadContextMenuClasses, showContextMenu, showModal } from 'decky-frontend-lib'
import { VFC, useCallback, useEffect, useRef, useState } from 'react'
import { FaCheckSquare, FaFile, FaFileArchive, FaFileAlt, FaFileImage, FaFilePdf, FaFileVideo, FaFolder, FaHdd, FaMusic, FaRegSquare, FaThumbtack } from 'react-icons/fa'
import BrowserTabHandler from '../classes/BrowserTabHandler'
import { TabManager, tabManager } from '../classes/TabManager'
import { FileEntry, FileListing, files, unpacking } from '../classes/Files'
import { host } from '../classes/Host'
import { settingsManager } from '../classes/SettingsManager'
import { DownloadRow, size } from './DownloadRow'
import { focusElement } from '../lib/focus'
import { useMenuHold } from '../lib/menuHold'
import { addToSteam } from './AddToSteamModal'
import { pack, unpack } from './ArchiveModals'
import { addFolderToSteam, installGame } from './InstallGame'
import { openInApp } from './OpenWithModal'
import { toaster } from '../lib/toaster'

const FileIcon: VFC<{ entry: FileEntry }> = ({ entry: { name, folder, archive } }) => {
    const is = (types: string) => new RegExp(`\\.(${types})$`, 'i').test(name)
    if (folder) return <FaFolder color='#66c0f4' />
    if (archive) return <FaFileArchive />
    if (is('png|jpe?g|gif|webp|avif|bmp|svg|ico')) return <FaFileImage />
    if (is('mp4|webm|m4v|mov|mkv|avi')) return <FaFileVideo />
    if (is('mp3|ogg|opus|flac|wav|m4a')) return <FaMusic />
    if (is('pdf')) return <FaFilePdf />
    if (is('txt|log|md|json|xml|csv|ini|cfg|conf|html?')) return <FaFileAlt />
    return <FaFile />
}

const NameModal: VFC<{ title: string, name: string, onSave: (name: string) => void, closeModal?: () => void }> = ({ title, name, onSave, closeModal }) => {
    const [text, setText] = useState(name)
    return (
        <ConfirmModal strTitle={title} strOKButtonText='Save' bOKDisabled={!text.trim() || text === name} closeModal={closeModal} onCancel={closeModal}
            onOK={() => { onSave(text.trim()); closeModal?.() }}>
            <TextField value={text} onChange={evt => setText(evt.target.value)} />
        </ConfirmModal>
    )
}

/** What was cut or copied, kept while moving between folders */
let clipboard: { paths: string[], copy: boolean } | undefined

const baseName = (path: string) => path.split('/').pop()!
const several = (paths: string[]) => paths.length === 1 ? `“${baseName(paths[0])}”` : `${paths.length} Items`

/** One after the other. What fails does not stop the rest. */
async function each(paths: string[], action: (path: string) => Promise<unknown>) {
    const problems: string[] = []
    for (const path of paths) await action(path).catch(e => problems.push(`${baseName(path)}: ${e.message}`))
    if (problems.length) throw new Error(problems.length === 1 ? problems[0] : `${problems.length} of ${paths.length}. ${problems[0]}`)
}

const pinned = () => settingsManager.settings.pinnedFolders ?? []
const pin = (path: string) => settingsManager.setSetting('pinnedFolders', pinned().includes(path) ? pinned().filter(folder => folder !== path) : [...pinned(), path])

type Sort = NonNullable<typeof settingsManager.settings.fileSort>
const sortNames: { [by in Sort['by']]: string } = { auto: 'Automatic', name: 'Name', date: 'Date', size: 'Size', type: 'Type' }
const fileSort = (): Sort => settingsManager.settings.fileSort ?? { by: 'auto', reverse: false }
const arrow = ({ by, reverse }: Sort) => by === 'auto' ? '' : (by === 'name' || by === 'type') === reverse ? ' ↓' : ' ↑'

function sorted(entries: FileEntry[], inDownloads: boolean) {
    const { by, reverse } = fileSort()
    const byName = (a: FileEntry, b: FileEntry) => a.name.localeCompare(b.name, undefined, { numeric: true })
    const type = ({ name }: FileEntry) => /\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? ''
    // Newest first in Downloads, because that is what someone just saved. Names elsewhere.
    const how = by === 'auto' ? inDownloads ? 'date' : 'name' : by
    const compare = { name: byName, date: (a: FileEntry, b: FileEntry) => b.changed - a.changed, size: (a: FileEntry, b: FileEntry) => b.size - a.size,
        type: (a: FileEntry, b: FileEntry) => type(a).localeCompare(type(b)) }[how]
    return [...entries].sort((a, b) => (how === 'date' ? 0 : Number(b.folder) - Number(a.folder)) || (reverse ? -1 : 1) * compare(a, b) || byName(a, b))
}

const SortMenu: VFC<{ onDone: () => void }> = ({ onDone }) => {
    useMenuHold()
    const now = fileSort()
    return (
        <Menu label='Sort By'>
            {(Object.keys(sortNames) as Sort['by'][]).map(by => <MenuItem key={by} onClick={() => {
                // The same one again turns the order around
                settingsManager.setSetting('fileSort', { by, reverse: by === now.by && by !== 'auto' && !now.reverse })
                onDone()
            }}>{`${by === now.by ? '✓ ' : ''}${sortNames[by]}${by === now.by ? arrow(now) : ''}`}</MenuItem>)}
        </Menu>
    )
}

const PinMenu: VFC<{ path: string, onDone: () => void }> = ({ path, onDone }) => {
    useMenuHold()
    const move = (by: number) => {
        const folders = [...pinned()]
        const at = folders.indexOf(path)
        folders.splice(at + by, 0, ...folders.splice(at, 1))
        settingsManager.setSetting('pinnedFolders', folders)
        onDone()
    }
    const at = pinned().indexOf(path)
    return (
        <Menu label={baseName(path)}>
            {at > 0 && <MenuItem onClick={() => move(-1)}>Move Left</MenuItem>}
            {at < pinned().length - 1 && <MenuItem onClick={() => move(1)}>Move Right</MenuItem>}
            <MenuItem onClick={() => { pin(path); onDone() }}>Unpin</MenuItem>
        </Menu>
    )
}

interface FileMenuProps {
    folder: string
    entry?: FileEntry
    open: () => void
    run: (action: Promise<unknown>, done?: string) => void
    toggleHidden: () => void
    hidden: boolean
    more?: () => void
    sort: () => void
    select: (names?: string[]) => void
    redraw: () => void
    /** Several files were chosen, and the menu is about all of them */
    chosen?: string[]
    /** The top folders have a button already */
    places: string[]
}

const FileMenu: VFC<FileMenuProps> = ({ folder, entry, open, run, toggleHidden, hidden, more, sort, select, redraw, chosen, places }) => {
    useMenuHold()
    const path = entry && `${folder}/${entry.name}`
    const separator = <div className={gamepadContextMenuClasses.ContextMenuSeparator} />
    if (chosen) {
        const paths = chosen.map(name => `${folder}/${name}`)
        const done = (action: Promise<unknown>, message?: string) => { select(undefined); run(action, message) }
        return (
            <Menu label={paths.length ? `${paths.length} Selected` : 'Nothing Selected'}>
                {!!paths.length && <>
                    <MenuItem onClick={() => { clipboard = { paths, copy: false }; done(Promise.resolve()) }}>Cut</MenuItem>
                    <MenuItem onClick={() => { clipboard = { paths, copy: true }; done(Promise.resolve()) }}>Copy</MenuItem>
                    <MenuItem onClick={() => pack(paths, () => select(undefined))}>Compress</MenuItem>
                    <MenuItem onClick={() => done(each(paths, path => files.call('remove', { path })), 'Moved to Trash')}>Delete</MenuItem>
                    {/* @ts-ignore */}
                    <MenuItem className={gamepadContextMenuClasses.Destructive} onClick={() => showModal(
                        <ConfirmModal strTitle='Delete Permanently?' strDescription={`${several(paths)} will be gone for good.`} strOKButtonText='Delete'
                            onOK={() => done(each(paths, path => files.call('remove', { path, forever: true })))} />)}>Delete Permanently</MenuItem>
                    {separator}
                </>}
                <MenuItem onClick={() => select(['*'])}>Select All</MenuItem>
                <MenuItem onClick={() => select(undefined)}>Stop Selecting</MenuItem>
            </Menu>
        )
    }
    const canPin = entry?.folder ? path! : !entry && !places.includes(folder) ? folder : undefined
    return (
        <Menu label={entry?.name ?? 'Folder'}>
            {entry && (entry.folder || entry.opens) && <MenuItem onClick={open}>Open</MenuItem>}
            {entry?.edits && <MenuItem onClick={() => void tabManager.openTool('edit', path!)}>Edit</MenuItem>}
            {entry && !entry.folder && <MenuItem onClick={() => void openInApp(path!, { file: true })}>Open With…</MenuItem>}
            {entry?.archive && <MenuItem onClick={() => void unpack(path!)}>Unpack Here</MenuItem>}
            {entry?.runs && <MenuItem onClick={() => void addToSteam(path!)}>Add to Steam</MenuItem>}
            {entry?.runs && /\.exe$/i.test(entry.name) && <MenuItem onClick={() => void installGame(path!)}>Run as Installer</MenuItem>}
            {entry?.folder && <MenuItem onClick={() => void addFolderToSteam(path!)}>Add Game to Steam</MenuItem>}
            {entry && <MenuItem onClick={() => showModal(<NameModal title='Rename' name={entry.name} onSave={name => run(files.call('rename', { path, name }))} />)}>Rename</MenuItem>}
            {entry && <MenuItem onClick={() => { clipboard = { paths: [path!], copy: false }; run(Promise.resolve()) }}>Cut</MenuItem>}
            {entry && <MenuItem onClick={() => { clipboard = { paths: [path!], copy: true }; run(Promise.resolve()) }}>Copy</MenuItem>}
            {entry && !entry.archive && <MenuItem onClick={() => pack([path!])}>Compress</MenuItem>}
            {entry && <MenuItem onClick={() => select([entry.name])}>Select</MenuItem>}
            {canPin && <MenuItem onClick={() => { pin(canPin); redraw() }}>{pinned().includes(canPin) ? 'Unpin from Top' : entry ? 'Pin to Top' : 'Pin This Folder to Top'}</MenuItem>}
            {entry && separator}
            {clipboard && <MenuItem onClick={() => {
                const { paths, copy } = clipboard!
                if (!copy) clipboard = undefined
                run(each(paths, path => files.call('place', { path, folder, copy })))
            }}>{`Paste ${several(clipboard.paths)} Here`}</MenuItem>}
            <MenuItem onClick={() => showModal(<NameModal title='New Folder' name='' onSave={name => run(files.call('create', { path: folder, name }))} />)}>New Folder</MenuItem>
            <MenuItem onClick={() => showModal(<NameModal title='New Text File' name='' onSave={name => run(files.call<string>('create_text', { path: folder, name: /\.\w+$/.test(name) ? name : `${name}.txt` }).then(path => tabManager.openTool('edit', path)))} />)}>New Text File</MenuItem>
            <MenuItem onClick={() => void tabManager.openTool('terminal', folder)}>Open Terminal Here</MenuItem>
            <MenuItem onClick={() => setTimeout(sort, 100)}>Sort By…</MenuItem>
            <MenuItem onClick={toggleHidden}>{hidden ? 'Hide Hidden Files' : 'Show Hidden Files'}</MenuItem>
            {entry && separator}
            {entry && <MenuItem onClick={() => run(files.call('remove', { path }), 'Moved to Trash')}>Delete</MenuItem>}
            {/* @ts-ignore */}
            {entry && <MenuItem className={gamepadContextMenuClasses.Destructive} onClick={() => showModal(
                <ConfirmModal strTitle='Delete Permanently?' strDescription={`“${entry.name}” will be gone for good.`} strOKButtonText='Delete'
                    onOK={() => run(files.call('remove', { path, forever: true }))} />)}>Delete Permanently</MenuItem>}
            {separator}
            <MenuItem onClick={() => setTimeout(() => more?.(), 100)}>Browser Options</MenuItem>
        </Menu>
    )
}

/** Downloads, and the rest of the user's files */
export const FilesPage: VFC<{ tabManager: TabManager, tabHandler: BrowserTabHandler, footer: any, start: string, onFolder: (folder: string) => void, onLeave: () => void }> = ({ tabManager, tabHandler, footer, start, onFolder, onLeave }) => {
    const [listing, setListing] = useState<FileListing>()
    const [error, setError] = useState('')
    const [hidden, setHidden] = useState(false)
    const [busy, setBusy] = useState(false)
    const [, refresh] = useState(0)
    const places = listing?.places ?? []
    // Names of the chosen files, while choosing several
    const [chosen, setChosen] = useState<string[]>()
    const at = useRef(start)
    const mounted = useRef(true)

    const load = useCallback(async (path: string, showHidden = hidden) => {
        try {
            const next = await files.call<FileListing>('list', { path, hidden: showHidden })
            if (!mounted.current) return
            if (at.current !== next.path) setChosen(undefined)
            at.current = next.path
            onFolder(next.path)
            setListing(next)
            setError('')
        } catch (e: any) { if (mounted.current) setError(e.message) }
    }, [hidden])

    useEffect(() => { void load(start); return () => { mounted.current = false } }, [])
    useEffect(() => host.listen(({ t, state }) => {
        if (t !== 'download') return
        refresh(count => count + 1)
        if (state === 'done') void load(at.current)
    }), [load])

    useEffect(() => {
        let busy = !!unpacking.entry
        return unpacking.listen(() => {
            refresh(count => count + 1)
            if (busy !== !!unpacking.entry) { busy = !busy; void load(at.current) }
        })
    }, [load])

    const run = async (action: Promise<unknown>, done?: string) => {
        setBusy(true)
        try { await action; if (done) toaster.show(done, '') } catch (e: any) { toaster.show('That did not work', e.message) }
        if (!mounted.current) return
        setBusy(false)
        void load(at.current)
    }
    const toggle = (name: string) => setChosen(names => names?.includes(name) ? names.filter(other => other !== name) : [...names ?? [], name])
    const open = async (entry: FileEntry) => {
        if (chosen) return toggle(entry.name)
        const path = `${listing!.path}/${entry.name}`
        if (entry.folder) return load(path)
        if (entry.edits && !entry.opens && !entry.runs) return void tabManager.openTool('edit', path)
        if (entry.archive || entry.runs) return showMenu(entry)
        if (!entry.opens) return void openInApp(path, { file: true, direct: true })
        try { void tabManager.createTab(await files.call<string>('share', { path }), undefined, tabManager.activeTab) } catch (e: any) { toaster.show('Could not open it', e.message) }
    }
    const showSort = () => showContextMenu(<SortMenu onDone={() => refresh(count => count + 1)} />)
    const showMenu = (entry?: FileEntry) => showContextMenu(<FileMenu folder={listing!.path} entry={entry} open={() => void open(entry!)} run={run} hidden={hidden} more={footer.onMenuButton} sort={showSort}
        select={names => setChosen(names?.[0] === '*' ? listing!.entries.map(({ name }) => name) : names)} redraw={() => refresh(count => count + 1)} chosen={chosen} places={places.map(({ path }) => path)}
        toggleHidden={() => { setHidden(!hidden); void load(at.current, !hidden) }} />)

    // Up through the folders, and out from the top
    const up = () => chosen ? setChosen(undefined) : listing?.parent && listing.path !== tabHandler.filesTop ? void load(listing.parent) : onLeave()
    // B comes here even when Steam has selected something in its top bar
    useEffect(() => { tabHandler.homeBack = up; return () => { tabHandler.homeBack = undefined } })

    // Start at the first file, or at the folder this came out of
    const cameFrom = useRef('')
    const list = useRef<HTMLDivElement>(null)
    useEffect(() => {
        if (!listing) return
        const before = cameFrom.current
        cameFrom.current = listing.path
        const timer = setTimeout(() => {
            const rows = [...list.current?.querySelectorAll<HTMLElement>('.nb-file') ?? []]
            const name = before.startsWith(listing.path + '/') ? before.slice(listing.path.length + 1).split('/')[0] : ''
            focusElement(rows.find(row => name && row.querySelector('.nb-name')?.textContent === name) ?? rows[0])
        }, 30)
        return () => clearTimeout(timer)
    }, [listing?.path])

    if (!listing) return error ? <Focusable className='nb-home' {...footer} onCancelButton={onLeave}><DialogButton onClick={onLeave}>{error}</DialogButton></Focusable> : <Focusable className='nb-home' {...footer} onCancelButton={onLeave}>{null}</Focusable>
    const inDownloads = listing.path === places[0].path
    const goToPin = async (path: string) => {
        await load(path)
        if (at.current === places[1].path && path !== at.current) toaster.show('That folder is not there', 'It was moved or deleted, or its drive is not connected')
    }
    const chosenSize = chosen ? listing.entries.reduce((total, { name, folder, size }) => total + (chosen.includes(name) && !folder ? size : 0), 0) : 0
    const entries = sorted(listing.entries, inDownloads)
    const unfinished = host.downloads.filter(({ state }) => state !== 'done')

    return (
        <Focusable className='nb-home' {...footer} onCancelButton={up} onCancelActionDescription={chosen ? 'Stop Selecting' : 'Back'}>
            <Focusable className='nb-places'>
                {places.map(({ name, path }) => <DialogButton key={path} className={path === listing.path ? 'nb-current' : ''} onClick={() => load(path)}>
                    {name !== 'Downloads' && name !== 'Home' && <FaHdd style={{ marginRight: 8 }} />}{name}
                </DialogButton>)}
                {pinned().filter(path => !places.some(place => place.path === path)).map(path => <DialogButton key={path} className={path === listing.path ? 'nb-current' : ''} onClick={() => goToPin(path)}
                    onMenuButton={() => showContextMenu(<PinMenu path={path} onDone={() => refresh(count => count + 1)} />)} onMenuActionDescription='Options'>
                    <FaThumbtack style={{ marginRight: 8 }} />{baseName(path)}
                </DialogButton>)}
                <div className='nb-free'>{size(listing.free)} free</div>
                <DialogButton onClick={showSort}>{`Sort: ${sortNames[fileSort().by]}${arrow(fileSort())}`}</DialogButton>
            </Focusable>
            {unpacking.entry && <DownloadRow entry={unpacking.entry} activeTab='' onChange={() => { }} onCancel={() => unpacking.cancel()} />}
            {inDownloads && unfinished.map(entry => <DownloadRow key={entry.id} entry={entry} activeTab={tabManager.activeTab} onChange={() => refresh(count => count + 1)} />)}
            <div className='nb-title nb-path'>{inDownloads ? 'Downloads' : listing.path.split('/').slice(-3).join(' / ')}{chosen ? ` · ${chosen.length} selected${chosenSize ? `, ${size(chosenSize)}` : ''}` : ''}{busy ? ' · Working…' : ''}</div>
            {error && <div className='nb-detail'>{error}</div>}
            <Focusable className='nb-files' ref={list} key={listing.path}>
                {entries.map(entry => (
                    <DialogButton key={listing.path + entry.name} className={`nb-file${chosen?.includes(entry.name) ? ' nb-chosen' : ''}`} onClick={() => void open(entry)} onOKActionDescription={chosen ? chosen.includes(entry.name) ? 'Deselect' : 'Select' : undefined}
                        onMenuButton={() => showMenu(entry)} onMenuActionDescription='Options'>
                        {chosen && <div className='nb-icon'>{chosen.includes(entry.name) ? <FaCheckSquare color='#1a9fff' /> : <FaRegSquare />}</div>}
                        <div className='nb-icon'><FileIcon entry={entry} /></div>
                        <div className='nb-text'><div className='nb-name'>{entry.name}</div></div>
                        <div className='nb-detail'>{entry.folder ? '' : size(entry.size)}</div>
                        <div className='nb-detail nb-date'>{entry.changed ? new Date(entry.changed * 1000).toLocaleDateString() : ''}</div>
                    </DialogButton>
                ))}
                {!entries.length && <DialogButton className='nb-file' onClick={() => showMenu()} onMenuButton={() => showMenu()} onMenuActionDescription='Options'>
                    <div className='nb-text nb-detail'>{inDownloads ? 'Nothing here yet. Files you download will show up here.' : 'This folder is empty.'}</div>
                </DialogButton>}
            </Focusable>
        </Focusable>
    )
}
