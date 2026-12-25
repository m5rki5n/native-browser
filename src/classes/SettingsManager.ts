import { errorN } from "../lib/log";
import { ServerResponse } from "decky-frontend-lib";
import { Favorites } from "./FavoritesManager";
import { backendService } from "./BackendService";
import { status } from '../pluginState';


// Position 1 puts Browser first in the Steam menu, LAST_MENU_POSITION after the last entry
export const LAST_MENU_POSITION = 99

export enum SearchEngine {
    GOOGLE,
    BING,
    YAHOO,
    CUSTOM,
    DUCKDUCKGO
}

interface Settings {
    homeUrl?: string
    defaultTabs: string[]
    searchEngine?: SearchEngine
    seenWarning?: boolean
    menuPosition: number
    customSearchUrl?: string
    showTabs?: boolean
    /** Moves the system's mouse cursor. Off draws one in the page. */
    systemPointer?: boolean
    /** Block ads, on unless turned off */
    adblock?: boolean
    allowAds?: string[]
    pointerSpeed?: number
    recent?: { url: string, title: string, icon?: string }[]
    shortcuts?: { url: string, title: string, icon?: string }[]
    /** Apps shown first in the launcher */
    favoriteApps?: string[]
    /** Apps that start without the graphics chip, or not, where the user said so */
    softwareApps?: { [id: string]: boolean }
    /** Sections of the home page in their order, and those not shown */
    homeOrder?: string[]
    homeHidden?: string[]
    /** Search suggestions, on unless turned off */
    suggestions?: boolean
    /** Names of shortcuts, for when they are gone and only their files are left */
    shortcutNames?: { [id: string]: string }
    /** Folders with a button at the top of the file manager */
    pinnedFolders?: string[]
    fileSort?: { by: 'auto' | 'name' | 'date' | 'size' | 'type', reverse: boolean }
    /** Apps to open kinds of links and files in without asking */
    openWith?: { [kind: string]: { id: string, name: string } }
    /** Shortcuts that only exist while an app runs */
    temporaryShortcuts?: number[]
    /** Ask sites for their dark look, on unless turned off */
    darkSites?: boolean
    /** Darken sites that have no dark look */
    forceDark?: boolean
}

interface History {
    [key: string]: string
}

interface BackendLoadArgs {
    manager: SaveDataSetType
}

interface BackendSaveSettingArgs {
    key: keyof Settings
    value: Settings[BackendSaveSettingArgs['key']]
}

type SaveDataSetType = 'settings' | 'favorites' | 'history'

interface BackendSaveDataArgs {
    manager: SaveDataSetType
    data: Settings | Favorites | History
}

export class SettingsManager {
    settings: Settings
    favorites: Favorites
    history: History
    settingsLoaded: boolean
    favoritesLoaded: boolean
    historyLoaded: boolean
    settingsLoad: Promise<ServerResponse<Settings>> | undefined
    historyLoad: Promise<ServerResponse<History>> | undefined
    favoritesLoad: Promise<ServerResponse<Favorites>> | undefined

    constructor() {
        this.settingsLoaded = false
        this.favoritesLoaded = false
        this.historyLoaded = false
        this.settings = { defaultTabs: ['home'], menuPosition: 3 }
        this.favorites = {}
        this.history = {}
    }

    init() {
        this.load()
    }

    load() {
        if (!backendService.serverApi) throw new Error('The Server API has not been initialized')
        this.settingsLoad = backendService.serverApi.callPluginMethod<BackendLoadArgs, Settings>('load', { manager: 'settings' })
        this.favoritesLoad = backendService.serverApi.callPluginMethod<BackendLoadArgs, Favorites>('load', { manager: 'favorites' })
        this.historyLoad = backendService.serverApi.callPluginMethod<BackendLoadArgs, History>('load', { manager: 'history' })
        this.settingsLoad.then(({ success, result }) => {
            if (success) {
                if (Object.keys(result).length === 0) {
                    this.saveDataSet('settings')
                } else {
                    this.settings = result
                    if (!result.menuPosition) {
                        this.settings.menuPosition = 3
                        this.saveDataSet('settings')
                    } else if (result.menuPosition === 9) {
                        // 9 used to mean last, but with other plugins' entries in the menu it can be a real spot now
                        this.settings.menuPosition = LAST_MENU_POSITION
                        this.saveDataSet('settings')
                    }
                    status.noTabBar = !this.settings.showTabs
                }
                this.settingsLoaded = true
            }
            else errorN('Settings Manager', 'Failed to load settings')
        })
        this.favoritesLoad.then(({ success, result }) => {
            if (success) {
                this.favorites = result
                this.favoritesLoaded = true
            }
            else errorN('Settings Manager', 'Failed to load favorites')
        })
        this.historyLoad.then(({ success, result }) => {
            if (success) {
                this.history = result
                this.historyLoaded = true
            }
            else errorN('Settings Manager', 'Failed to load history')
        })
    }

    saveSetting(settingName: keyof Settings) {
        backendService.serverApi!.callPluginMethod<BackendSaveSettingArgs>('save_setting', { key: settingName, value: this.settings[settingName] })
    }

    setSetting<Setting extends keyof Settings>(settingName: Setting, value: Settings[Setting]) {
        this.settings[settingName] = value
        this.saveSetting(settingName)
    }

    saveDataSet(dataSet: SaveDataSetType) {
        backendService.serverApi!.callPluginMethod<BackendSaveDataArgs>('save_data', { manager: dataSet, data: this[dataSet] })
    }
}

export const settingsManager = new SettingsManager()