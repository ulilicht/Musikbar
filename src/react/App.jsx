import React from 'react';
import './App.css';
import MenuBarContainer from "./MenuBarContainer/MenuBarContainer";
import ErrorBoundary from "./ErrorBoundary/ErrorBoundary";
import Settings from './Settings';
import MusicAssistantClient from './MusicAssistantClient';
import { api } from './api/tauri';
import { resolveAutoSelectedZone } from './utils/zoneSelection.mjs';
import { Settings as SettingsIcon, RotateCw } from 'react-feather';

class App extends React.Component {
    constructor(props) {
        super(props);
        this.musicAssistant = null; // Will init after config load
        this.shouldAutoSelectOnNextState = true;
        this.pendingAutoSelectPreviousZone = null;
        this.unlistenSettings = null;
        this.unlistenPopoverOpened = null;
        this.isUnmounted = false;
        this.boundHandleHashChange = this.handleHashChange.bind(this);
        this.currentSelectedZoneUdn = '';
        this.state = {
            view: window.location.hash === '#settings' ? 'settings' : 'loading', // 'loading' | 'main' | 'settings' | 'setup_required' | 'error'
            isReady: false,
            config: null,
            selectedZoneUdn: '',
            nowPlaying: {},
            availableZones: [],
            leavingZoneUdns: [],
            favourites: [],
            error: null
        };
    }

    componentDidMount() {
        this.isUnmounted = false;

        // Listen for route changes (hash)
        window.addEventListener('hashchange', this.boundHandleHashChange);

        if (window.location.hash === '#settings') {
            return;
        }
        
        // Listen for config updates
        api.onSettingsUpdated((event) => {
            const shouldReloadToken = !this.state.config?.musicAssistantToken || Boolean(event?.payload?.tokenUpdated);
            this.loadConfig(false, true, shouldReloadToken);
        }).then(unlisten => {
            if (this.isUnmounted) {
                unlisten();
            } else {
                this.unlistenSettings = unlisten;
            }
        });

        // Verify connection liveness and refresh state whenever the menubar popover opens
        api.onPopoverOpened(() => {
            this.handlePopoverOpened();
        }).then(unlisten => {
            if (this.isUnmounted) {
                unlisten();
            } else {
                this.unlistenPopoverOpened = unlisten;
            }
        });

        // Initial load
        this.handleHashChange();
        this.loadConfig();
    }
    
    componentWillUnmount() {
         this.isUnmounted = true;
         window.removeEventListener('hashchange', this.boundHandleHashChange);
         if (this.unlistenSettings) this.unlistenSettings();
         if (this.unlistenPopoverOpened) this.unlistenPopoverOpened();
         if (this.musicAssistant) {
             this.musicAssistant.disconnect();
         }
    }

    getPreviousZonePreference() {
        return {
            udn: this.currentSelectedZoneUdn || this.state.selectedZoneUdn || localStorage.selectedZoneUdn || '',
            name: localStorage.selectedZoneName || ''
        };
    }

    async handlePopoverOpened() {
        if (this.state.view === 'settings' || this.state.view === 'setup_required') {
            return;
        }
        if (!this.musicAssistant || this.musicAssistant.authFailed) {
            return;
        }

        const previousZone = this.getPreviousZonePreference();
        this.pendingAutoSelectPreviousZone = previousZone;
        this.shouldAutoSelectOnNextState = true;

        // Immediately apply optimistic auto-selection on cached zones to avoid UI flash
        if (this.state.isReady && this.state.availableZones.length > 0) {
            const optimisticZone = resolveAutoSelectedZone(this.state.availableZones, previousZone);
            const currentUdn = this.currentSelectedZoneUdn || this.state.selectedZoneUdn;
            if (optimisticZone && optimisticZone.udn !== currentUdn) {
                this.setZone(optimisticZone, { isAutoSelect: true });
            }
        }

        const wasInError = this.state.view === 'error';
        if (wasInError) {
            this.setState({ view: 'loading', error: null });
        }

        const result = await this.musicAssistant.verifyConnectionAndRefresh();
        if (!this.isUnmounted && wasInError && result?.ok) {
            this.setState({ view: 'main', isReady: true, error: null }, () => {
                this.musicAssistant?.emitState('refresh');
            });
        }
    }

    handleHashChange() {
        const hash = window.location.hash;
        if (hash === '#settings') {
            this.setState({ view: 'settings' });
        } else {
            // Only switch back to main if we have config, otherwise check config again
             if (this.state.view === 'settings') {
                 // Potentially reloading main view
                 this.loadConfig(false, true);
             }
        }
    }

