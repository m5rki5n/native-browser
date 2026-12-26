import { backendService } from './BackendService'
import { StorageOverview, storage } from './Files'
import { settingsManager } from './SettingsManager'
import { tabManager } from './TabManager'
import { note } from '../lib/diagnostics'
import { thumbnails } from '../lib/thumbnail'
import { ReturnPath, historyOf } from '../lib/returnPath'

export interface AppChoice { id: string, name: string }
export interface AppChoices { kind: string, apps: AppChoice[], others: AppChoice[] }
/** One of the installed apps, for the launcher */
export interface InstalledApp extends AppChoice { comment: string, path: string, /** Can run without the graphics chip */ electron: number }
interface Job { job: string, name: string, exe: string, folder: string }

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const overview = (shortcut: number) => (window as any).appStore?.GetAppOverviewByAppID(shortcut)

const tellRecord = (name: string, running: boolean) => backendService.serverApi!.callPluginMethod('app_state', { name, running }).catch(() => { })

async function call<Result>(action: 'choices' | 'prepare' | 'forward' | 'all' | 'icons' | 'launch', args: { [name: string]: unknown }) {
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
    private way?: ReturnPath
    private watchers = new Set<() => void>()

    choices(target: string, file = false) { return call<AppChoices>('choices', { target, is_file: file }) }

    async all() { return this.list = await call<InstalledApp[]>('all', {}) }

    private list?: InstalledApp[]
    /** The apps as they were last time, for showing something at once */
    get lastList() { return this.list }

    icons = new Map<string, string | null>()
    /** Pictures for these apps, many at a time. "onSome" is called whenever more have come. */
    async loadIcons(ids: string[], onSome: () => void) {
        const missing = ids.filter(id => !this.icons.has(id))
        for (let i = 0; i < missing.length; i += 24) {
            const some = missing.slice(i, i + 24)
            const found = await call<{ [id: string]: string | null }>('icons', { app_ids: some }).catch((): { [id: string]: string | null } => ({}))
            await thumbnails(found)
            some.forEach(id => this.icons.set(id, found[id] ?? null))
            onSome()
        }
    }

    /** Password managers draw nothing that needs the graphics chip, and Bitwarden froze the whole system with it */
    usesSoftware({ id, name }: AppChoice) {
        return settingsManager.settings.softwareApps?.[id] ?? /bitwarden|goldwarden|1password|proton.?pass/i.test(id + name)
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
            const job = await call<Job>('prepare', { app_id: app.id, target, is_file: file, software: this.usesSoftware(app) })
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
        // Only what was opened from the browser leads back to it
        const history = tabManager.isShown ? historyOf(tabManager.windowRouter) : undefined
        this.way?.drop()
        const way = this.way = history && new ReturnPath(history, () => this.running.size > 0)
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
                    void tellRecord(name, false)
                    void this.remove(shortcut)
                    way?.close()
                }
            })
            const stop = () => { watch.unregister(); this.watchers.delete(stop) }
            this.watchers.add(stop)
            const timer = setTimeout(() => {
                stop()
                way?.close()
                void tellRecord(name, false)
                void this.remove(shortcut)
                reject(new Error(`${name} did not start`))
            }, 15000)
            void tellRecord(name, true)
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
        if (overview(shortcut)) return
        this.remember(shortcut, false)
        // Steam makes an empty shader cache for everything it starts, and would keep it forever
        await storage<StorageOverview>('overview').then(({ items }) => Promise.all(items.filter(({ id }) => Number(id) === shortcut >>> 0).map(({ path }) => storage('remove', { path })))).catch(() => { })
    }

    /** Shortcuts left behind when Steam or the plugin stopped while an app was open */
    async cleanUp() {
        const left = [...settingsManager.settings.temporaryShortcuts ?? []]
        if (!left.length) return
        for (let i = 0; i < 60 && !(window as any).appStore?.m_bIsInitialized; i++) await wait(1000)
        for (const shortcut of left) await this.remove(shortcut)
    }

    stop() {
        this.watchers.forEach(stop => stop())
        this.way?.drop()
    }
}

export const externalApps = new ExternalApps()
