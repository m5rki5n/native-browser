import { ConfirmModal, TextField, showModal } from 'decky-frontend-lib'
import { VFC, useState } from 'react'
import { unpacking } from '../classes/Files'
import { useMenuHold } from '../lib/menuHold'

const Password: VFC<{ path: string, wrong: boolean, closeModal?: () => void }> = ({ path, wrong, closeModal }) => {
    useMenuHold()
    const [password, setPassword] = useState('')
    return (
        <ConfirmModal strTitle={wrong ? 'Wrong Password' : 'This Archive Has a Password'} strDescription={path.split('/').pop()} strOKButtonText='Unpack' bOKDisabled={!password} closeModal={closeModal} onCancel={closeModal}
            onOK={() => { closeModal?.(); void unpack(path, password) }}>
            <TextField label='Password' value={password} bIsPassword={true} onChange={evt => setPassword(evt.target.value)} />
        </ConfirmModal>
    )
}

export const unpack = (path: string, password?: string) => unpacking.start(path, (path, wrong) => showModal(<Password path={path} wrong={wrong} />), password)

const Pack: VFC<{ paths: string[], onStart?: () => void, closeModal?: () => void }> = ({ paths, onStart, closeModal }) => {
    useMenuHold()
    const first = paths[0].split('/').pop()!
    const [name, setName] = useState(paths.length === 1 ? first.replace(/(.)\.[^.]{1,5}$/, '$1') : paths[0].split('/').slice(-2)[0] || 'Archive')
    const [password, setPassword] = useState('')
    return (
        <ConfirmModal strTitle='Compress' strOKButtonText='Compress' bOKDisabled={!name.trim()} closeModal={closeModal} onCancel={closeModal}
            onOK={() => { closeModal?.(); onStart?.(); void unpacking.pack(paths, name.trim(), password) }}>
            <TextField label='Name' value={name} onChange={evt => setName(evt.target.value)} />
            <TextField label='Password (optional)' description={password ? 'Makes a .7z file. Without the password nobody can open it, you included.' : 'Makes a .zip file'} value={password} bIsPassword={true} onChange={evt => setPassword(evt.target.value)} />
        </ConfirmModal>
    )
}

export const pack = (paths: string[], onStart?: () => void) => showModal(<Pack paths={paths} onStart={onStart} />)
