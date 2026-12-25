import { ServerAPI } from 'decky-frontend-lib'

let api: ServerAPI | undefined

export const toaster = {
    init(serverApi: ServerAPI) { api = serverApi },
    /** Steam leaves an odd gap where the second line would be, so there is always one */
    show(title: string, body = '', onClick?: () => void) {
        api?.toaster.toast({ title: body ? title : 'Native Browser', body: body || title, duration: 4000, ...(onClick && { onClick }) })
    },
}
