/** Small copies of pictures. Some apps bring huge ones or slow drawings, and a page full of those keeps the graphics chip busy. */
export async function thumbnail(source: string, size = 96) {
    const picture = new Image()
    picture.src = source
    try { await picture.decode() } catch { return source }
    const largest = Math.max(picture.naturalWidth, picture.naturalHeight)
    const isDrawing = source.startsWith('data:image/svg')
    if (!isDrawing && largest <= size) return source
    const canvas = document.createElement('canvas')
    const scale = size / (largest || size)
    canvas.width = Math.max(1, Math.round((picture.naturalWidth || size) * scale))
    canvas.height = Math.max(1, Math.round((picture.naturalHeight || size) * scale))
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) return source
    context.imageSmoothingQuality = 'high'
    context.drawImage(picture, 0, 0, canvas.width, canvas.height)
    try { return canvas.toDataURL('image/webp', .92) } catch { return source } finally { canvas.width = canvas.height = 0 }
}

/** One after the other, so that nothing else has to wait for them */
export async function thumbnails(found: { [id: string]: string | null }) {
    for (const [id, source] of Object.entries(found)) if (source) found[id] = await thumbnail(source)
    return found
}
