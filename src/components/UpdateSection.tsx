import { ButtonItem, PanelSection, PanelSectionRow } from 'decky-frontend-lib'
import { VFC, useEffect, useState } from 'react'
import { updates } from '../classes/Updates'

export const UpdateSection: VFC = () => {
    const [, refresh] = useState(0)
    const check = async () => {
        const done = updates.check()
        refresh(n => n + 1)
        await done
        refresh(n => n + 1)
    }
    useEffect(() => { if (!updates.version) void check() }, [])
    // Nothing to show until there is a place to get updates from
    if (!updates.repository) return null
    const { update, version, checking, problem } = updates
    return (
        <PanelSection title='Updates'>
            <PanelSectionRow>
                <ButtonItem layout='below' disabled={checking} onClick={() => update ? updates.install() : void check()}
                    description={update ? `You have ${version}` : problem || `Version ${version} is the newest`}>
                    {update ? `Update to ${update.version}` : checking ? 'Checking…' : 'Check for Updates'}
                </ButtonItem>
            </PanelSectionRow>
        </PanelSection>
    )
}