    retryConnection() {
        this.setState({ view: 'loading', error: null, isReady: false });
        this.loadConfig(true, true);
    }

    async loadConfig(forceReconnect = false, forceReloadStore = false, includeToken = true) {
        if (this.state.view === 'settings' || window.location.hash === '#settings') {
            return;
        }

        let settings;
        try {
            settings = await api.getSettings(forceReloadStore, includeToken);
        } catch (err) {
            console.error('Failed to load settings:', err);
            return;
        }
        if (!includeToken) {
            settings.musicAssistantToken = this.state.config?.musicAssistantToken;
        }
        const oldConfig = this.state.config;
        const credentialsChanged = !oldConfig || 
            oldConfig.musicAssistantUrl !== settings.musicAssistantUrl || 
            oldConfig.musicAssistantToken !== settings.musicAssistantToken;
        const sourceChanged = !oldConfig || oldConfig.favouritesSource !== settings.favouritesSource;

        this.setState({ config: settings }, () => {
            if (this.state.isReady && sourceChanged) {
                this.loadFavourites();
            }
        });

        if (this.state.view === 'settings') return;

        if (settings.musicAssistantUrl && settings.musicAssistantToken) {
            // We have config, initialize MA only if credentials changed, explicitly forced, or in error state
            const shouldForce = forceReconnect || credentialsChanged || this.state.view === 'error';
            this.initializeClient(settings.musicAssistantUrl, settings.musicAssistantToken, shouldForce);
        } else {
            if (this.musicAssistant) {
                this.musicAssistant.disconnect();
                if (typeof this.musicAssistant.removeAllListeners === 'function') {
                    this.musicAssistant.removeAllListeners();
                }
                this.musicAssistant = null;
            }
            this.setState({ view: 'setup_required', isReady: false });
        }
    }
    
    initializeClient(url, token, forceReconnect = false) {
        if (this.musicAssistant) {
             const credentialsChanged = this.musicAssistant.url !== url || this.musicAssistant.token !== token;
             if (forceReconnect || credentialsChanged || !this.musicAssistant.isConnected) {
                 this.musicAssistant.disconnect();
                 if (typeof this.musicAssistant.removeAllListeners === 'function') {
                     this.musicAssistant.removeAllListeners();
                 }
                 this.musicAssistant = null;
             } else {
                 return; // Already active with same credentials
             }
        }
        
        this.shouldAutoSelectOnNextState = true;
        this.pendingAutoSelectPreviousZone = null;

        this.musicAssistant = new MusicAssistantClient(url, token);
        window.musicAssistant = this.musicAssistant; // For debugging

        this.musicAssistant.on('systemReady', this.handleSystemReady.bind(this));
        this.musicAssistant.on('stateChanged', this.handleStateChanged.bind(this));
        this.musicAssistant.on('connectionError', this.handleConnectionError.bind(this));
        
        this.musicAssistant.connect();
        this.setState({ view: 'loading', error: null, isReady: false });
    }

    handleSystemReady(ready) {
        console.log('EVENT: systemReady', ready);
        this.setState({ isReady: ready });
        if (ready) {
            this.setState({ view: 'main', error: null });
            this.loadFavourites();
        }
    }

    handleConnectionError(error) {
        this.setState({
            view: 'error',
            error: error,
            isReady: false
        });
    }

    handleStateChanged(stateData) {
        if (!this.state.isReady) return;

        const { players, queues, isRefresh = false } = stateData;
        const availableZones = this.mapPlayersToZones(players, queues || []);

        this.setState({ availableZones });

        // Auto-select logic on initial launch, popover open (fresh refresh), or when selected zone disappears
        const selectedZoneObj = this.getSelectedZone(availableZones);
        const shouldAutoSelect = (this.shouldAutoSelectOnNextState && isRefresh) || !selectedZoneObj;

        if (shouldAutoSelect && availableZones.length > 0) {
            const previousZone = this.pendingAutoSelectPreviousZone || this.getPreviousZonePreference();
            const autoSelectZone = resolveAutoSelectedZone(availableZones, previousZone);

            if (isRefresh) {
                this.shouldAutoSelectOnNextState = false;
                this.pendingAutoSelectPreviousZone = null;
            }

            if (autoSelectZone) {
                const currentUdn = this.currentSelectedZoneUdn || this.state.selectedZoneUdn;
                if (autoSelectZone.udn !== currentUdn) {
                    this.setZone(autoSelectZone, { isAutoSelect: true });
                } else {
                    this.loadNowPlaying(autoSelectZone);
                }
            }
        } else if (selectedZoneObj) {
            this.loadNowPlaying(selectedZoneObj);
        }
    }
    
