import { ConfirmModal, DialogButton, Focusable, Menu, MenuItem, TextField, gamepadContextMenuClasses, showContextMenu, showModal } from 'decky-frontend-lib'
import { VFC, useCallback, useEffect, useRef, useState } from 'react'
import { FaFile, FaFileArchive, FaFileAlt, FaFileImage, FaFilePdf, FaFileVideo, FaFolder, FaHdd, FaMusic } from 'react-icons/fa'
import BrowserTabHandler from '../classes/BrowserTabHandler'
import { TabManager } from '../classes/TabManager'
import { FileEntry, FileListing, files, unpacking } from '../classes/Files'
import { host } from '../classes/Host'
import { DownloadRow, size } from './DownloadRow'
import { focusElement } from '../lib/focus'
import { useMenuHold } from '../lib/menuHold'
import { addToSteam } from './AddToSteamModal'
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
let clipboard: { path: string, name: string, copy: boolean } | undefined

interface FileMenuProps {
    folder: string
    entry?: FileEntry
    open: () => void
    run: (action: Promise<unknown>, done?: string) => void
    toggleHidden: () => void
    hidden: boolean
    more?: () => void
}

const FileMenu: VFC<FileMenuProps> = ({ folder, entry, open, run, toggleHidden, hidden, more }) => {
    useMenuHold()
    const path = entry && `${folder}/${entry.name}`
    const separator = <div className={gamepadContextMenuClasses.ContextMenuSeparator} />
    return (
        <Menu label={entry?.name ?? 'Folder'}>
            {entry && (entry.folder || entry.opens) && <MenuItem onClick={open}>Open</MenuItem>}
            {entry && !entry.folder && <MenuItem onClick={() => void openInApp(path!, { file: true })}>Open With…</MenuItem>}
            {entry?.archive && <MenuItem onClick={() => void unpacking.start(path!)}>Unpack Here</MenuItem>}
            {entry?.runs && <MenuItem onClick={() => void addToSteam(path!)}>Add to Steam</MenuItem>}
            {entry && <MenuItem onClick={() => showModal(<NameModal title='Rename' name={entry.name} onSave={name => run(files.call('rename', { path, name }))} />)}>Rename</MenuItem>}
            {entry && <MenuItem onClick={() => { clipboard = { path: path!, name: entry.name, copy: false }; run(Promise.resolve()) }}>Cut</MenuItem>}
            {entry && <MenuItem onClick={() => { clipboard = { path: path!, name: entry.name, copy: true }; run(Promise.resolve()) }}>Copy</MenuItem>}
            {entry && separator}
            {clipboard && <MenuItem onClick={() => {
                const { path, copy } = clipboard!
                if (!copy) clipboard = undefined
                run(files.call('place', { path, folder, copy }))
            }}>{`Paste “${clipboard.name}” Here`}</MenuItem>}
            <MenuItem onClick={() => showModal(<NameModal title='New Folder' name='' onSave={name => run(files.call('create', { path: folder, name }))} />)}>New Folder</MenuItem>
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
    const at = useRef(start)
    const mounted = useRef(true)

    const load = useCallback(async (path: string, showHidden = hidden) => {
        try {
            const next = await files.call<FileListing>('list', { path, hidden: showHidden })
            if (!mounted.current) return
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
    const open = async (entry: FileEntry) => {
        const path = `${listing!.path}/${entry.name}`
        if (entry.folder) return load(path)
        if (entry.archive || entry.runs) return showMenu(entry)
        if (!entry.opens) return void openInApp(path, { file: true, direct: true })
        try { void tabManager.createTab(await files.call<string>('share', { path }), undefined, tabManager.activeTab) } catch (e: any) { toaster.show('Could not open it', e.message) }
    }
    const showMenu = (entry?: FileEntry) => showContextMenu(<FileMenu folder={listing!.path} entry={entry} open={() => void open(entry!)} run={run} hidden={hidden} more={footer.onMenuButton}
        toggleHidden={() => { setHidden(!hidden); void load(at.current, !hidden) }} />)

    // Up through the folders, and out from the top
    const up = () => listing?.parent ? void load(listing.parent) : onLeave()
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
    const inDownloads = listing.path === listing.places[0].path
    // Newest first in Downloads, because that is what someone just saved. Names elsewhere.
    const entries = [...listing.entries].sort((a, b) => inDownloads ? b.changed - a.changed : Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name, undefined, { numeric: true }))
    const unfinished = host.downloads.filter(({ state }) => state !== 'done')

    return (
        <Focusable className='nb-home' {...footer} onCancelButton={up} onCancelActionDescription='Back'>
            <Focusable className='nb-places'>
                {listing.places.map(({ name, path }) => <DialogButton key={path} className={path === listing.path ? 'nb-current' : ''} onClick={() => load(path)}>
                    {name !== 'Downloads' && name !== 'Home' && <FaHdd style={{ marginRight: 8 }} />}{name}
                </DialogButton>)}
                <div className='nb-free'>{size(listing.free)} free</div>
            </Focusable>
            {unpacking.entry && <DownloadRow entry={unpacking.entry} activeTab='' onChange={() => { }} onCancel={() => unpacking.cancel()} />}
            {inDownloads && unfinished.map(entry => <DownloadRow key={entry.id} entry={entry} activeTab={tabManager.activeTab} onChange={() => refresh(count => count + 1)} />)}
            <div className='nb-title nb-path'>{inDownloads ? 'Downloads' : listing.path.split('/').slice(-3).join(' / ')}{busy ? ' · Working…' : ''}</div>
            {error && <div className='nb-detail'>{error}</div>}
            <Focusable className='nb-files' ref={list} key={listing.path}>
                {entries.map(entry => (
                    <DialogButton key={listing.path + entry.name} className='nb-file' onClick={() => void open(entry)}
                        onMenuButton={() => showMenu(entry)} onMenuActionDescription='Options'>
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
