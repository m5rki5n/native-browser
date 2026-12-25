import { PanelSection, PanelSectionRow, Field, GamepadEvent, GamepadButton, showModal, ButtonItem, DropdownItem, ToggleField, SliderField } from "decky-frontend-lib";
import { VFC, useEffect, useMemo, useState } from "react";
import { host } from "../classes/Host";
import { pointer } from "../classes/Pointer";
import { tabManager } from "../classes/TabManager";
import { homeToken } from "../init";
import { LAST_MENU_POSITION, SearchEngine, settingsManager } from "../classes/SettingsManager";
import { readMenuEntries } from '../patches/menuPatch';
import { ReorderableEntry, ReorderableList } from "./ReorderableListModified";
import { ConfirmDeleteDefaultTabModal } from "./ConfrimationModals";
import { EnhancedSelector } from './generic/EnhancedSelector';
import { status } from '../pluginState';
import { kindName } from './OpenWithModal';
import { ProblemSection } from './ProblemSection';
import { UpdateSection } from './UpdateSection';
import { rerenderBrowser } from './TabbedBrowser';
import { killBrowser, openUrl } from '../lib/utils';
import { CustomSearchUrlModal } from './CustomSearchUrlModal';

/**
 * One option per spot between the entries you can see in the Steam menu. Entries a theme hides are skipped: Browser
 * goes above the next visible entry either way.
 */
function readMenuPositionOptions() {
    const entries = readMenuEntries()?.filter((entry) => entry.visible)
    if (!entries?.length) {
        // The menu couldn't be read: plain numbers for Steam's 8 entries
        return [
            ...Array.from({ length: 8 }, (_, i) => ({ data: i + 1, label: `${i + 1}` })),
            { data: LAST_MENU_POSITION, label: '9' },
        ]
    }
    return [
        ...entries.map((entry, i) => ({ data: entry.position, label: `${i + 1}` })),
        { data: LAST_MENU_POSITION, label: `${entries.length + 1}` },
    ]
}

