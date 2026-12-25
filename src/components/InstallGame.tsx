import { DialogButton, Focusable, ModalRoot, showModal } from 'decky-frontend-lib'
import { VFC, useState } from 'react'
import { Program, files, storage } from '../classes/Files'
import { note } from '../lib/diagnostics'
import { useMenuHold } from '../lib/menuHold'
import { toaster } from '../lib/toaster'
import { AddToSteamModal, Launch, addShortcut, addToSteam, setShortcut } from './AddToSteamModal'
import { size } from './DownloadRow'

const steam = () => (window as any).SteamClient
const overview = (id: number) => (window as any).appStore?.GetAppOverviewByAppID(id)
const pretty = (name: string) => name.replace(/[_\s]+/g, ' ').trim()

interface ChooseProps {
    title: string
    text: string
    programs: Program[]
    onChoose: (program: Program) => void
    extra?: { label: string, run: () => void }[]
    closeModal?: () => void
}

/** Which of the programs is the game */
const ChooseProgram: VFC<ChooseProps> = ({ title, text, programs, onChoose, extra = [], closeModal }) => {
    useMenuHold()
    const likely = programs.filter(({ likely }) => likely)
    const [all, setAll] = useState(!likely.length)
    return (
        <ModalRoot closeModal={closeModal} onCancel={closeModal}>
            <div style={{ fontSize: 22, fontWeight: 700 }}>{title}</div>
            <div style={{ margin: '6px 0 14px', opacity: .75 }}>{text}</div>
            <Focusable style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: '48vh', overflowY: 'auto', padding: 2 }}>
                {(all ? programs : likely).map(program => <DialogButton key={program.path} style={{ flex: 'none', display: 'flex', gap: 16, textAlign: 'left' }} onClick={() => { closeModal?.(); onChoose(program) }}>
                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{program.name}</span>
                    <span style={{ flex: 'none', opacity: .6 }}>{size(program.size)}</span>
                </DialogButton>)}
                {!all && likely.length < programs.length && <DialogButton style={{ flex: 'none', opacity: .8 }} onClick={() => setAll(true)}>Show All ({programs.length})</DialogButton>}
            </Focusable>
            <Focusable style={{ display: 'flex', gap: 8, marginTop: 16 }}>
                {[...extra, { label: 'Cancel', run: () => { } }].slice(extra.length ? 0 : -1, extra.length || undefined).map(({ label, run }) => <DialogButton key={label} onClick={() => { closeModal?.(); run() }}>{label}</DialogButton>)}
            </Focusable>
        </ModalRoot>
    )
}

/** Finds the game in a folder and adds it, with the folder's name */
export async function addFolderToSteam(folder: string) {
    try {
        const programs = await storage<Program[]>('programs', { path: folder })
        const name = pretty(folder.split('/').pop()!)
        const likely = programs.filter(({ likely }) => likely)
        if (!programs.length) toaster.show('No program found', `There is nothing to start in ${name}`)
        else if (likely.length === 1) void addToSteam(likely[0].path, name)
        else showModal(<ChooseProgram title='Which One Starts the Game?' text='The most likely one comes first.' programs={programs} onChoose={({ path }) => void addToSteam(path, name)} />)
    } catch (e: any) { toaster.show('Could not look for games', e.message) }
}

/** Runs a shortcut and waits until it is closed again */
const runToTheEnd = (id: number) => new Promise<void>((resolve, reject) => {
    let started = false
    const watch = steam().GameSessions.RegisterForAppLifetimeNotifications(({ unAppID, bRunning }: any) => {
        if (unAppID >>> 0 !== id >>> 0) return
        if (bRunning) { started = true; clearTimeout(timer) } else if (started) { watch.unregister(); resolve() }
    })
    // Setting up Proton for the first time takes a while
    const timer = setTimeout(() => { watch.unregister(); reject(new Error('It did not start')) }, 120000)
    steam().Apps.RunGame(overview(id)?.m_gameid ?? overview(id)?.gameid, '', -1, 100)
})

/**
 * Runs an installer, then turns the same shortcut into the game. It keeps its prefix that way, with everything the
 * installer put there.
 */
export async function installGame(path: string) {
    let launch: Launch
    try { launch = await files.call<Launch>('launch', { path }) } catch (e: any) { toaster.show('Could not run it', e.message); return }
    const guess = pretty(launch.name.replace(/[-_ ]*(setup|install(er)?|x64|x86|win(32|64)?|v?\d+(\.\d+)+.*)\b/gi, ' ')) || launch.name
    showModal(<AddToSteamModal launch={{ ...launch, name: guess }} title='Run as Installer' button='Start' text='When the installer is done, close it. You can then choose what it installed.'
        onAdd={async (name, tool, tools) => {
            let id = 0
            const remove = () => { steam().Apps.RemoveShortcut(id); toaster.show('Removed from Steam', name) }
            try {
                toaster.show('Preparing', name)
                const added = await addShortcut(launch, `${name} (Installer)`, tool, tools)
                id = added.id
                await added.ready
                await runToTheEnd(id)
            } catch (e: any) {
                note(`installer: ${e}`)
                if (id) steam().Apps.RemoveShortcut(id)
                toaster.show('Could not run the installer', e.message)
                return
            }
            const choose = async () => {
                const programs = await storage<Program[]>('installed', { app_id: String(id) }).catch((): Program[] => [])
                const use = async (program: Program) => {
                    try {
                        await setShortcut(id, await files.call<Launch>('launch', { path: program.path }), name)
                        toaster.show('Ready to play', `${name} is in your library under Non-Steam`)
                    } catch (e: any) { toaster.show('Could not finish it', e.message) }
                }
                showModal(<ChooseProgram title={programs.length ? 'Which One Is the Game?' : 'Nothing New Found'} programs={programs} onChoose={use}
                    text={programs.length ? 'It takes the place of the installer in your library.' : 'The installer may have been cancelled, or it put the game elsewhere. You can run it again from your library.'}
                    extra={[{ label: 'Run Installer Again', run: () => { runToTheEnd(id).then(choose, e => toaster.show('Could not run it', e.message)) } }, { label: 'Remove from Steam', run: remove }, { label: 'Leave It', run: () => { } }]} />)
            }
            await choose()
        }} />)
}