    mapPlayersToZones(players, queues = []) {
        if (!Array.isArray(players)) {
            console.error('[App] players is not an array', players);
            return [];
        }

        // Valid player types for music playback in Musikbar
        // Non-audio entities (e.g. 'light' for Hue entertainment areas, 'visualizer', 'display', 'source', 'protocol') must not appear
        const AUDIO_PLAYER_TYPES = new Set(['player', 'stereo_pair', 'group']);

        // Collect all child player IDs across all sync groups and group players
        const syncedChildIds = new Set();
        players.forEach(pl => {
            if (pl.synced_to) {
                syncedChildIds.add(pl.player_id);
            }
            if (Array.isArray(pl.group_childs)) {
                pl.group_childs.forEach(cid => {
                    if (cid !== pl.player_id) syncedChildIds.add(cid);
                });
            }
            if (Array.isArray(pl.group_members)) {
                pl.group_members.forEach(mid => {
                    if (mid !== pl.player_id) syncedChildIds.add(mid);
                });
            }
        });

        // Map MA Player -> UI Zone
        // UI expects: { name, udn, isZone: ?, isPlaying }
        // Filter out non-audio players, disabled players, and players hidden by visibility settings
        return players.filter(p => {
             // Exclude disabled players
             if (p.enabled === false) {
                 return false;
             }

             // Only audio player types can be controlled as playback zones
             if (p.type && !AUDIO_PLAYER_TYPES.has(p.type)) {
                 return false;
             }

             // Check MA server hide_in_ui flag
             if (p.hide_in_ui === true) {
                 return false;
             }

             // Check granular hide_player_in_ui rules
             const hiddenFlags = p.hide_player_in_ui || [];
             if (hiddenFlags.includes('always')) {
                 return false;
             }
             if (!p.available && hiddenFlags.includes('when_unavailable')) {
                 return false;
             }
             if (p.powered === false && hiddenFlags.includes('when_powered_off')) {
                 return false;
             }

             // Synced child/follower players in a group should never be shown separately
             if (p.synced_to || syncedChildIds.has(p.player_id)) {
                 return false;
             }
             
             return true;
        }).map(p => {
            const queue = queues.find(q => q.queue_id === p.player_id);
            if (!queue) {
               // console.warn(`[App] No queue found for player ${p.name} (${p.player_id})`);
            }
            
            // Resolve group member names from player IDs (only actual audio players count)
            let groupMemberNames = [];
            if (Array.isArray(p.group_childs) && p.group_childs.length > 0) {
                groupMemberNames = p.group_childs
                    .map(childId => players.find(pl => pl.player_id === childId))
                    .filter(childPlayer => {
                        if (!childPlayer) return false;
                        if (childPlayer.type && !AUDIO_PLAYER_TYPES.has(childPlayer.type)) return false;
                        if (childPlayer.hide_in_ui === true) return false;
                        return true;
                    })
                    .map(childPlayer => childPlayer.name);
            }
            
            // Build display name: for groups, show all member names joined with +
            const displayName = groupMemberNames.length > 0 
                ? groupMemberNames.join(' + ')
                : p.name;
            
            return {
                name: displayName,
                udn: p.player_id,
                isZone: p.type === 'group' || p.type === 'stereo_pair',
                isGroup: (p.type === 'group' || p.type === 'stereo_pair') || (groupMemberNames.length > 0),
                isPlaying: p.state === 'playing' || p.playback_state === 'playing',
                _raw: p, // Keep raw player
                _queue: queue // Keep raw queue
            };
        }).sort((a, b) => a.name.localeCompare(b.name));
    }
    
    getSelectedZone(zones = this.state.availableZones) {
        const currentUdn = this.currentSelectedZoneUdn || this.state.selectedZoneUdn;
        return zones.find(zone => zone.udn === currentUdn);
    }
    
