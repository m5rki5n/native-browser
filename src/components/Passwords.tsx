import { DialogButton, Focusable, ModalRoot, showModal } from 'decky-frontend-lib'
import { VFC } from 'react'
import { AppChoice, InstalledApp, externalApps } from '../classes/ExternalApps'
import { settingsManager } from '../classes/SettingsManager'
import { tabManager } from '../classes/TabManager'
import { useMenuHold } from '../lib/menuHold'
import { toaster } from '../lib/toaster'

export async function openApp(app: AppChoice) {
    toaster.show(`Opening ${app.name}`, '')
    try { await externalApps.open(app) } catch (e: any) { toaster.show(`Could not open ${app.name}`, e.message) }
}

const managers = /bitwarden|keepassxc|1password|proton\.?pass|enpass|goldwarden|buttercup|authpass|world\.secrets/i
const stores = [/bazaar/i, /org\.kde\.discover/i, /gnome\.software/i, /cosmicstore/i]

const Choice: VFC<{ title: string, text: string, options: { label: string, run: () => void }[], closeModal?: () => void }> = ({ title, text, options, closeModal }) => {
    useMenuHold()
    return (
        <ModalRoot closeModal={closeModal} onCancel={closeModal}>
            <div style={{ fontSize: 22, fontWeight: 700 }}>{title}</div>
            <div style={{ margin: '6px 0 14px', opacity: .75 }}>{text}</div>
            <Focusable style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {[...options, { label: 'Cancel', run: () => { } }].map(({ label, run }) =>
                    <DialogButton key={label} style={{ flex: 'none' }} onClick={() => { closeModal?.(); run() }}>{label}</DialogButton>)}
            </Focusable>
        </ModalRoot>
    )
}

const installed = () => externalApps.all().catch((e): InstalledApp[] => { toaster.show('Could not list the apps', e.message); return [] })

/** The installed app store: Bazaar on Armada, or what the system has */
export async function openAppStore(page = '') {
    const apps = await installed()
    const store = stores.map(name => apps.find(({ id }) => name.test(id))).find(Boolean)
    if (!store) {
        // Its Install buttons still work with any app that takes them
        void tabManager.createTab(`https://flathub.org/${page && `apps/${page}`}`, undefined, tabManager.activeTab)
        return
    }
    try { await externalApps.open(store, page && `appstream:${page}`) } catch (e: any) { toaster.show(`Could not open ${store.name}`, e.message) }
}

/** The user's own password manager. This plugin never sees or keeps a password. */
export async function openPasswords(): Promise<void> {
    const found = (await installed()).filter(({ id, name }) => managers.test(id) || managers.test(name))
    const usual = found.find(({ id }) => id === settingsManager.settings.passwordApp?.id)
    const open = (app: AppChoice) => {
        settingsManager.setSetting('passwordApp', { id: app.id, name: app.name })
        void openApp(app)
    }
    if (usual || found.length === 1) return open(usual ?? found[0])
    if (found.length) return void showModal(<Choice title='Which One?' text='This one opens from now on.' options={found.map(app => ({ label: app.name, run: () => open(app) }))} />)
    showModal(<Choice title='No Password Manager Yet' text='Bitwarden works on this device, and also on the web without installing anything.' options={[
        { label: 'Get Bitwarden', run: () => void openAppStore('com.bitwarden.desktop') },
        { label: 'Use Bitwarden on the Web', run: () => void tabManager.createTab('https://vault.bitwarden.com/', undefined, tabManager.activeTab) },
        { label: 'Get KeePassXC', run: () => void openAppStore('org.keepassxc.KeePassXC') },
    ]} />)
}
