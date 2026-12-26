import { backendService } from './BackendService'
import { Logger } from '../lib/log'

export interface Download {
    id: string
    name: string
    received: number
    total: number
    state: 'active' | 'done' | 'failed' | 'cancelled'
    file?: string
    url?: string
    /** Bytes per second */
    speed?: number
}

export interface HostMessage {
    t: 'status' | 'input' | 'pointer-mode' | 'menu' | 'script' | 'loading' | 'left' | 'plain-back' | 'plain-type' | 'fullscreen' | 'app' | 'popup' | 'memory' | 'watch' | 'icon' | 'attached' | 'detached' | 'page' | 'blocked' | 'edit' | 'open' | 'pointer' | 'home' | 'download'
    id?: string
    [key: string]: any
}

const logger = new Logger('Helper')

/** The link to the background helper that adds the pointer, ad blocking and downloads to pages. */
class Host {
    status = 'connecting'
    detail = ''
    downloads: Download[] = []
    private socket?: WebSocket
    private measured = new Map<string, number>()
    private stopped = false
    private retry?: ReturnType<typeof setTimeout>
    private listeners = new Set<(message: HostMessage) => void>()

    private awake = false
    private restTimer?: ReturnType<typeof setTimeout>

    /** The helper takes memory, so it runs only while there is a use for it */
    wake() {
        clearTimeout(this.restTimer)
        this.awake = true
        this.send({ t: 'wake' })
        this.send({ t: 'ready' })
    }

    /** Some minutes after the browser was left, unless pages are still open in it */
    rest(unused: () => boolean) {
        clearTimeout(this.restTimer)
        this.restTimer = setTimeout(() => {
            if (this.downloads.some(({ state }) => state === 'active') || !unused()) return this.rest(unused)
            this.awake = false
            this.send({ t: 'sleep' })
        }, 5 * 60 * 1000)
    }

    start() {
        this.stopped = false
        void this.connect()
    }

    stop() {
        this.stopped = true
        clearTimeout(this.retry)
        clearTimeout(this.restTimer)
        this.socket?.close()
        this.listeners.clear()
    }

    listen(listener: (message: HostMessage) => void) {
        this.listeners.add(listener)
        return () => { this.listeners.delete(listener) }
    }

    /** Resolves once the helper runs, or after the wait. Browsing must never depend on it. */
    waitUntilRunning(milliseconds: number) {
        if (this.status === 'running') return Promise.resolve()
        return new Promise<void>(resolve => {
            const finish = () => { stop(); clearTimeout(timer); resolve() }
            const stop = this.listen(({ t }) => { if (t === 'status' && this.status === 'running') finish() })
            const timer = setTimeout(finish, milliseconds)
        })
    }

    forgetDownload(id: string) { this.downloads = this.downloads.filter(entry => entry.id !== id) }

    send(message: { t: string, [key: string]: any }) {
        if (this.socket?.readyState !== WebSocket.OPEN) return false
        this.socket.send(JSON.stringify(message))
        return true
    }

    private async connect() {
        try {
            const { port, key } = await backendService.connection()
            if (this.stopped) return
            const socket = this.socket = new WebSocket(`ws://127.0.0.1:${port}/bridge?key=${encodeURIComponent(key)}`)
            socket.onmessage = ({ data }) => {
                try { this.receive(JSON.parse(data)) } catch (e) { logger.error(e) }
            }
            socket.onopen = () => { if (this.awake) this.send({ t: 'wake' }) }
            socket.onclose = () => this.reconnect()
        } catch (e) {
            logger.error('Could not connect', e)
            this.reconnect()
        }
    }

    private reconnect() {
        if (this.stopped) return
        this.receive({ t: 'status', status: 'connecting', detail: '' })
        clearTimeout(this.retry)
        this.retry = setTimeout(() => this.connect(), 2000)
    }

    private receive(message: HostMessage) {
        if (message.t === 'status') {
            if (message.status === 'running' && this.awake) this.send({ t: 'ready' })
            this.status = message.status
            this.detail = message.detail
        } else if (message.t === 'download') {
            const entry = message as unknown as Download
            const before = this.downloads.find(({ id }) => id === entry.id)
            const now = performance.now()
            const seconds = (now - (this.measured.get(entry.id) ?? now)) / 1000
            entry.speed = before && seconds > 0.2 ? (before.speed ?? 0) * 0.6 + (entry.received - before.received) / seconds * (before.speed ? 0.4 : 1) : before?.speed
            this.measured.set(entry.id, now)
            this.downloads = [entry, ...this.downloads.filter(({ id }) => id !== entry.id)].slice(0, 20)
        }
        this.listeners.forEach(listener => {
            try { listener(message) } catch (e) { logger.error(e) }
        })
    }
}

export const host = new Host()
