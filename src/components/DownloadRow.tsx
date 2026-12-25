import { DialogButton, Focusable } from 'decky-frontend-lib'
import { VFC } from 'react'
import { FaExclamationTriangle, FaFileDownload, FaRedo, FaTimes } from 'react-icons/fa'
import { Download, host } from '../classes/Host'

export const size = (bytes: number) => bytes < 1024 ? `${Math.round(bytes)} B` : bytes < 1048576 ? `${Math.ceil(bytes / 1024)} KB` : bytes < 1073741824 ?
    `${(bytes / 1048576).toFixed(1)} MB` : `${(bytes / 1073741824).toFixed(2)} GB`

const timeLeft = (seconds: number) => seconds < 60 ? `${Math.max(1, Math.round(seconds))} s left` : seconds < 3600 ? `${Math.round(seconds / 60)} min left` : `${(seconds / 3600).toFixed(1)} h left`

/** One download that is running or did not finish */
export const DownloadRow: VFC<{ entry: Download, activeTab: string, onChange: () => void, onCancel?: () => void }> = ({ entry, activeTab, onChange, onCancel }) => {
    const { state, received, total, speed } = entry
    const running = state === 'active'
    const share = total > 0 ? Math.min(1, received / total) : 0
    const details = running ? [
        `${size(received)}${total ? ` of ${size(total)}` : ''}`,
        ...(speed && speed > 0 ? [`${size(speed)}/s`] : []),
        ...(speed && speed > 0 && total ? [timeLeft((total - received) / speed)] : []),
    ].join('  ·  ') : state === 'cancelled' ? 'Cancelled' : 'Failed'
    return (
        <Focusable className='nb-download'>
            <style>{`
                .nb-download { display: flex; align-items: center; gap: 18px; min-height: 84px; padding: 14px 18px; margin-bottom: 8px; box-sizing: border-box; background: #23262e; border-radius: 3px; }
                .nb-download .nb-icon { font-size: 28px; width: 34px; justify-content: center; }
                .nb-download .nb-text { flex: 1; min-width: 0; }
                .nb-download .nb-name { font-size: 16px; }
                .nb-download .nb-detail { display: flex; justify-content: space-between; margin-top: 3px; font-size: 13px; }
                .nb-bar { height: 8px; margin-top: 9px; border-radius: 4px; overflow: hidden; background: #ffffff1f; }
                .nb-bar > div { height: 100%; border-radius: 4px; background: #1a9fff; transition: width .5s linear; }
                .nb-bar > .nb-unknown { width: 30%; animation: nb-unknown 1.4s ease-in-out infinite alternate; }
                @keyframes nb-unknown { from { margin-left: 0; } to { margin-left: 70%; } }
                .nb-download button { flex: none; width: 48px !important; min-width: 48px !important; height: 48px; padding: 0 !important; display: flex !important; align-items: center; justify-content: center; font-size: 17px; }
            `}</style>
            <div className='nb-icon'>{running ? <FaFileDownload color='#1a9fff' /> : <FaExclamationTriangle />}</div>
            <div className='nb-text'>
                <div className='nb-name'>{entry.name}</div>
                <div className='nb-detail'><span>{details}</span>{running && total > 0 && <span>{Math.floor(share * 100)}%</span>}</div>
                {running && <div className='nb-bar'>{total > 0 ? <div style={{ width: `${share * 100}%` }} /> : <div className='nb-unknown' />}</div>}
            </div>
            {running ? <DialogButton onClick={() => onCancel ? onCancel() : host.send({ t: 'cancel-download', download: entry.id })}><FaTimes /></DialogButton> : <>
                {entry.url && <DialogButton onClick={() => {
                    host.forgetDownload(entry.id)
                    host.send({ t: 'retry', id: activeTab, url: entry.url })
                    onChange()
                }}><FaRedo /></DialogButton>}
                <DialogButton onClick={() => { host.forgetDownload(entry.id); onChange() }}><FaTimes /></DialogButton>
            </>}
        </Focusable>
    )
}
