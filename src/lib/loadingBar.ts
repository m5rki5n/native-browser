let bar: HTMLElement | undefined
let timer: ReturnType<typeof setTimeout> | undefined

/** A thin line under Steam's top bar while a page loads. It slows down towards the end, because nobody knows how long a page takes. */
export function showLoading(view: Window | undefined, loading: boolean) {
    clearTimeout(timer)
    if (loading) {
        if (bar?.isConnected || !view?.document?.body) return
        // Pages that load at once need no bar
        timer = setTimeout(() => {
            bar = view.document.createElement('div')
            bar.className = 'nb-loading'
            Object.assign(bar.style, {
                position: 'fixed', left: '0', top: '37px', height: '3px', width: '100%', zIndex: '9001', pointerEvents: 'none', background: '#1a9fff',
                transformOrigin: 'left', transform: 'scaleX(0)', opacity: '1', transition: 'transform 9s cubic-bezier(.05,.75,.15,1), opacity .25s .1s',
            })
            view.document.body.append(bar)
            bar.getBoundingClientRect()
            bar.style.transform = 'scaleX(.92)'
        }, 150)
        return
    }
    const old = bar
    bar = undefined
    if (!old) return
    old.style.transition = 'transform .16s ease-out, opacity .25s .1s'
    old.style.transform = 'scaleX(1)'
    old.style.opacity = '0'
    setTimeout(() => old.remove(), 400)
}
