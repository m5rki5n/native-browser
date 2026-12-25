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

type Action = 'list' | 'create' | 'rename' | 'place' | 'remove' | 'extract' | 'share' | 'progress' | 'cancel' | 'launch' | 'create_text'

export const files = {
    async call<Result = void>(action: Action, args: { [name: string]: unknown }) {
        const response = await backendService.serverApi!.callPluginMethod<any, { result?: Result, error?: string }>('files', { action, arguments: args })
        if (!response.success) throw new Error('The plugin did not answer')
        if (response.result?.error) throw new Error(response.result.error)
        return response.result.result as Result
    },
}

/** The archive being unpacked. It goes on when the file manager is closed. */
class Unpacking {
    entry?: Download
    private listeners = new Set<() => void>()

    listen(listener: () => void) {
        this.listeners.add(listener)
        return () => { this.listeners.delete(listener) }
    }

    async start(path: string) {
        if (this.entry) {
            toaster.show('One at a time', 'Wait until the other archive is unpacked')
            return
        }
        const name = path.split('/').pop()!
        this.entry = { id: 'unpacking', name: `Unpacking ${name}`, received: 0, total: 0, state: 'active' } as Download
        this.changed()
        const timer = setInterval(async () => {
            const now = await files.call<{ done: number, total: number, seconds: number } | null>('progress', {}).catch(() => null)
            if (!now || !this.entry) return
            this.entry = { ...this.entry, received: now.done, total: now.total, speed: now.seconds > 1 ? now.done / now.seconds : 0 }
            this.changed()
        }, 500)
        try {
            toaster.show('Unpacked', await files.call<string>('extract', { path }))
        } catch (e: any) {
            if (e.message !== 'Cancelled') toaster.show('Could not unpack it', e.message)
        }
        clearInterval(timer)
        this.entry = undefined
        this.changed()
    }

    cancel() { void files.call('cancel', {}).catch(() => { }) }

    private changed() { this.listeners.forEach(listener => listener()) }
}

export const unpacking = new Unpacking()