    resolveImageUrl(imageUrl) {
        if (!imageUrl || typeof imageUrl !== 'string') return '';
        const configuredUrl = this.state.config?.musicAssistantUrl;
        if (!configuredUrl) return imageUrl;

        const cleanConfigUrl = configuredUrl.replace(/\/+$/, '');

        // Relative path: e.g. /imageproxy/...
        if (imageUrl.startsWith('/')) {
            return cleanConfigUrl + imageUrl;
        }

        // Check if the URL points to a local/private IP or localhost (often returned by MA backend)
        try {
            const urlObj = new URL(imageUrl);
            const host = urlObj.hostname;
            const isLocal = host.startsWith('192.168.') ||
                            host.startsWith('10.') ||
                            host.startsWith('172.16.') ||
                            host.startsWith('172.17.') ||
                            host.startsWith('172.18.') ||
                            host.startsWith('172.19.') ||
                            host.startsWith('172.2') ||
                            host.startsWith('172.3') ||
                            host === 'localhost' ||
                            host === '127.0.0.1';

            if (isLocal) {
                const targetObj = new URL(cleanConfigUrl);
                urlObj.protocol = targetObj.protocol;
                urlObj.hostname = targetObj.hostname;
                urlObj.port = targetObj.port;
                return urlObj.toString();
            }
        } catch (e) {
            // Not a parseable URL, return as is
        }

        return imageUrl;
    }

    loadNowPlaying(zoneObj) {
        if (!zoneObj || !zoneObj._raw) return;
        const player = zoneObj._raw;
        const queue = zoneObj._queue;
        
        // Map MA Player state to UI NowPlaying
        // { artist, track, image, isPlaying, isLoading, isMuted, volume, canPlayPause, canPlayNext }

        const features = player.supported_features || [];
        const activeSource = player.source_list?.find(s => s.id === player.active_source);
        const sourceCanPlayPause = activeSource ? Boolean(activeSource.can_play_pause) : false;
        const sourceCanNextPrevious = activeSource ? Boolean(activeSource.can_next_previous) : false;

        const isPlaying = player.state === 'playing' || player.playback_state === 'playing';
        const isPaused = player.state === 'paused' || player.playback_state === 'paused';
        const hasQueueItem = Boolean(queue && (queue.current_item || (queue.items && queue.items > 0)));

        const canPlayPause = features.includes('pause') ||
                             features.includes('play_pause') ||
                             sourceCanPlayPause ||
                             isPlaying ||
                             (isPaused && hasQueueItem);

        let canPlayNext = features.includes('next') ||
                          features.includes('next_previous') ||
                          sourceCanNextPrevious;

        // Logic to determine if we can play next based on queue if player doesn't validly report it
        if (!canPlayNext && queue) {
             const itemCount = typeof queue.items === 'number' ? queue.items : (Array.isArray(queue.items) ? queue.items.length : 0);
             const currentIndex = (queue.current_index !== undefined && queue.current_index !== null) ? queue.current_index : -1;
             if (itemCount > currentIndex + 1) {
                 canPlayNext = true;
             }
        }
        
        const metadata = this.extractMetadata(player, queue);
        // console.log('[App] Loaded metadata for', zoneObj.name, metadata);

        this.setState({
            nowPlaying: {
                // Metadata priority: Queue Item -> Player Metadata
                 ...metadata,
                
                isPlaying: isPlaying,
                isLoading: false, 
                isMuted: player.volume_muted,
                volume: player.volume_level,
                canPlayPause: canPlayPause,
                canPlayNext: canPlayNext
            }
        });
    }
    
