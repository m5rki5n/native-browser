import { backendService } from '../classes/BackendService'

/** Adds a line to the plugin's log in ~/homebrew/logs, which survives a Steam restart. */
export const note = (text: string) => {
    backendService.serverApi?.callPluginMethod('note', { text }).catch(() => { })
}

/** Records when Steam's interface stops responding while the browser is open. */
export const watchForStalls = () => {
    let last = performance.now()
    const timer = setInterval(() => {
        const now = performance.now()
        if (now - last > 2500) note(`interface stalled for ${Math.round(now - last)} ms`)
        last = now
    }, 1000)
    return () => clearInterval(timer)
}
