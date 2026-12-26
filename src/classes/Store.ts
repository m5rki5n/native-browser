import { backendService } from './BackendService'
import { thumbnails } from '../lib/thumbnail'
import { toaster } from '../lib/toaster'

export interface StoreApp { id: string, name: string, summary: string, developer: string, installed: boolean }
export interface StoreDetail extends StoreApp { text: string[], shots: string[], license: string, version: string, home: string }
export interface StoreList { apps: StoreApp[], more: boolean, total: number, categories: string[] }
export interface StoreJob { action: 'install' | 'remove' | 'update', id: string, percent: number, done: boolean, error: string, cancelled: boolean }

async function call<Result = void>(action: string, args: { [name: string]: unknown } = {}) {
    const response = await backendService.serverApi!.callPluginMethod<any, { result?: Result, error?: string }>('store', { action, arguments: args })
    if (!response.success) throw new Error('The plugin did not answer')
    if (response.result?.error) throw new Error(response.result.error)
    return response.result.result as Result
}

/** Flathub's apps, installed through Flatpak. Installing goes on when the store is closed. */
class Store {
    job?: StoreJob
    updates: { id: string, name: string }[] = []
    icons = new Map<string, string | null>()
    private listeners = new Set<() => void>()

    listen(listener: () => void) {
        this.listeners.add(listener)
        return () => { this.listeners.delete(listener) }
    }

    browse(query: string, category: string, start = 0) { return call<StoreList>('browse', { query, category, start }) }
    detail(app_id: string) { return call<StoreDetail>('detail', { app_id }) }

    async loadIcons(ids: string[]) {
        const missing = ids.filter(id => !this.icons.has(id))
        if (!missing.length) return
        const found = await call<{ [id: string]: string | null }>('icons', { app_ids: missing }).catch((): { [id: string]: string | null } => ({}))
        await thumbnails(found)
        missing.forEach(id => this.icons.set(id, found[id] ?? null))
        this.changed()
    }

    async checkUpdates() {
        this.updates = await call<{ id: string, name: string }[]>('updates').catch(() => [])
        this.changed()
    }

    /** Resolves when it is over, with whether it worked */
    async run(action: StoreJob['action'], app?: { id: string, name: string }) {
        const name = app?.name ?? 'Your apps'
        try { await call('start', { action, ...(app && { app_id: app.id }) }) } catch (e: any) { toaster.show(name, e.message); return false }
        this.job = { action, id: app?.id ?? '', percent: 0, done: false, error: '', cancelled: false }
        this.changed()
        while (!this.job.done) {
            await new Promise(resolve => setTimeout(resolve, 500))
            this.job = await call<StoreJob>('progress').catch(() => undefined) ?? { ...this.job, done: true, error: 'The plugin did not answer' }
            this.changed()
        }
        const { error, cancelled } = this.job
        this.job = undefined
        if (error) toaster.show(name, error)
        else if (!cancelled) toaster.show(name, { install: 'Installed', remove: 'Removed', update: 'Up to date' }[action])
        if (action === 'update') void this.checkUpdates()
        else this.updates = this.updates.filter(({ id }) => id !== app?.id)
        this.changed()
        return !error && !cancelled
    }

    cancel() { void call('cancel').catch(() => { }) }

    private changed() { this.listeners.forEach(listener => listener()) }
}

export const store = new Store()