    extractMetadata(player, queue) {
        // Check if an external source / plugin source is active (AirPlay, Spotify Connect, etc.)
        // When an external source is active, the queue contains stale data from the last MA playback,
        // but player.current_media has the actual current metadata from the source.
        const isExternalSourceActive = Boolean(
            (player.active_source && player.active_source !== player.player_id) ||
            player.current_media?.media_type === 'audio_source' ||
            player.current_media?.media_type === 'plugin_source' ||
            (queue && queue.active === false && (player.state === 'playing' || player.playback_state === 'playing'))
        );
        
        // If an external source is active, prefer player.current_media
        if (isExternalSourceActive && player.current_media) {
            const media = player.current_media;
            return {
                artist: media.artist || '',
                track: media.title || '',
                image: this.resolveImageUrl(media.image_url || '')
            };
        }
        
        // Try Queue Item for regular MA playback
        if (queue && (queue.active !== false || !isExternalSourceActive) && queue.current_item) {
            const item = queue.current_item;
            const mediaItem = item.media_item;
            const isRadio = mediaItem?.media_type === 'radio' || item.streamdetails?.media_type === 'radio';
            
            // Artist resolution: item.artist -> item.artists -> mediaItem.artists -> mediaItem.artist
            let artist = '';
            if (item.artist) {
                artist = typeof item.artist === 'string' ? item.artist : (item.artist.name || '');
            } else if (Array.isArray(item.artists) && item.artists.length > 0) {
                artist = item.artists.map(a => typeof a === 'string' ? a : (a.name || '')).filter(Boolean).join(', ');
            } else if (mediaItem) {
                if (mediaItem.artist) {
                    artist = typeof mediaItem.artist === 'string' ? mediaItem.artist : (mediaItem.artist.name || '');
                } else if (Array.isArray(mediaItem.artists) && mediaItem.artists.length > 0) {
                    artist = mediaItem.artists.map(a => typeof a === 'string' ? a : (a.name || '')).filter(Boolean).join(', ');
                }
            }
            if (!artist && item.streamdetails?.stream_metadata?.artist) {
                artist = item.streamdetails.stream_metadata.artist;
            }
            if (!artist && player.current_media?.artist) {
                artist = player.current_media.artist;
            }

            // Track title resolution: for radio, prefer current ICY stream title over station name
            let track = '';
            if (isRadio && item.streamdetails?.stream_metadata?.title) {
                track = item.streamdetails.stream_metadata.title;
            } else if (isRadio && player.current_media?.title && player.current_media?.media_type === 'radio') {
                track = player.current_media.title;
            } else {
                track = (mediaItem && mediaItem.name) || item.name || player.current_media?.title || '';
            }

            // Image resolution
            let rawImage = '';
            if (item.image) {
                rawImage = typeof item.image === 'string' ? item.image : (item.image.path || '');
            } else if (mediaItem?.metadata?.images?.length > 0) {
                rawImage = mediaItem.metadata.images[0].path || '';
            } else if (item.streamdetails?.stream_metadata?.image_url) {
                rawImage = item.streamdetails.stream_metadata.image_url;
            } else if (player.current_media?.image_url) {
                rawImage = player.current_media.image_url;
            }

            return {
                artist: artist || '',
                track: track || '',
                image: this.resolveImageUrl(rawImage)
            };
        }
        
        // Fallback to player current_media
        const media = player.current_media;
        if (!media) return { artist: '', track: '', image: '' };
        
        return {
            artist: media.artist || '',
            track: media.title || '',
            image: this.resolveImageUrl(media.image_url || '')
        };
    }

    loadFavourites() { // Renamed from loadRecentlyPlayed to be more generic, though logic inside needs update
        const source = this.state.config?.favouritesSource || 'recents';
        
        // Map settings values to recommendation category IDs
        const categoryMap = {
            'recents': 'recently_played',
            'radio': 'favorite_radio',
            'favorites_playlist': 'favorite_playlists',
            'random_artist': 'random_artists'
        };
        
        const categoryId = categoryMap[source] || 'recently_played';
        const limit = 20;

        this.musicAssistant.getRecommendationsByCategory(categoryId, limit).then(items => {
             // Map to favorites format: { name, image, id, class }
             // MA items have different image locations:
             // - Recently played: item.image (string or { path, ... })
             // - Library items (radios, playlists, artists): item.metadata.images (array of { path, type, ... })
             const mapped = items.map(item => {
                 let rawImagePath = '';
                 if (item.image) {
                     rawImagePath = typeof item.image === 'string' ? item.image : (item.image.path || '');
                 } else if (item.metadata?.images?.length > 0) {
                     rawImagePath = item.metadata.images[0].path || '';
                 }
                 const imageUrl = this.resolveImageUrl(rawImagePath);
                 
                 return {
                     name: item.name,
                     image: imageUrl,
                     id: item.item_id || item.uri, // Some items might not have item_id
                     uri: item.uri, // Use URI for playing back
                     class: item.media_type, // reusing 'class' field for media type
                     _mediaItem: item // Store full object for play_media to expand albums/playlists
                 };
             });
             
             this.setState({ favourites: mapped });
        }).catch(e => {
            console.error('Failed to load favourites', e);
            this.setState({ favourites: [] });
        });
    }

    // --- Actions ---

    setMute() {
        const zone = this.getSelectedZone();
        if (zone && this.musicAssistant) {
            this.musicAssistant.setMute(zone.udn, !this.state.nowPlaying.isMuted).catch(err => {
                console.warn('[App] Failed to set mute:', err.message);
            });
        }
    }

