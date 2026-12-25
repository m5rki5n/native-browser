import { backendService } from './BackendService'
import { note } from '../lib/diagnostics'
import { toaster } from '../lib/toaster'

interface Update { version: string, url: string, hash: string, notes: string }

const hours = 60 * 60 * 1000

/** Finds new versions on GitHub. Decky downloads and installs them, and asks before it does. */
class Updates {
    version = ''
    repository = ''
    update?: Update
    problem = ''
    checking = false
    private told = ''
    private last = 0

    start() {
        const first = setTimeout(() => void this.check(), 30000)
        const timer = setInterval(() => void this.check(), 12 * hours)
        return () => { clearTimeout(first); clearInterval(timer) }
    }

    /** For moments when somebody is looking, such as opening the browser */
    checkSoon() {
        return Date.now() - this.last > hours / 4 ? this.check() : Promise.resolve()
    }

    async check() {
        if (this.checking) return
        this.checking = true
        try {
            const response = await backendService.serverApi!.callPluginMethod<{}, any>('updates', {})
            const { result, error } = response.success ? response.result : { result: undefined, error: 'The plugin did not answer' }
            this.problem = error ?? ''
            if (!result) {
                note(`update check: ${this.problem}`)
                return
            }
            this.last = Date.now()
            this.version = result.version
            this.repository = result.repository
            this.update = result.update ?? undefined
            if (this.update && this.told !== this.update.version) {
                this.told = this.update.version
                toaster.show(`Native Browser ${this.update.version} is ready`, 'Install it from the plugin settings')
            }
        } finally { this.checking = false }
    }

    install() {
        const decky = (window as any).DeckyBackend
        const { update } = this
        if (!update) return
        if (typeof decky?.call !== 'function') {
            toaster.show('Decky Loader is too old', 'Update Decky first')
            return
        }
        // 2 means update, so that Decky words its question that way
        decky.call('utilities/install_plugin', update.url, 'Native Browser', update.version, update.hash, 2)
            .catch((e: any) => { note(`update: ${e}`); toaster.show('Could not start the update', '') })
    }
}

export const updates = new Updates()
