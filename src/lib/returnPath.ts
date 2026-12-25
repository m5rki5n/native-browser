import { routePath } from '../init'
import { note } from './diagnostics'

interface SteamHistory {
    location: { pathname: string }
    goBack(): void
    go(steps: number): void
    replace(path: string): void
    listen(listener: (location: { pathname: string }, action: 'PUSH' | 'POP' | 'REPLACE') => void): () => void
}

/** Steam's own list of visited screens */
export const historyOf = (windowRouter: any) => Object.values(windowRouter ?? {}).find((value: any) =>
    typeof value?.listen === 'function' && value.location && typeof value.goBack === 'function') as SteamHistory | undefined

const runningScreen = '/apprunning'

/**
 * When an app ends, Steam goes one screen back from the one it shows behind apps. That is not always the browser the app
 * was opened from, so the home screen would flash by. While such an app is open, this makes that step end at the browser.
 */
export class ReturnPath {
    private steps = 0
    private known = true
    private left = false
    private closed = 0
    private timer = 0
    private undo: () => void = () => { }

    constructor(private history: SteamHistory, private isBusy: () => boolean) {
        const { goBack } = history
        const step = () => {
            if (history.location.pathname === runningScreen && !this.left) this.goHome()
            else goBack.call(history)
        }
        history.goBack = step
        const stop = history.listen((location, action) => {
            const path = location.pathname
            if (path === routePath) { this.steps = 0; this.known = true }
            else if (action === 'PUSH') this.steps += 1
            else if (action === 'POP') this.known = false
            // Another way out than the one above
            if (this.closed && performance.now() - this.closed < 1500 && path !== routePath && path !== runningScreen) {
                note(`Steam went to ${path} by itself`)
                setTimeout(() => { if (history.location.pathname === path) this.goHome() })
            }
        })
        this.undo = () => {
            stop()
            if (history.goBack === step) history.goBack = goBack
        }
    }

    private goHome() {
        note(`back to the browser, ${this.known ? this.steps : 'unknown'} steps`)
        if (this.known && this.steps > 0) this.history.go(-this.steps)
        else if (this.history.location.pathname !== routePath) this.history.replace(routePath)
    }

    /** The app is gone. Whoever went elsewhere in the meantime stays there. */
    close() {
        if (this.history.location.pathname !== runningScreen && this.history.location.pathname !== routePath) { this.drop(); return }
        this.closed = performance.now()
        this.timer = window.setTimeout(() => {
            if (this.history.location.pathname === runningScreen && !this.isBusy()) this.goHome()
            this.timer = window.setTimeout(() => this.drop(), 1000)
        }, 600)
    }

    drop() {
        clearTimeout(this.timer)
        this.left = true
        this.undo()
        this.undo = () => { }
    }
}