    playFavourite(item) {
        // Playing a media item (track/album/playlist) on the current player
        const zone = this.getSelectedZone();
        if (!zone) return;
        
        // Pass full media object for albums/playlists to expand tracks
        // Fallback to URI for items without stored object
        const media = item._mediaItem || item.uri || item.id;
        
        this.musicAssistant.sendCommand('player_queues/play_media', { 
            queue_id: zone.udn, 
            media: media
        }).catch(e => {
            console.error('Failed to play media', e);
        });
    }

    setZone(zone, options = {}) {
        if (!zone) return;
        if (!options.isAutoSelect) {
            this.shouldAutoSelectOnNextState = false;
            this.pendingAutoSelectPreviousZone = null;
        }
        const targetUdn = typeof zone === 'string' ? zone : zone.udn;
        this.currentSelectedZoneUdn = targetUdn;
        this.setState({ selectedZoneUdn: targetUdn });
        const freshestZone = (typeof zone === 'object' && zone._raw)
            ? zone
            : (this.state.availableZones.find(z => z.udn === targetUdn) || zone);
        if (freshestZone) {
            if (freshestZone.udn) {
                localStorage.selectedZoneUdn = freshestZone.udn;
            }
            if (freshestZone.name) {
                localStorage.selectedZoneName = freshestZone.name;
            }
            this.loadNowPlaying(freshestZone);
        }
    }

    setVolume(targetVolume) {
        const zone = this.getSelectedZone();
        if (zone && this.musicAssistant) {
            this.musicAssistant.setVolume(zone.udn, targetVolume).catch(err => {
                console.warn('[App] Failed to set volume:', err.message);
            });
        }
    }

    setPause() {
        const zone = this.getSelectedZone();
        if (zone && this.musicAssistant) {
            this.musicAssistant.playPause(zone.udn).catch(err => {
                console.warn('[App] Failed to toggle play/pause:', err.message);
            });
        }
    }

    setNext() {
        const zone = this.getSelectedZone();
        if (zone && this.musicAssistant) {
            this.musicAssistant.next(zone.udn).catch(err => {
                console.warn('[App] Failed to play next track:', err.message);
            });
        }
    }

    joinZone(targetZone) {
        const selectedZone = this.getSelectedZone();
        if (!selectedZone || !targetZone || !this.musicAssistant) return;

        const player = targetZone._raw;
        const playerIdsToJoin = [];

        if (Array.isArray(player?.group_childs)) {
            player.group_childs.forEach(id => {
                if (id && !playerIdsToJoin.includes(id)) {
                    playerIdsToJoin.push(id);
                }
            });
        }

        if (Array.isArray(player?.group_members)) {
            player.group_members.forEach(id => {
                if (id && !playerIdsToJoin.includes(id)) {
                    playerIdsToJoin.push(id);
                }
            });
        }

        const allPlayers = Object.values(this.musicAssistant.players || {});
        allPlayers.forEach(p => {
            if (p.synced_to === player?.player_id && !playerIdsToJoin.includes(p.player_id)) {
                playerIdsToJoin.push(p.player_id);
            }
        });

        if (player?.type !== 'group') {
            if (targetZone.udn && !playerIdsToJoin.includes(targetZone.udn)) {
                playerIdsToJoin.push(targetZone.udn);
            }
        } else if (playerIdsToJoin.length === 0) {
            if (targetZone.udn) {
                playerIdsToJoin.push(targetZone.udn);
            }
        }

        const playerIds = playerIdsToJoin.filter(id => id && id !== selectedZone.udn);
        if (playerIds.length === 0) return;

        // Trigger leaving animation on the joined target zone immediately
        this.setState(prevState => ({
            leavingZoneUdns: [...prevState.leavingZoneUdns, targetZone.udn]
        }));

        this.musicAssistant.joinPlayer(selectedZone.udn, playerIds).then(() => {
            return this.musicAssistant.sendCommand('players/all');
        }).then(freshPlayers => {
            if (Array.isArray(freshPlayers)) {
                freshPlayers.forEach(p => {
                    this.musicAssistant.players[p.player_id] = p;
                });
                this.musicAssistant.emitState();
            }
        }).catch(err => {
            console.error('Failed to join zone', err);
            // Revert animation state on error
            this.setState(prevState => ({
                leavingZoneUdns: prevState.leavingZoneUdns.filter(id => id !== targetZone.udn)
            }));
        });

        // Clean up leaving state after animation completes
        setTimeout(() => {
            this.setState(prevState => ({
                leavingZoneUdns: prevState.leavingZoneUdns.filter(id => id !== targetZone.udn)
            }));
        }, 600);
    }

