import { definePlugin, ServerAPI, staticClasses } from "decky-frontend-lib";
import { routePath, SP_Window } from "./init";
import { QAMContent } from "./components/QAMContent";
import { PluginIcon } from "./components/native-components/PluginIcon";
import { appendStyles } from "./components/styling";
import { TabbedBrowser } from "./components/TabbedBrowser";
import { tabManager } from "./classes/TabManager";
import { patchMenu } from "./patches/menuPatch";
import { settingsManager } from "./classes/SettingsManager";
import { favoritesManager } from "./classes/FavoritesManager";
import { patchSearchBar, searchBarState, unpatchSearchBar } from "./patches/searchBarPatch";
import { backendService } from "./classes/BackendService";
import { host } from './classes/Host';
import { pointer } from './classes/Pointer';
import { PageInput } from './classes/PageInput';
import { externalApps } from './classes/ExternalApps';
import { updates } from './classes/Updates';
import { askAboutFreeze } from './components/ProblemSection';
import { rememberShortcuts } from './components/StoragePage';
import { toaster } from './lib/toaster';
import { status } from './pluginState';
import { initApi, removeApi } from './classes/Api';
import { registerForOnResumeFromSuspend } from './lib/SleepManager';

export default definePlugin((serverApi: ServerAPI) => {
    backendService.init(serverApi)
    toaster.init(serverApi)
    host.listen(tabManager.onHostMessage)
    settingsManager.init()
    favoritesManager.init()
    // Settings decide whether ads are blocked, so load them before connecting
    settingsManager.settingsLoad!.then(() => host.start(), () => host.start())
    initApi();
    settingsManager.settingsLoad!.then(() => externalApps.cleanUp())
    const stopUpdates = updates.start()
    askAboutFreeze()
    const nameTimer = setTimeout(rememberShortcuts, 60000)

    appendStyles(SP_Window)
    serverApi.routerHook.addRoute(routePath, () => { return <TabbedBrowser tabManager={tabManager} /> })
    // Wait for the saved menu position: the backend can take a few seconds to answer after a reload
    let unloaded = false
    const unwatchFocusedApp = PageInput.watchFocusedApp()
    let unpatchMenu = () => { }
    const patchMenuWhenReady = () => { if (!unloaded) unpatchMenu = patchMenu() }
    settingsManager.settingsLoad!.then(patchMenuWhenReady, patchMenuWhenReady)
    patchSearchBar()
    const unregisterOnResume = registerForOnResumeFromSuspend(patchSearchBar).unregister
    const unregisterForAppLifetime = SteamClient.GameSessions.RegisterForAppLifetimeNotifications(patchSearchBar).unregister
    const unregisterForAppOvelay = SteamClient.Overlay.RegisterForOverlayActivated(() => { if (searchBarState.useFallbackSearch) patchSearchBar() }).unregister;
    return {
        title: <div className={staticClasses.Title}>Native Browser</div>,
        content: <QAMContent />,
        icon: <PluginIcon size='1em' />,
        onDismount() {
            if (status.running) tabManager.closeAllTabs()
            status.running = false
            pointer.setEnabled(false)
            unwatchFocusedApp?.()
            host.stop()
            stopUpdates()
            clearTimeout(nameTimer)
            externalApps.stop()
            serverApi.routerHook.removeRoute(routePath);
            unloaded = true
            unpatchMenu()
            unpatchSearchBar()
            unregisterOnResume()
            unregisterForAppLifetime()
            unregisterForAppOvelay()
            removeApi();
        },
    };
});


