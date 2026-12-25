import { useLayoutEffect } from 'react'
import { pointer } from '../classes/Pointer'
import { note } from './diagnostics'

const open = new Set<object>()
let openedAt = 0

export const menuIsOpen = () => open.size > 0

/** For the plugin's own menus: they have the controller for as long as they are on screen */
export function useMenuHold() {
    useLayoutEffect(() => {
        const menu = {}
        open.add(menu)
        openedAt = performance.now()
        pointer.suspend(true)
        note('menu opened')
        return () => {
            // The timer in TabbedBrowser gives the stick back once nothing else needs it
            if (open.delete(menu)) note('menu closed')
        }
    }, [])
}

/** The page got controller input, so no menu can have it. Keeps the cursor from staying locked if a menu never reported closing. */
export function pageHasController() {
    if (!open.size || performance.now() - openedAt < 400) return
    open.clear()
    note('menu was already gone')
}
