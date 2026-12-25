import { ConfirmModal, TextField } from 'decky-frontend-lib'
import { VFC, useState } from 'react'
import { Shortcut, shortcuts } from '../classes/Shortcuts'
import { TabManager } from '../classes/TabManager'
import { hostName } from './SiteIcon'

interface ShortcutModalProps {
    tabManager: TabManager
    /** The one to change, or nothing for a new one */
    shortcut?: Shortcut
    onDone: () => void
    closeModal?: () => void
}

export const ShortcutModal: VFC<ShortcutModalProps> = ({ tabManager, shortcut, onDone, closeModal }) => {
    const [title, setTitle] = useState(shortcut?.title ?? '')
    const [address, setAddress] = useState(shortcut?.url ?? '')
    const text = address.trim()
    const url = text && (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : /^[^\s/]+\.[^\s]+$/.test(text) ? 'https://' + text : '')
    const taken = !!url && url !== shortcut?.url && shortcuts.has(url)
    const save = () => {
        if (!url || taken) return
        const next = { title: title.trim() || hostName(url), url, ...(shortcut?.icon && hostName(shortcut.url) === hostName(url) && { icon: shortcut.icon }) }
        if (shortcut) shortcuts.replace(shortcut.url, next)
        else shortcuts.add(next)
        onDone()
        closeModal?.()
    }
    return (
        <ConfirmModal strTitle={shortcut ? 'Edit Shortcut' : 'New Shortcut'} strOKButtonText={shortcut ? 'Save' : 'Add'}
            bOKDisabled={!url || taken} onOK={save} onCancel={closeModal} closeModal={closeModal}>
            <TextField label='Address' value={address} onChange={evt => setAddress(evt.target.value)} />
            <TextField label='Name' value={title} onChange={evt => setTitle(evt.target.value)} />
            <div style={{ minHeight: 20, marginTop: 8, opacity: .7 }}>
                {taken ? 'You already have a shortcut to this address.' : text && !url ? 'Enter a web address, like example.com' : ''}
            </div>
        </ConfirmModal>
    )
}
