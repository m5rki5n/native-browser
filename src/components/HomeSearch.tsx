import { DialogButton, Focusable, TextField } from 'decky-frontend-lib'
import { VFC, useEffect, useRef, useState } from 'react'
import { FaGlobe, FaSearch } from 'react-icons/fa'
import { backendService } from '../classes/BackendService'
import { SearchEngine, settingsManager } from '../classes/SettingsManager'
import { shortcuts } from '../classes/Shortcuts'
import { hostName } from './SiteIcon'

interface Suggestion { text: string, detail?: string, open: string, site: boolean }

/** Places the user knows come first, then what the search engine offers */
function known(query: string): Suggestion[] {
    const words = query.toLowerCase()
    const found = new Map<string, Suggestion>()
    for (const { title, url } of [...shortcuts.list, ...settingsManager.settings.recent ?? []]) {
        if (`${title} ${hostName(url)}`.toLowerCase().includes(words) && !found.has(hostName(url))) found.set(hostName(url), { text: title || hostName(url), detail: hostName(url), open: url, site: true })
    }
    return [...found.values()].slice(0, 2)
}

export const HomeSearch: VFC<{ open: (input: string) => void }> = ({ open }) => {
    const [query, setQuery] = useState('')
    const [offers, setOffers] = useState<string[]>([])
    const latest = useRef('')
    useEffect(() => {
        const wanted = latest.current = query.trim()
        if (wanted.length < 2 || settingsManager.settings.suggestions === false || /^https?:|^\S+\.\S{2,}$/.test(wanted)) return setOffers([])
        const timer = setTimeout(async () => {
            const response = await backendService.serverApi!.callPluginMethod<any, { result?: string[] }>('suggest', { query: wanted, engine: settingsManager.settings.searchEngine ?? SearchEngine.GOOGLE }).catch(() => undefined)
            // Only for what is in the box now
            if (latest.current === wanted) setOffers(response?.success ? response.result.result ?? [] : [])
        }, 180)
        return () => clearTimeout(timer)
    }, [query])
    const typed = query.trim()
    const list: Suggestion[] = typed.length < 2 ? [] : [...known(typed), ...offers.filter(text => text.toLowerCase() !== typed.toLowerCase()).map(text => ({ text, open: text, site: false }))].slice(0, 6)
    return <>
        <Focusable className='nb-search'>
            <TextField value={query} onChange={evt => setQuery(evt.target.value)}
                onKeyDown={(evt: any) => { if (evt.key === 'Enter') open(query) }}
                // @ts-ignore
                placeholder='Search or enter a web address' strEnterKeyLabel='Go' onEnterKeyPress={() => (open(query), 'VKClose')} />
            <DialogButton onClick={() => open(query)}>Go</DialogButton>
        </Focusable>
        {!!list.length && <Focusable className='nb-offers'>
            {list.map(({ text, detail, open: target, site }) => <DialogButton key={target} className='nb-offer' onClick={() => open(target)}>
                <div className='nb-icon'>{site ? <FaGlobe /> : <FaSearch />}</div>
                <div className='nb-name'>{text}</div>
                {detail && detail !== text && <div className='nb-detail'>{detail}</div>}
            </DialogButton>)}
        </Focusable>}
    </>
}
