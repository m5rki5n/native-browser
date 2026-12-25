import { Router, getReactRoot } from "decky-frontend-lib";
// import { name } from '../plugin.json'

export const pluginName = 'Native Browser'
export const routePath = '/nativebrowser'
/** Shows the built-in home page instead of a website */
export const homeToken = 'home'

export const windowRouter = Router.WindowStore?.GamepadUIMainWindowInstance
export const SP_Window = windowRouter?.BrowserWindow
export const getReactTree = () => getReactRoot(document.getElementById('root') as any)