    ungroupZone(zone) {
        const targetZone = zone || this.getSelectedZone();
        if (!targetZone || !this.musicAssistant) return;
        const player = targetZone._raw;
        if (!player) return;

        // Find all child players joined to this group/leader
        const children = [];
        if (Array.isArray(player.group_childs)) {
            player.group_childs.forEach(id => {
                if (id !== player.player_id) children.push(id);
            });
        }
        if (Array.isArray(player.group_members)) {
            player.group_members.forEach(id => {
                if (id !== player.player_id && !children.includes(id)) children.push(id);
            });
        }
        const allPlayers = Object.values(this.musicAssistant.players || {});
        allPlayers.forEach(p => {
            if (p.synced_to === player.player_id && !children.includes(p.player_id)) {
                children.push(p.player_id);
            }
        });

        this.musicAssistant.ungroupPlayer(player.player_id, children).then(() => {
            return this.musicAssistant.sendCommand('players/all');
        }).then(freshPlayers => {
            if (Array.isArray(freshPlayers)) {
                freshPlayers.forEach(p => {
                    this.musicAssistant.players[p.player_id] = p;
                });
                this.musicAssistant.emitState();
            }
        }).catch(err => {
            console.error('Failed to ungroup zone', err);
        });
    }

    async transferQueue(targetZone) {
        const selectedZone = this.getSelectedZone();
        if (!selectedZone || !targetZone || !this.musicAssistant) return;

        const targetUdn = typeof targetZone === 'string' ? targetZone : targetZone.udn;
        if (selectedZone.udn === targetUdn) return;

        const selectedPlayer = selectedZone._raw;
        const selectedQueue = selectedZone._queue;
        const selectedIsExternal = Boolean(
            (selectedPlayer?.active_source && selectedPlayer.active_source !== selectedPlayer.player_id) ||
            selectedPlayer?.current_media?.media_type === 'audio_source' ||
            selectedPlayer?.current_media?.media_type === 'plugin_source' ||
            (selectedQueue && selectedQueue.active === false && (selectedPlayer?.state === 'playing' || selectedPlayer?.playback_state === 'playing'))
        );
        const selectedHasQueue = Boolean(
            selectedQueue &&
            selectedQueue.active !== false &&
            (selectedQueue.current_item || (typeof selectedQueue.items === 'number' && selectedQueue.items > 0))
        );
        if (selectedIsExternal || !selectedHasQueue) {
            console.warn('[App] Cannot transfer queue: source has external audio source active or no active queue');
            return;
        }

        const targetName = targetZone.name || (this.state.availableZones.find(z => z.udn === targetUdn)?.name);

        // Optimistically select the target device and indicate loading
        this.shouldAutoSelectOnNextState = false;
        this.pendingAutoSelectPreviousZone = null;
        this.currentSelectedZoneUdn = targetUdn;
        this.setState({
            selectedZoneUdn: targetUdn,
            nowPlaying: {
                ...this.state.nowPlaying,
                isLoading: true
            }
        });
        localStorage.selectedZoneUdn = targetUdn;
        if (targetName) {
            localStorage.selectedZoneName = targetName;
        }

        try {
            await this.musicAssistant.transferQueue(selectedZone.udn, targetUdn, true);

            // Fetch fresh players and queues to guarantee up-to-date state
            const [freshPlayers, freshQueues] = await Promise.all([
                this.musicAssistant.sendCommand('players/all'),
                this.musicAssistant.fetchQueues()
            ]);

            if (Array.isArray(freshPlayers)) {
                freshPlayers.forEach(p => {
                    this.musicAssistant.players[p.player_id] = p;
                });
            }
            if (Array.isArray(freshQueues)) {
                freshQueues.forEach(q => {
                    this.musicAssistant.queues[q.queue_id] = q;
                });
            }

            const updatedZones = this.mapPlayersToZones(
                Object.values(this.musicAssistant.players),
                Object.values(this.musicAssistant.queues)
            );

            this.setState({ availableZones: updatedZones, selectedZoneUdn: targetUdn });

            const updatedTargetZone = updatedZones.find(z => z.udn === targetUdn);
            if (updatedTargetZone) {
                this.loadNowPlaying(updatedTargetZone);
            }

            this.musicAssistant.emitState();

            // Follow-up refresh to handle any delayed player state transitions
            setTimeout(async () => {
                if ((this.currentSelectedZoneUdn || this.state.selectedZoneUdn) === targetUdn) {
                    try {
                        const [laterPlayers, laterQueues] = await Promise.all([
                            this.musicAssistant.sendCommand('players/all'),
                            this.musicAssistant.fetchQueues()
                        ]);
                        if (Array.isArray(laterPlayers)) {
                            laterPlayers.forEach(p => {
                                this.musicAssistant.players[p.player_id] = p;
                            });
                        }
                        if (Array.isArray(laterQueues)) {
                            laterQueues.forEach(q => {
                                this.musicAssistant.queues[q.queue_id] = q;
                            });
                        }
                        this.musicAssistant.emitState();
                    } catch (e) {
                        // ignore
                    }
                }
            }, 1000);
        } catch (err) {
            console.error('Failed to transfer queue', err);
            this.setState(prevState => ({
                nowPlaying: {
                    ...prevState.nowPlaying,
                    isLoading: false
                }
            }));
        }
    }

