import { backendService } from './BackendService'
import { toaster } from '../lib/toaster'
import type { Download } from './Host'

export interface FileEntry {
    name: string
    folder: boolean
    size: number
    changed: number
    /** The browser can show it */
    opens: boolean
    archive: boolean
    /** Looks like a program */
    runs: boolean
    /** Text the editor can open */
    edits: boolean
}

export interface FileListing {
    path: string
    parent: string | null
    entries: FileEntry[]
    free: number
    places: { name: string, path: string }[]
}

export interface Program { path: string, name: string, size: number, likely: boolean, game?: string }
export interface StoredItem { id: string, kind: 'prefix' | 'shaders', path: string, name: string, installed: boolean, changed: number, hint: string[], game: string, shortcut: boolean, /** What it started, from Steam's logs. * for an app opened from here. */ was: string }
export interface StorageOverview { items: StoredItem[], loose: { name: string, path: string }[], drives: { name: string, path: string, total: number, free: number }[] }
export interface FolderSizes { path: string, total: number, parent: string | null, entries: { name: string, path: string, size: number, folder: boolean }[] }

export async function storage<Result = void>(action: 'overview' | 'size' | 'inside' | 'remove' | 'programs' | 'installed', args: { [name: string]: unknown } = {}) {
    const response = await backendService.serverApi!.callPluginMethod<any, { result?: Result, error?: string }>('storage', { action, arguments: args })
    if (!response.success) throw new Error('The plugin did not answer')
    if (response.result?.error) throw new Error(response.result.error)
    return response.result.result as Result
}

type Action = 'list' | 'create' | 'rename' | 'place' | 'remove' | 'extract' | 'share' | 'progress' | 'cancel' | 'launch' | 'create_text' | 'compress'

export const files = {
    async call<Result = void>(action: Action, args: { [name: string]: unknown }) {
        const response = await backendService.serverApi!.callPluginMethod<any, { result?: Result, error?: string }>('files', { action, arguments: args })
        if (!response.success) throw new Error('The plugin did not answer')
        if (response.result?.error) throw new Error(response.result.error)
        return response.result.result as Result
    },
}

/** The archive being unpacked or packed. It goes on when the file manager is closed. */
class Unpacking {
    entry?: Download
    private listeners = new Set<() => void>()

    listen(listener: () => void) {
        this.listeners.add(listener)
        return () => { this.listeners.delete(listener) }
    }

    /** Asks for a password through "ask" if the archive has one */
    async start(path: string, ask: (path: string, wrong: boolean) => void, password?: string) {
        const e = await this.work(`Unpacking ${path.split('/').pop()}`, 'Unpacked', 'Could not unpack it', () => files.call<string>('extract', { path, ...(password && { password }) }),
            message => /^It has a password|^That password is wrong/.test(message))
        if (e) ask(path, /wrong/.test(e))
    }

    pack(paths: string[], name: string, password?: string) {
        return this.work(`Packing ${name}`, 'Packed', 'Could not pack it', () => files.call<string>('compress', { paths, name, ...(password && { password }) }))
    }

    private async work(label: string, done: string, failed: string, action: () => Promise<string>, handled = (_: string) => false) {
        if (this.entry) {
            toaster.show('One at a time', 'Wait until the other archive is done')
            return
        }
        this.entry = { id: 'unpacking', name: label, received: 0, total: 0, state: 'active' } as Download
        this.changed()
        const timer = setInterval(async () => {
            const now = await files.call<{ done: number, total: number, seconds: number } | null>('progress', {}).catch(() => null)
            if (!now || !this.entry) return
            this.entry = { ...this.entry, received: now.done, total: now.total, speed: now.seconds > 1 ? now.done / now.seconds : 0 }
            this.changed()
        }, 500)
        let problem = ''
        try { toaster.show(done, await action()) } catch (e: any) { problem = e.message }
        clearInterval(timer)
        this.entry = undefined
        this.changed()
        if (handled(problem)) return problem
        if (problem && problem !== 'Cancelled') toaster.show(failed, problem)
        return
    }

    cancel() { void files.call('cancel', {}).catch(() => { }) }

    private changed() { this.listeners.forEach(listener => listener()) }
}

export const unpacking = new Unpacking()
