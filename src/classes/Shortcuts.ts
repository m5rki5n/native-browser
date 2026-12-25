import { settingsManager } from './SettingsManager'

export interface Shortcut {
    title: string
    url: string
    icon?: string
}

const defaults: Shortcut[] = [
    { title: 'Steam', url: 'https://store.steampowered.com/' },
    { title: 'YouTube', url: 'https://www.youtube.com/' },
    { title: 'Reddit', url: 'https://www.reddit.com/' },
    { title: 'Twitch', url: 'https://www.twitch.tv/' },
    { title: 'Discord', url: 'https://discord.com/app' },
    { title: 'GitHub', url: 'https://github.com/' },
]

/** The sites on the home page, in the user's order */
export const shortcuts = {
    get list(): Shortcut[] { return settingsManager.settings.shortcuts ?? defaults },
    save(list: Shortcut[]) { settingsManager.setSetting('shortcuts', list) },
    has(url: string) { return this.list.some(item => item.url === url) },
    add(item: Shortcut) { if (!this.has(item.url)) this.save([...this.list, item]) },
    remove(url: string) { this.save(this.list.filter(item => item.url !== url)) },
    replace(url: string, next: Shortcut) { this.save(this.list.map(item => item.url === url ? next : item)) },
    move(url: string, by: number) {
        const list = [...this.list]
        const from = list.findIndex(item => item.url === url)
        const to = Math.max(0, Math.min(list.length - 1, from + by))
        if (from < 0 || from === to) return
        list.splice(to, 0, ...list.splice(from, 1))
        this.save(list)
    },
}
