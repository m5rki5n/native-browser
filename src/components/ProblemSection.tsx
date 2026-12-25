import { ButtonItem, PanelSection, PanelSectionRow } from 'decky-frontend-lib'
import { VFC, useState } from 'react'
import { backendService } from '../classes/BackendService'
import { toaster } from '../lib/toaster'

const call = async (save: boolean): Promise<{ froze?: boolean, saved?: string, error?: string }> => {
    const response = await backendService.serverApi!.callPluginMethod<any, any>('problem', { save })
    return (response.success && response.result) || {}
}

/** After a restart, points to the report if the system went down while the browser was on screen */
export const askAboutFreeze = () => {
    setTimeout(() => call(false).then(({ froze }) => {
        if (froze) toaster.show('Did the system freeze?', 'Save a problem report in the Native Browser settings')
    }).catch(() => { }), 20000)
}

export const ProblemSection: VFC = () => {
    const [busy, setBusy] = useState(false)
    const [done, setDone] = useState('')
    return (
        <PanelSection title='Problems'>
            <PanelSectionRow>
                <ButtonItem layout='below' disabled={busy} description={done || 'After a freeze or crash. Holds memory use and system errors, no addresses or passwords.'} onClick={async () => {
                    setBusy(true)
                    const { saved, error } = await call(true).catch(e => ({ saved: undefined, error: String(e) }))
                    setDone(saved ? 'Saved in Downloads as Native-Browser-Report.txt' : `Could not save it: ${error ?? 'no answer'}`)
                    setBusy(false)
                }}>{busy ? 'Collecting…' : 'Save Problem Report'}</ButtonItem>
            </PanelSectionRow>
        </PanelSection>
    )
}
