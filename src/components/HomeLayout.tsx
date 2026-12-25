import { DialogButton, Focusable, ModalRoot, ToggleField, showModal } from 'decky-frontend-lib'
import { VFC, useState } from 'react'
import { FaArrowDown, FaArrowUp } from 'react-icons/fa'
import { settingsManager } from '../classes/SettingsManager'
import { useMenuHold } from '../lib/menuHold'

export const sections: { [id: string]: string } = { tools: 'Files and Apps', shortcuts: 'Shortcuts', favorites: 'Favorites', recent: 'Recent Sites' }

/** The saved order, with sections it does not know yet at the end */
export function homeOrder() {
    const saved = (settingsManager.settings.homeOrder ?? []).filter(id => id in sections)
    return [...saved, ...Object.keys(sections).filter(id => !saved.includes(id))]
}
export const isHidden = (id: string) => (settingsManager.settings.homeHidden ?? []).includes(id)

const HomeLayout: VFC<{ onChange: () => void, closeModal?: () => void }> = ({ onChange, closeModal }) => {
    useMenuHold()
    const [, refresh] = useState(0)
    const save = (key: 'homeOrder' | 'homeHidden' | 'suggestions', value: any) => {
        settingsManager.setSetting(key, value)
        refresh(count => count + 1)
        onChange()
    }
    const order = homeOrder()
    const move = (id: string, by: number) => {
        const next = order.filter(other => other !== id)
        next.splice(order.indexOf(id) + by, 0, id)
        save('homeOrder', next)
    }
    const hidden = settingsManager.settings.homeHidden ?? []
    const arrow = { width: 44, minWidth: 44, height: 40, padding: 0, flex: 'none' }
    return (
        <ModalRoot closeModal={closeModal} onCancel={closeModal}>
            <div style={{ fontSize: 22, fontWeight: 700, marginBottom: 12 }}>Customize Home Page</div>
            {order.map((id, i) => <Focusable key={id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div style={{ flex: 1 }}><ToggleField label={sections[id]} checked={!isHidden(id)} bottomSeparator='none'
                    onChange={shown => save('homeHidden', shown ? hidden.filter(other => other !== id) : [...hidden, id])} /></div>
                <DialogButton style={arrow} disabled={!i} onClick={() => move(id, -1)}><FaArrowUp /></DialogButton>
                <DialogButton style={arrow} disabled={i === order.length - 1} onClick={() => move(id, 1)}><FaArrowDown /></DialogButton>
            </Focusable>)}
            <div style={{ margin: '12px 0' }}><ToggleField label='Search suggestions' description='Sends what you type to your search engine, like other browsers do' bottomSeparator='none'
                checked={settingsManager.settings.suggestions !== false} onChange={on => save('suggestions', on)} /></div>
            <DialogButton onClick={closeModal}>Done</DialogButton>
        </ModalRoot>
    )
}

export const customizeHome = (onChange: () => void) => showModal(<HomeLayout onChange={onChange} />)
