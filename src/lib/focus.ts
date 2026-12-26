/** Steam's focus area around an element */
function areaOf(element: Element | null): any {
    for (let node: any = element; node; node = node.parentElement) if (node.__nav_tree) return node.__nav_tree
    return undefined
}

export const focusedElement = (inside: Element) => areaOf(inside)?.GetLastFocusedNode?.()?.Element as HTMLElement | undefined

/** Steam keeps its own tree of what can be selected. Find the entry for an element. */
function entryFor(element: Element, entry: any, depth = 0): any {
    if (!entry || depth > 60) return undefined
    if (entry.Element === element) return entry
    const children: any[] = Array.isArray(entry.m_rgChildren) ? entry.m_rgChildren :
        Object.values(entry).find(value => Array.isArray(value) && value.length > 0 && value[0] && typeof value[0] === 'object' && 'Element' in value[0]) as any[] ?? []
    for (const child of children) {
        const found = entryFor(element, child, depth + 1)
        if (found) return found
    }
    return undefined
}

/** Gives the controller to the focus area around an element */
export function activateArea(element: Element | null | undefined) {
    const area = areaOf(element ?? null)
    if (area && area.WindowContext?.m_LastActiveNavTree !== area && !area.BIsActive?.()) area.Activate?.(true)
}

export function focusElement(element: HTMLElement | null | undefined) {
    if (!element) return
    const entry = entryFor(element, areaOf(element)?.Root)
    if (entry?.BTakeFocus) entry.BTakeFocus(3)
    else element.focus()
    element.scrollIntoView({ block: 'nearest' })
}
