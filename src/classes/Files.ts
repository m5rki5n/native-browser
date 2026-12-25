import { backendService } from './BackendService'

export interface FileEntry {
    name: string
    folder: boolean
    size: number
    changed: number
    /** The browser can show it */
    opens: boolean
    archive: boolean
}

export interface FileListing {
    path: string
    parent: string | null
    entries: FileEntry[]
    free: number
    places: { name: string, path: string }[]
}

type Action = 'list' | 'create' | 'rename' | 'place' | 'remove' | 'extract' | 'share'

export const files = {
    async call<Result = void>(action: Action, args: { [name: string]: unknown }) {
        const response = await backendService.serverApi!.callPluginMethod<any, { result?: Result, error?: string }>('files', { action, arguments: args })
        if (!response.success) throw new Error('The plugin did not answer')
        if (response.result?.error) throw new Error(response.result.error)
        return response.result.result as Result
    },
}
