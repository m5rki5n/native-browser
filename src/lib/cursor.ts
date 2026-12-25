const image = (size: number, shapes: string) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${shapes}</svg>`
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${size / 2} ${size / 2}`
}
const circle = (radius: number, inside = '') => `<circle cx="15" cy="16" r="${radius + 3}" fill="#000" opacity=".25"/>` +
    `<circle cx="15" cy="15" r="${radius + 2}" fill="#0e141b"/><circle cx="15" cy="15" r="${radius}" fill="#fff"/>` +
    `<circle cx="15" cy="15" r="${radius - 2}" fill="#1a9fff"/>${inside}`
const beam = (color: string, width: number) => `<path d="M10 6h4l1 1 1-1h4M15 7v16M10 24h4l1-1 1 1h4" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round"/>`

const normal = image(30, circle(9))
const clickable = image(30, circle(10, '<circle cx="15" cy="15" r="3" fill="#fff"/>'))
const text = image(30, beam('#0e141b', 5) + beam('#fff', 2))

/** The browser's own look for the system's cursor, on pages and on Steam's bars around them */
export const cursorStyles = `
*, *::before, *::after { cursor: ${normal}, auto !important; }
a[href], a[href] *, button, button *, [role="button"], [role="button"] *, [role="link"], [role="link"] *, [role="tab"], [role="tab"] *,
[role="menuitem"], [role="menuitem"] *, summary, summary *, select, label, label *, input, .Focusable[tabindex] { cursor: ${clickable}, pointer !important; }
textarea, input:not([type]), input:is([type="text"], [type="search"], [type="email"], [type="password"], [type="url"], [type="tel"], [type="number"]),
[contenteditable=""], [contenteditable=""] *, [contenteditable="true"], [contenteditable="true"] * { cursor: ${text}, text !important; }
.ytp-autohide, .ytp-autohide * { cursor: none !important; }
`
