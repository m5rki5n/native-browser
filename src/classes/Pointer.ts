import { GamepadButton } from 'decky-frontend-lib'
import { host } from './Host'
import { Logger } from '../lib/log'

const logger = new Logger('Pointer')
// Steam's numbers for the left stick, which it turns into D-pad style presses
const dpad: { [button: number]: number } = { 4: GamepadButton.DIR_UP, 5: GamepadButton.DIR_RIGHT, 6: GamepadButton.DIR_DOWN, 7: GamepadButton.DIR_LEFT }
const directions: { [button: number]: [number, number] } = { 20: [0, -1], 21: [0, 1], 22: [-1, 0], 23: [1, 0] }

/** The helper reads the sticks and moves the cursor. This tells its movement apart from the D-pad, and is its backup. */
class Pointer {
    source = 'none'
    mode = 'not used yet'
    enabled = false
    /** The tab showing a cursor, so A clicks instead of pressing Enter */
    visibleIn?: string
    private pressed = new Set<number>()
    /** A menu, a dialog or the keyboard has the controller */
    suspended = false
    onDpad?: (direction: number, down: boolean) => void
    private lastMoved = 0
    private unregister?: () => void

    setEnabled(enabled: boolean) {
        if (enabled === this.enabled) return
        this.enabled = enabled
        if (!enabled) {
            this.unregister?.()
            this.unregister = undefined
            this.visibleIn = undefined
            this.pressed.clear()
            return
        }
        try {
            this.unregister = SteamClient.Input.RegisterForControllerInputMessages((...args: any[]) => {
                // Older clients send a list of objects, newer ones plain values
                if (Array.isArray(args[0])) args[0].forEach(({ nA, bS }: any) => this.press(nA, bS))
                else this.press(args[1], args[2])
            })?.unregister
        } catch (e) {
            logger.warn('Steam controller messages are not available', e)
        }
    }

    private press(button: number, down: boolean) {
        if (button in dpad) this.onDpad?.(dpad[button], down)
        if (!(button in directions)) return
        if (down) this.pressed.add(button)
        else this.pressed.delete(button)
        this.lastMoved = performance.now()
        // The helper reads the stick itself
        if (this.source === 'controller') return
        const move = [...this.pressed].reduce(([x, y], name) => [x + directions[name][0], y + directions[name][1]], [0, 0])
        host.send({ t: 'stick', v: [move[0] * 0.75, move[1] * 0.75, 0, 0] })
    }

    private away = false

    /** "away" means that another app is in front, not just a menu */
    suspend(on: boolean, away = false) {
        if (on === this.suspended && away === this.away) return
        this.suspended = on
        this.away = away
        host.send({ t: 'suspend', on, away })
        if (on) hideCursor()
    }

    /** Steam also turns stick movement into D-pad presses. Those must not scroll or move focus. */
    get moving() {
        return this.pressed.size > 0 || performance.now() - this.lastMoved < 150
    }
}

export const pointer = new Pointer()

let hideCursor: () => void = () => { }

/**
 * Steam hides the mouse cursor at every controller input, and the stick counts as one, so the cursor would flicker.
 * While the stick moves the cursor over a page, Steam's request is ignored.
 */
export function keepCursorVisible() {
    const browser = (SteamClient as any).Browser
    const original = browser?.HideCursorUntilMouseEvent
    if (typeof original !== 'function') return () => { }
    hideCursor = () => { try { original.call(browser) } catch { } }
    const replacement = (...args: any[]) => {
        if (!pointer.enabled || pointer.suspended || !pointer.visibleIn) return original.apply(browser, args)
    }
    try { browser.HideCursorUntilMouseEvent = replacement } catch { }
    if (browser.HideCursorUntilMouseEvent !== replacement) {
        logger.warn('Steam does not allow keeping the cursor visible')
        return () => { }
    }
    return () => {
        hideCursor()
        browser.HideCursorUntilMouseEvent = original
    }
}
