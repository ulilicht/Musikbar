import { invoke } from '@tauri-apps/api/core';
import { getVersion } from '@tauri-apps/api/app';
import { load } from '@tauri-apps/plugin-store';
import { enable, disable, isEnabled } from '@tauri-apps/plugin-autostart';
import { open } from '@tauri-apps/plugin-shell';

// Store promise - initialized lazily and shared across concurrent callers
let storePromise = null;
let tokenMigrationPromise = null;

async function getStore() {
    if (!storePromise) {
        storePromise = load('settings.json', { autoSave: true }).catch((err) => {
            storePromise = null;
            throw err;
        });
    }
    return storePromise;
}

async function runTokenMigration(store) {
    let token = null;
    let keychainReadOk = false;

    try {
        token = await invoke('get_token');
        keychainReadOk = true;
    } catch (err) {
        console.warn('Failed to read token from macOS Keychain:', err);
    }

    const hasLegacy = await store.has('musicAssistantToken');
    const legacyToken = hasLegacy ? await store.get('musicAssistantToken') : undefined;
    const trimmedLegacy = typeof legacyToken === 'string' ? legacyToken.trim() : '';

    if (keychainReadOk) {
        if (hasLegacy) {
            if (!token && trimmedLegacy) {
                try {
                    await invoke('set_token', { token: trimmedLegacy });
                    token = trimmedLegacy;
                    await store.delete('musicAssistantToken');
                    await store.save();
                } catch (err) {
                    console.warn('Failed to migrate token to macOS Keychain:', err);
                    return trimmedLegacy;
                }
            } else {
                await store.delete('musicAssistantToken');
                await store.save();
            }
        }
        return token || undefined;
    }

    return trimmedLegacy || undefined;
}

async function loadTokenWithMigration(store) {
    if (!tokenMigrationPromise) {
        tokenMigrationPromise = runTokenMigration(store).finally(() => {
            tokenMigrationPromise = null;
        });
    }
    return tokenMigrationPromise;
}

export const api = {
    getSettings: async (forceReload = false, includeToken = true) => {
        const store = await getStore();
        if (forceReload) {
            try {
                await store.reload();
            } catch (e) {
                console.warn('Failed to reload store from disk', e);
            }
        }
        // Replicate logic: read from store, return defaults if missing
        const musicAssistantUrl = await store.get('musicAssistantUrl');
        const musicAssistantToken = includeToken ? await loadTokenWithMigration(store) : undefined;
        const favouritesSource = (await store.get('favouritesSource')) || 'recents';
        const shownShortcuts = (await store.get('shownShortcuts')) || { ma: true, spotify: true, apple: false };
        const autostart = await isEnabled();

        return {
            musicAssistantUrl,
            musicAssistantToken,
            favouritesSource,
            shownShortcuts,
            autostart
        };
    },

    saveSettings: async (settings) => {
        const store = await getStore();
        if (settings.musicAssistantUrl !== undefined) await store.set('musicAssistantUrl', settings.musicAssistantUrl);
        if (settings.musicAssistantToken !== undefined) {
            const trimmedToken = typeof settings.musicAssistantToken === 'string'
                ? settings.musicAssistantToken.trim()
                : '';
            if (trimmedToken) {
                await invoke('set_token', { token: trimmedToken });
            } else {
                await invoke('delete_token');
            }
            if (await store.has('musicAssistantToken')) {
                await store.delete('musicAssistantToken');
            }
        }
        if (settings.favouritesSource !== undefined) await store.set('favouritesSource', settings.favouritesSource);
        if (settings.shownShortcuts !== undefined) await store.set('shownShortcuts', settings.shownShortcuts);
        
        if (settings.autostart !== undefined) {
            try {
                const current = await isEnabled();
                if (settings.autostart && !current) {
                    await enable();
                } else if (!settings.autostart && current) {
                    await disable();
                }
            } catch (err) {
                console.error('[api.saveSettings] Failed to set autostart:', err);
                throw err;
            }
        }

        await store.save();
        
        // Emit event so other windows (or this one) can update without leaking the token
        const { musicAssistantToken, ...safeSettings } = settings;
        const { emit } = await import('@tauri-apps/api/event');
        await emit('settings-updated', {
            ...safeSettings,
            ...(musicAssistantToken !== undefined ? { tokenUpdated: true } : {})
        });
        
        return true;
    },

    openExternal: async (url) => {
        await open(url);
    },

    openSpotify: async () => {
         await invoke('open_spotify');
    },

    openAppleMusic: async () => {
        await invoke('open_apple_music');
    },
    
    openSettings: async () => {
        await invoke('open_settings');
    },

    onSettingsUpdated: async (callback) => {
        const { listen } = await import('@tauri-apps/api/event');
        const unlisten = await listen('settings-updated', callback);
        return unlisten; 
    },

    onPopoverOpened: async (callback) => {
        const { listen } = await import('@tauri-apps/api/event');
        const unlisten = await listen('popover-opened', callback);
        return unlisten;
    },

    getAppVersion: async () => {
        return await getVersion();
    }
};
