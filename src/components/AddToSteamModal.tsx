import { ConfirmModal, DropdownItem, TextField, showModal, sleep } from 'decky-frontend-lib'
import { VFC, useEffect, useState } from 'react'
import { files } from '../classes/Files'
import { note } from '../lib/diagnostics'
import { useMenuHold } from '../lib/menuHold'
import { toaster } from '../lib/toaster'

interface Launch { name: string, exe: string, folder: string, options: string, windows: boolean }
interface Tool { id: string, label: string }

const steam = () => (window as any).SteamClient
const overview = (id: number) => (window as any).appStore?.GetAppOverviewByAppID(id)

/** The Proton versions Steam knows */
async function protonVersions(): Promise<Tool[]> {
    try {
        const raw = await steam().Settings.GetGlobalCompatTools()
        return (Array.isArray(raw) ? raw : raw?.tools ?? []).filter((tool: any) => !tool.is_incompatible)
            .map((tool: any) => ({ id: String(tool.strToolName ?? tool.strName ?? tool.name ?? ''), label: String(tool.strDisplayName || tool.display_name || tool.strToolName || '') }))
            .filter((tool: Tool) => tool.id)
    } catch { return [] }
}

async function add({ exe, folder, options, windows }: Launch, name: string, tool: string, tools: Tool[]) {
    const { Apps } = steam()
    const id = Number(await Apps.AddShortcut(name, exe, '', ''))
    if (!id) throw new Error('Steam did not accept it')
    // Steam sometimes ignores these while it is still adding the shortcut
    for (let i = 0; i < 25 && !(i > 2 && overview(id)?.display_name === name); i++) {
        await sleep(100)
        if (!overview(id)) continue
        Apps.SetShortcutName(id, name)
        Apps.SetShortcutExe(id, exe)
        Apps.SetShortcutStartDir(id, folder)
        if (options) Apps.SetShortcutLaunchOptions(id, options)
    }
    toaster.show('Added to Steam', `${name} is in your library under Non-Steam`)
    if (!windows) return
    if (!tool) {
        // Some systems, such as Armada, choose Proton for new games themselves. Only help where nothing does.
        await sleep(5000)
        const details = (window as any).appDetailsStore?.GetAppDetails?.(id)
        if (details?.strCompatToolName) return
        tool = (tools.find(({ id }) => id === 'proton_experimental') ?? tools.find(({ id, label }) => /proton/i.test(id + label)))?.id ?? ''
    }
    if (tool) await Apps.SpecifyCompatTool?.(id, tool)
}

const AddToSteamModal: VFC<{ launch: Launch, closeModal?: () => void }> = ({ launch, closeModal }) => {
    useMenuHold()
    const [name, setName] = useState(launch.name)
    const [tool, setTool] = useState('')
    const [tools, setTools] = useState<Tool[]>([])
    useEffect(() => { if (launch.windows) void protonVersions().then(setTools) }, [])
    return (
        <ConfirmModal strTitle='Add to Steam' strOKButtonText='Add' bOKDisabled={!name.trim()} closeModal={closeModal} onCancel={closeModal} onOK={() => {
            closeModal?.()
            const title = name.trim()
            add(launch, title, tool, tools).catch(e => { note(`add to Steam: ${e}`); toaster.show('Could not add it', e.message) })
        }}>
            <TextField label='Name' value={name} onChange={evt => setName(evt.target.value)} />
            {!!tools.length && <div style={{ marginTop: 16 }}>
                <DropdownItem label='Proton version' bottomSeparator='none' selectedOption={tool} onChange={({ data }) => setTool(data)}
                    rgOptions={[{ data: '', label: 'Automatic' }, ...tools.map(({ id, label }) => ({ data: id, label }))]} />
            </div>}
        </ConfirmModal>
    )
}

export async function addToSteam(program: string | Promise<Launch>) {
    try { showModal(<AddToSteamModal launch={await (typeof program === 'string' ? files.call<Launch>('launch', { path: program }) : program)} />) } catch (e: any) { toaster.show('Could not add it', e.message) }
}
