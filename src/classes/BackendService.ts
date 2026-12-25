import { ServerAPI } from "decky-frontend-lib"

class BackendService {
    serverApi: ServerAPI | null = null

    init(serverApi: ServerAPI) {
        this.serverApi = serverApi
    }

    async connection() {
        const res = await this.serverApi!.callPluginMethod<{}, { key: string, port: number }>('connection', {})
        if (!res.success) throw new Error(res.result)
        return res.result
    }
}

export const backendService = new BackendService()