export const QAMContent: VFC = ({ }) => {
    const [isRunning, setIsRunning] = useState(status.running)
    // Read when the panel opens, so it matches the menu as it is now
    const [menuPositionOptions] = useState(readMenuPositionOptions)
    const [menuPosition, setMenuPosition] = useState(settingsManager.settings.menuPosition)
    // A saved position above a hidden entry shows as the next visible spot, where Browser actually appears
    const selectedMenuPosition = menuPositionOptions.find((option) => option.data >= menuPosition) ?? menuPositionOptions[menuPositionOptions.length - 1]
    const [, refresh] = useState(0)
    useEffect(() => {
        const timer = setInterval(() => refresh(n => n + 1), 1500)
        return () => clearInterval(timer)
    }, [])
    const defaultTabItems = useMemo(() => {
        const items: ReorderableEntry<{ tab: string }>[] = []
        for (let i = 0; i < settingsManager.settings.defaultTabs.length; i++) {
            const tab = settingsManager.settings.defaultTabs[i]
            const label = tab === 'home' ? 'Home Page' : tab
            items.push(
                {
                    description: (
                        <div style={{ wordBreak: 'break-all', marginTop: '-8px' }}>
                            {label}
                        </div>),
                    data: {
                        tab: tab
                    },
                    position: i
                }
            )
        }
        return items
    }, [settingsManager.settings.defaultTabs.length])

    return (
        <>
            {!settingsManager.settingsLoaded ?
                (<PanelSection title='Loading Settings'>
                    <div style={{ display: 'flex', justifyContent: 'center' }}>
                        <img alt="Loading..." src="/images/steam_spinner.png" style={{ width: '50%' }} />
                    </div>
                </PanelSection>) :
                <>
                    <PanelSection title='Home Page' >
                        <PanelSectionRow >
                            <Field
                                focusable={true}
                                description={
                                    <div style={{ wordBreak: 'break-all', marginTop: '-8px' }}>
                                        {settingsManager.settings.homeUrl || 'Built-in home page'}
                                    </div>
                                }
                                onOptionsActionDescription={status.running ? 'Open in New Tab' : ''}
                                onOKActionDescription={status.running ? 'Open in Current Tab' : 'Open'}
                                onOKButton={() => openUrl(settingsManager.settings.homeUrl || homeToken)}
                                onOptionsButton={() => { openUrl(settingsManager.settings.homeUrl || homeToken, true) }}
                            />
                        </PanelSectionRow>
                        {settingsManager.settings.homeUrl && <PanelSectionRow>
                            <ButtonItem layout='below' onClick={() => { settingsManager.setSetting('homeUrl', undefined); refresh(n => n + 1) }}>
                                Use Built-in Home Page
                            </ButtonItem>
                        </PanelSectionRow>}
                    </PanelSection>
                    <UpdateSection />
                    {!!Object.keys(settingsManager.settings.openWith ?? {}).length && <PanelSection title='Always Open In'>
                        {Object.entries(settingsManager.settings.openWith!).map(([kind, app]) => <PanelSectionRow key={kind}>
                            <ButtonItem layout='below' description={`${kindName(kind)}. Press to ask again.`} onClick={() => {
                                const { [kind]: _, ...rest } = settingsManager.settings.openWith!
                                settingsManager.setSetting('openWith', rest)
                                refresh(n => n + 1)
                            }}>{app.name}</ButtonItem>
                        </PanelSectionRow>)}
                    </PanelSection>}
                    <PanelSection title='Browsing'>
                        <PanelSectionRow>
                            <ToggleField label='Block ads and trackers' description={'Uses uBlock Origin\'s filter lists'}
                                checked={settingsManager.settings.adblock !== false}
                                onChange={checked => { settingsManager.setSetting('adblock', checked); tabManager.sendSettings(); refresh(n => n + 1) }} />
                        </PanelSectionRow>
                        <PanelSectionRow>
                            <ToggleField label='Dark websites' description='Sites that have a dark look use it'
                                checked={settingsManager.settings.darkSites !== false}
                                onChange={checked => { settingsManager.setSetting('darkSites', checked); tabManager.sendSettings(); refresh(n => n + 1) }} />
                        </PanelSectionRow>
                        <PanelSectionRow>
                            <ToggleField label='Darken everything' description='For sites without a dark look. Can look odd on some.'
                                checked={!!settingsManager.settings.forceDark}
                                onChange={checked => { settingsManager.setSetting('forceDark', checked); tabManager.sendSettings(); refresh(n => n + 1) }} />
                        </PanelSectionRow>
                        <PanelSectionRow>
                            <ToggleField label='System mouse cursor' description='Smoothest. Turn off if the cursor does not move.'
                                checked={settingsManager.settings.systemPointer !== false}
                                onChange={checked => { settingsManager.setSetting('systemPointer', checked); tabManager.sendSettings(); refresh(n => n + 1) }} />
                        </PanelSectionRow>
                        <PanelSectionRow>
                            <SliderField label='Pointer speed' min={50} max={250} step={10} showValue={true} valueSuffix='%'
                                value={Math.round((settingsManager.settings.pointerSpeed ?? 1) * 100)}
                                onChange={value => { settingsManager.setSetting('pointerSpeed', value / 100); tabManager.sendSettings(); refresh(n => n + 1) }} />
                        </PanelSectionRow>
                    </PanelSection>
                    <ProblemSection />
                    <PanelSection title="Default Tabs">
                        <PanelSectionRow style={{ marginLeft: '-16px', marginRight: '-16px' }}>
                            <ReorderableList<{ tab: string }>
                                entries={defaultTabItems}
                                onSave={(entries) => {
                                    settingsManager.setSetting('defaultTabs', entries.map((entry) => entry.data!.tab))
                                }}
                                onButtonPress={(evt: GamepadEvent, entry: ReorderableEntry<{ tab: string }>) => {
                                    const tab = entry.data!.tab
                                    switch (evt.detail.button) {
                                        case GamepadButton.SECONDARY:
                                            if (tab !== 'home') {
                                                const closeModal = () => { }
                                                showModal(<ConfirmDeleteDefaultTabModal index={entry.position} closeModal={closeModal} />)
                                            }
                                            break
                                        case GamepadButton.OK:
                                            openUrl(tab)
                                            break
                                        case GamepadButton.OPTIONS:
                                            openUrl(tab, true)
                                    }
                                }}
                                reorderButton={GamepadButton.START}
                                saveOrderOnOk={true}
                                fieldProps={{
                                    onSecondaryActionDescription: 'Delete',
                                    onOptionsActionDescription: status.running ? 'Open in New Tab' : '',
                                    onOKActionDescription: status.running ? 'Open in Current Tab' : 'Open'
                                }}
                            />
                        </PanelSectionRow>
                    </PanelSection>
                    <PanelSection title='Search Engine' >
                        <PanelSectionRow>
                            <DropdownItem
                                bottomSeparator={settingsManager.settings.searchEngine === SearchEngine.CUSTOM ? 'none' : 'standard'}
                                layout='below'
                                rgOptions={[
                                    { label: 'Google', data: SearchEngine.GOOGLE },
                                    { label: 'Bing', data: SearchEngine.BING },
                                    { label: 'DuckDuckGo', data: SearchEngine.DUCKDUCKGO },
                                    { label: 'Yahoo', data: SearchEngine.YAHOO },
                                    { label: 'Custom', data: SearchEngine.CUSTOM }
                                ]}
                                selectedOption={settingsManager.settings.searchEngine ?? SearchEngine.GOOGLE}
                                onChange={(option) => {
                                    settingsManager.setSetting('searchEngine', option.data)
                                }}
                            />
                        </PanelSectionRow>
                        {settingsManager.settings.searchEngine === SearchEngine.CUSTOM && <>
                            <PanelSectionRow>
                                <ButtonItem
                                    description={settingsManager.settings.customSearchUrl}
                                    onClick={() => showModal(<CustomSearchUrlModal value={settingsManager.settings.customSearchUrl ?? ''} onSave={url => settingsManager.setSetting('customSearchUrl', url)} />)}
                                    layout='below'
                                >
                                    Edit Custom Url
                                </ButtonItem>
                            </PanelSectionRow>
                        </>}
                    </PanelSection>
                    <PanelSection title='Tabs'>
                        <PanelSectionRow>
                            <ToggleField
                                label='Show Tab Row'
                                description='With this off, L1 and R1 still switch tabs'
                                checked={!!settingsManager.settings.showTabs}
                                onChange={checked => {
                                    settingsManager.setSetting('showTabs', checked)
                                    status.noTabBar = !checked
                                    rerenderBrowser()
                                }}
                            />
                        </PanelSectionRow>
                    </PanelSection>
                    <PanelSection title='Menu Position' >
                        <PanelSectionRow>
                            <Field label={
                                <div style={{ width: '100%' }}>
                                    <EnhancedSelector
                                        rgOptions={menuPositionOptions}
                                        onChange={option => {
                                            settingsManager.setSetting('menuPosition', option.data)
                                            setMenuPosition(option.data)
                                        }}
                                        selectedOption={selectedMenuPosition.data}
                                        fullWidth={true}
                                    />
                                </div>}
                            />
                        </PanelSectionRow>
                    </PanelSection>

                </>
            }
            <PanelSection title='Status'>
                <PanelSectionRow>
                    <Field focusable={true} description={<div>
                        <div>Helper: {host.status}{host.status === 'failed' || host.status === 'stopped' ? ` (${host.detail})` : ''}</div>
                        <div>Stick input: {pointer.source}</div>
                        <div>Pointer: {pointer.mode}</div>
                        <div>Controller: {tabManager.pageInput.owner || 'not in use'}</div>
                        <div>Page script: {tabManager.script}</div>
                        <div>Pages connected: {tabManager.tabHandlers.filter(tab => tab.hasTarget).length} of {tabManager.tabHandlers.length}</div>
                    </div>} />
                </PanelSectionRow>
            </PanelSection>
            <PanelSection title='other'>
                <PanelSectionRow>
                    <ButtonItem layout='below' onClick={() => openUrl('localhost:8080', true)}>
                        Open Inspector
                    </ButtonItem>
                </PanelSectionRow>
                <PanelSectionRow>
                    <ButtonItem
                        disabled={!isRunning}
                        layout='below'
                        onClick={() => killBrowser(() => setIsRunning(false))}
                    >
                        Kill Browser
                    </ButtonItem>
                </PanelSectionRow>
                <PanelSectionRow>
                    <Field focusable={true} description='Based on Web Browser by Jesse Bofill (github.com/jessebofill/DeckWebBrowser) and Master Browser by Vincent.' />
                </PanelSectionRow>
            </PanelSection>
        </>
    );
};