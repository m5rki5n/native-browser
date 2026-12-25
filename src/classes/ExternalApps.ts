import { Navigation } from 'decky-frontend-lib'
import { backendService } from './BackendService'
import { settingsManager } from './SettingsManager'
import { tabManager } from './TabManager'
import { routePath } from '../init'
import { note } from '../lib/diagnostics'
import { status } from '../pluginState'

export interface AppChoice { id: string, name: string }
export interface AppChoices { kind: string, apps: AppChoice[], others: AppChoice[] }
/** One of the installed apps, for the launcher */
export interface InstalledApp extends AppChoice { comment: string, path: string }
interface Job { job: string, name: string, exe: string, folder: string }

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const overview = (shortcut: number) => (window as any).appStore?.GetAppOverviewByAppID(shortcut)

async function call<Result>(action: 'choices' | 'prepare' | 'forward' | 'all' | 'icon' | 'launch', args: { [name: string]: unknown }) {
    const response = await backendService.serverApi!.callPluginMethod<any, { result?: Result, error?: string }>('apps', { action, arguments: args })
    if (!response.success) throw new Error('The plugin did not answer')
    if (response.result?.error) throw new Error(response.result.error)
    return response.result.result as Result
}

/**
 * Starts desktop apps through Steam, because Gaming Mode only shows windows of what Steam started. The shortcut for that
 * is removed again when the app closes. The method comes from Desktop Apps by Kirill Nikiforov (GPL-3.0).
 */
class ExternalApps {
    private running = new Map<string, { shortcut: number, gameId: string, job: string }>()
    private opening = false
    private watchers = new Set<() => void>()

    choices(target: string, file = false) { return call<AppChoices>('choices', { target, is_file: file }) }

    all() { return call<InstalledApp[]>('all', {}) }

    private icons = new Map<string, Promise<string | null>>()
    icon(id: string) {
        if (!this.icons.has(id)) this.icons.set(id, call<string | null>('icon', { app_id: id }).catch(() => null))
        return this.icons.get(id)!
    }

    /** What Steam needs to keep the app in its library */
    launch(id: string) { return call<any>('launch', { app_id: id }) }

    isRunning(id: string) { return this.running.has(id) }

    close(id: string) {
        const open = this.running.get(id)
        const steam = SteamClient.Apps as any
        if (open) steam.TerminateApp?.(open.gameId, false)
    }

    /** With a link or file for the app, or just the app */
    async open(app: AppChoice, target = '', file = false) {
        if (this.opening) return
        this.opening = true
        try {
            const job = await call<Job>('prepare', { app_id: app.id, target, is_file: file })
            const open = this.running.get(app.id)
            if (open) {
                if (target) await call('forward', { job: job.job, running: open.job })
                const steam = SteamClient.Apps as any
                steam.RaiseWindowForGame?.(open.gameId)
                return
            }
            await this.start(app, job)
        } finally { this.opening = false }
    }

    private async start(app: AppChoice, { job, name, exe, folder }: Job) {
        const shortcut: number = await SteamClient.Apps.AddShortcut(name, exe, '', '')
        this.remember(shortcut, true)
        const apps = SteamClient.Apps as any
        const set = () => {
            apps.SetShortcutName(shortcut, name)
            apps.SetShortcutExe(shortcut, exe)
            apps.SetShortcutStartDir(shortcut, folder)
            apps.SetShortcutLaunchOptions(shortcut, job)
        }
        // Steam sometimes ignores these while it is still adding the shortcut
        for (let i = 0; i < 25 && !(i > 2 && overview(shortcut)?.display_name === name); i++) {
            await wait(100)
            if (overview(shortcut)) set()
        }
        const gameId: string | undefined = overview(shortcut)?.m_gameid ?? overview(shortcut)?.gameid
        if (!gameId) {
            void this.remove(shortcut)
            throw new Error('Steam did not accept the app')
        }
        await wait(150)
        await new Promise<void>((resolve, reject) => {
            const watch = SteamClient.GameSessions.RegisterForAppLifetimeNotifications(({ unAppID, bRunning }: any) => {
                if (unAppID >>> 0 !== shortcut >>> 0) return
                if (bRunning) {
                    clearTimeout(timer)
                    this.running.set(app.id, { shortcut, gameId, job })
                    note(`app opened: ${name}`)
                    resolve()
                } else if (this.running.has(app.id)) {
                    stop()
                    this.running.delete(app.id)
                    note(`app closed: ${name}`)
                    void this.remove(shortcut)
                    // Back to the page this came from
                    setTimeout(() => { if (status.running && !tabManager.isShown) Navigation.Navigate(routePath) }, 300)
                }
            })
            const stop = () => { watch.unregister(); this.watchers.delete(stop) }
            this.watchers.add(stop)
            const timer = setTimeout(() => {
                stop()
                void this.remove(shortcut)
                reject(new Error(`${name} did not start`))
            }, 15000)
            apps.RunGame(gameId, '', -1, 100)
        })
    }

    private remember(shortcut: number, keep: boolean) {
        const others = (settingsManager.settings.temporaryShortcuts ?? []).filter(id => id !== shortcut)
        settingsManager.setSetting('temporaryShortcuts', keep ? [...others, shortcut] : others)
    }

    private async remove(shortcut: number) {
        for (let i = 0; i < 10; i++) {
            if (i && !overview(shortcut)) break
            try { SteamClient.Apps.RemoveShortcut(shortcut) } catch (e) { note(`shortcut: ${e}`) }
            await wait(400)
        }
        if (!overview(shortcut)) this.remember(shortcut, false)
    }

    /** Shortcuts left behind when Steam or the plugin stopped while an app was open */
    async cleanUp() {
        const left = [...settingsManager.settings.temporaryShortcuts ?? []]
        if (!left.length) return
        for (let i = 0; i < 60 && !(window as any).appStore?.m_bIsInitialized; i++) await wait(1000)
        for (const shortcut of left) await this.remove(shortcut)
    }

    stop() { this.watchers.forEach(stop => stop()) }
}

export const externalApps = new ExternalApps()
