import { ServerAPI } from 'decky-frontend-lib'

let api: ServerAPI | undefined

export const toaster = {
    init(serverApi: ServerAPI) { api = serverApi },
    show(title: string, body: string) { api?.toaster.toast({ title, body, duration: 4000 }) },
}
