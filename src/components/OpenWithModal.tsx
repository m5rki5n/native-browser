import { DialogButton, Focusable, ModalRoot, ToggleField, showModal } from 'decky-frontend-lib'
import { VFC, useState } from 'react'
import { AppChoice, AppChoices, externalApps } from '../classes/ExternalApps'
import { settingsManager } from '../classes/SettingsManager'
import { useMenuHold } from '../lib/menuHold'
import { toaster } from '../lib/toaster'

/** What a kind of link or file is called for people */
export const kindName = (kind: string) => kind.startsWith('x-scheme-handler/') ? `${kind.slice(17)} links` : `${kind} files`

/** What the link is about, as far as it says */
function describe(target: string, file: boolean) {
    if (file) return target.split('/').pop() ?? target
    try {
        const name = /^magnet:/i.test(target) && new URLSearchParams(target.slice(target.indexOf('?') + 1)).get('dn')
        if (name) return name
    } catch { }
    return target.length > 120 ? target.slice(0, 120) + '…' : target
}

interface OpenWithProps {
    target: string
    file: boolean
    from?: string
    choices: AppChoices
    closeModal?: () => void
}

const OpenWithModal: VFC<OpenWithProps> = ({ target, file, from, choices: { kind, apps, others }, closeModal }) => {
    useMenuHold()
    const [always, setAlways] = useState(false)
    const [all, setAll] = useState(!apps.length)
    const choose = (app: AppChoice) => {
        closeModal?.()
        if (always) settingsManager.setSetting('openWith', { ...settingsManager.settings.openWith, [kind]: app })
        void start(app, target, file)
    }
    const shown = all ? [...apps, ...others] : apps
    return (
        <ModalRoot closeModal={closeModal} onCancel={closeModal}>
            <div style={{ fontSize: 22, fontWeight: 700 }}>{file ? 'Open With' : 'Open in an App?'}</div>
            <div style={{ margin: '6px 0 14px', opacity: .75, wordBreak: 'break-word' }}>
                {from && <div>{from} wants to open this link:</div>}
                {describe(target, file)}
            </div>
            <Focusable style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: '45vh', overflowY: 'auto', padding: 2 }}>
                {shown.map(app => <DialogButton key={app.id} style={{ flex: 'none' }} onClick={() => choose(app)}>{app.name}</DialogButton>)}
                {!all && !!others.length && <DialogButton style={{ flex: 'none', opacity: .8 }} onClick={() => setAll(true)}>Other Apps…</DialogButton>}
            </Focusable>
            <div style={{ margin: '16px 0' }}>
                <ToggleField label={`Always use the app I choose for ${kindName(kind)}`} checked={always} onChange={setAlways} bottomSeparator='none' />
            </div>
            <DialogButton onClick={closeModal}>Cancel</DialogButton>
        </ModalRoot>
    )
}

async function start(app: AppChoice, target: string, file: boolean) {
    toaster.show(`Opening ${app.name}`, describe(target, file))
    try { await externalApps.open(app, target, file) } catch (e: any) { toaster.show(`Could not open ${app.name}`, e.message) }
}

/** Opens a link or file in one of the installed apps, asking first unless the user chose an app for good */
export async function openInApp(target: string, { file = false, from, direct = false }: { file?: boolean, from?: string, direct?: boolean } = {}) {
    try {
        const choices = await externalApps.choices(target, file)
        const usual = settingsManager.settings.openWith?.[choices.kind]
        const known = usual && [...choices.apps, ...choices.others].find(({ id }) => id === usual.id)
        if (known && direct) return await start(known, target, file)
        if (!choices.apps.length && !choices.others.length) {
            toaster.show('No app for this', `None of your apps can open ${kindName(choices.kind)}`)
            return
        }
        showModal(<OpenWithModal target={target} file={file} from={from} choices={choices} />)
    } catch (e: any) { toaster.show('Could not open it', e.message) }
}
