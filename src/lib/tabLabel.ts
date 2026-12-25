import { browserClasses } from './staticClasses'

let label: HTMLElement | undefined
let address: HTMLElement | undefined
let timer: ReturnType<typeof setTimeout> | undefined

/**
 * Takes the place of the address in Steam's top bar for a moment. That bar is never covered by the page, so this
 * looks the same on every site, and it uses the address's own font and position to follow themes.
 */
export function showTabLabel(view: Window | undefined, title: string, position: string) {
    if (!view?.document?.body) return
    hideTabLabel(true)
    const { document } = view
    const field = browserClasses?.URL ? document.querySelector<HTMLElement>(`.${browserClasses.URL}`) : null
    const area = field?.getBoundingClientRect()
    const found = !!area && area.width > 100 && area.height > 0
    const text = view.getComputedStyle(found ? field!.querySelector('input') ?? field! : document.body)

    const make = (styles: { [name: string]: string }, content = '') => {
        const element = document.createElement('div')
        Object.assign(element.style, styles)
        element.textContent = content
        return element
    }
    const button = { flex: 'none', padding: '0 5px', borderRadius: '3px', background: '#fff', color: '#000', fontSize: '11px', fontWeight: '700', lineHeight: '16px' }
    label = make({
        position: 'fixed', zIndex: '9000', pointerEvents: 'none', boxSizing: 'border-box', display: 'flex', alignItems: 'center', gap: '12px',
        left: found ? `${area!.left}px` : '27%', width: found ? `${area!.width}px` : '38%', top: found ? `${area!.top}px` : '0', height: found ? `${area!.height}px` : '40px',
        paddingLeft: found ? text.paddingLeft : '0', paddingRight: '20px', fontFamily: text.fontFamily, fontSize: found ? text.fontSize : '16px', color: '#fff',
        whiteSpace: 'nowrap', opacity: '0', transition: 'opacity .12s',
        ...(!found && { background: '#000' }),
    })
    label.className = 'nb-tablabel'
    label.append(make(button, 'L1'), make({ overflow: 'hidden', textOverflow: 'ellipsis', minWidth: '0' }, title), make({ flex: 'none', opacity: '.6' }, position), make(button, 'R1'))
    document.body.append(label)
    if (found) {
        address = field!
        address.style.transition = 'opacity .12s'
        address.style.opacity = '0'
    }
    label.getBoundingClientRect()
    label.style.opacity = '1'
    timer = setTimeout(hideTabLabel, 1600)
}

export function hideTabLabel(now = false) {
    clearTimeout(timer)
    if (address) address.style.opacity = ''
    address = undefined
    const old = label
    label = undefined
    if (!old) return
    old.style.opacity = '0'
    if (now) old.remove()
    else setTimeout(() => old.remove(), 150)
}