    async handleFavouritesSourceChange(source) {
        if (this.state.config?.favouritesSource === source) return;

        // Optimistically update local config and reload favourites immediately
        this.setState({
            config: { ...this.state.config, favouritesSource: source }
        }, () => {
            this.loadFavourites();
        });

        // Persist setting to store without restarting connection
        await api.saveSettings({
            favouritesSource: source
        });
    }

    render() {
        if (this.state.view === 'settings') {
            return <Settings />;
        }

        if (this.state.view === 'setup_required') {
            return (
                <div className="app">
                    <div className="card-wrapper rounded setup-required">
                        <h2>Welcome to Musikbar!</h2>
                        <p>Please configure your Music Assistant connection.</p>
                        <div className="ma-button-wrapper">
                            <button className="ma-button" onClick={() => api.openSettings()}>
                                <div className="ma-button-icon">
                                    <SettingsIcon />
                                </div>
                                <div className="ma-button-text">Open Settings</div>
                            </button>
                        </div>
                    </div>
                </div>
            )
        }

        if (this.state.view === 'error') {
            return (
                <div className="app">
                    <div className="card-wrapper rounded setup-required">
                        <h2>Connection issue</h2>
                        <p>{this.state.error?.message || 'Unable to connect to Music Assistant.'}</p>
                        {this.state.error?.detail ? (
                            <div className="error-details">{this.state.error.detail}</div>
                        ) : null}
                        <div className="ma-button-wrapper" style={{ display: 'flex', gap: '8px', justifyContent: 'center' }}>
                            <button className="ma-button" onClick={() => this.retryConnection()}>
                                <div className="ma-button-icon">
                                    <RotateCw size={14} />
                                </div>
                                <div className="ma-button-text">Retry Connection</div>
                            </button>
                            <button className="ma-button" onClick={() => api.openSettings()}>
                                <div className="ma-button-icon">
                                    <SettingsIcon size={14} />
                                </div>
                                <div className="ma-button-text">Open Settings</div>
                            </button>
                        </div>
                    </div>
                </div>
            )
        }

        const shouldRender = this.state.isReady && (this.state.nowPlaying !== undefined);
        return (
            <div className="app">
                <ErrorBoundary>
                    {shouldRender ?
                        <MenuBarContainer availableZones={this.state.availableZones}
                                          nowPlaying={this.state.nowPlaying}
                                          selectedZoneUdn={this.state.selectedZoneUdn}
                                          setZone={this.setZone.bind(this)}
                                          setVolume={this.setVolume.bind(this)}
                                          setMute={this.setMute.bind(this)}
                                          favourites={this.state.favourites}
                                          favouritesSource={this.state.config?.favouritesSource || 'recents'}
                                          onFavouritesSourceChange={this.handleFavouritesSourceChange.bind(this)}
                                          setPause={this.setPause.bind(this)}
                                          setNext={this.setNext.bind(this)}
                                          joinZone={this.joinZone.bind(this)}
                                          ungroupZone={this.ungroupZone.bind(this)}
                                          transferQueue={this.transferQueue.bind(this)}
                                          leavingZoneUdns={this.state.leavingZoneUdns}
                                          playFavourite={this.playFavourite.bind(this)}
                                          musicAssistantUrl={this.state.config?.musicAssistantUrl}
                                          shownShortcuts={this.state.config?.shownShortcuts || { ma: true, spotify: true, apple: false }}
                        /> : <div className="loading">
                            Connecting...
                        </div>}
                </ErrorBoundary>
            </div>
        );
    }
}


export default App;
