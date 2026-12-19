import { AUDIO_PLAYER_TYPES } from './maContract.mjs';

/**
 * Central normalization and filtering adapter for Music Assistant payloads.
 * Keeps raw MA schema knowledge out of React UI components.
 */

/**
 * Return the list of member player IDs for a player/group,
 * preferring MA 2.11+ `group_members` with fallback to legacy `group_childs`.
 *
 * @param {object} player
 * @returns {string[]}
 */
export function getPlayerMemberIds(player) {
  if (!player) return [];
  if (Array.isArray(player.group_members) && player.group_members.length > 0) {
    return player.group_members;
  }
  if (Array.isArray(player.group_childs) && player.group_childs.length > 0) {
    return player.group_childs;
  }
  return [];
}

/**
 * Determine whether a player is playing across MA 2.11 (`playback_state`)
 * and legacy (`state`) schemas.
 *
 * @param {object} player
 * @returns {boolean}
 */
export function isPlayerPlaying(player) {
  return Boolean(player && (player.playback_state === 'playing' || player.state === 'playing'));
}

/**
 * Determine whether a player is paused across MA 2.11 (`playback_state`)
 * and legacy (`state`) schemas.
 *
 * @param {object} player
 * @returns {boolean}
 */
export function isPlayerPaused(player) {
  return Boolean(player && (player.playback_state === 'paused' || player.state === 'paused'));
}

/**
 * Base visibility check for a single player BEFORE group/sync-child deduplication.
 *
 * Rules:
 * 1. Exclude disabled players (`enabled === false`).
 * 2. Exclude unavailable/offline players (`available === false`).
 *    (Leaves `available === undefined` allowed defensively for partial events.)
 * 3. Only include audio player types (`player`, `multi_channel`, `stereo_pair`, `group`).
 * 4. Exclude players with `hide_in_ui === true`.
 * 5. Backwards compatibility for MA <= 2.10 `hide_player_in_ui` rules.
 *
 * @param {object} player
 * @returns {boolean}
 */
export function isBaseVisibleAudioPlayer(player) {
  if (!player || typeof player !== 'object') {
    return false;
  }

  // Exclude disabled players
  if (player.enabled === false) {
    return false;
  }

  // Exclude unavailable/offline players (MA 2.11 removed hide_player_in_ui)
  if (player.available === false) {
    return false;
  }

  // Only audio player types can be controlled as playback zones
  if (player.type && !AUDIO_PLAYER_TYPES.has(player.type)) {
    return false;
  }

  // Check MA server hide_in_ui flag
  if (player.hide_in_ui === true) {
    return false;
  }

  // Backwards compatibility for granular MA <= 2.10 hide_player_in_ui rules
  if (Array.isArray(player.hide_player_in_ui)) {
    if (player.hide_player_in_ui.includes('always')) {
      return false;
    }
    if (!player.available && player.hide_player_in_ui.includes('when_unavailable')) {
      return false;
    }
    if (player.powered === false && player.hide_player_in_ui.includes('when_powered_off')) {
      return false;
    }
  }

  return true;
}

/**
 * Full visibility check including sync-child/group-member deduplication.
 *
 * @param {object} player
 * @param {Set<string>} [syncedChildIds]
 * @returns {boolean}
 */
export function isVisibleAudioPlayer(player, syncedChildIds = new Set()) {
  if (!isBaseVisibleAudioPlayer(player)) {
    return false;
  }
  if (player.synced_to || syncedChildIds.has(player.player_id)) {
    return false;
  }
  return true;
}

/**
 * Map raw Music Assistant players and queues into sorted Musikbar UI zone objects.
 *
 * @param {Array<object>} players
 * @param {Array<object>} [queues]
 * @returns {Array<object>}
 */
export function mapPlayersToZones(players, queues = []) {
  if (!Array.isArray(players)) {
    return [];
  }

  // Filter base-visible audio players FIRST so offline/hidden groups
  // cannot hide their online member players via syncedChildIds.
  const baseVisiblePlayers = players.filter(isBaseVisibleAudioPlayer);
  const visiblePlayerById = new Map(baseVisiblePlayers.map(p => [p.player_id, p]));

  // Collect all child player IDs across visible sync groups and group players
  const syncedChildIds = new Set();
  for (const pl of baseVisiblePlayers) {
    if (pl.synced_to) {
      syncedChildIds.add(pl.player_id);
    }
    for (const memberId of getPlayerMemberIds(pl)) {
      if (memberId && memberId !== pl.player_id) {
        syncedChildIds.add(memberId);
      }
    }
  }

  const queueById = new Map(
    Array.isArray(queues) ? queues.map(q => [q.queue_id, q]) : []
  );

  return baseVisiblePlayers
    .filter(p => !p.synced_to && !syncedChildIds.has(p.player_id))
    .map(p => {
      const queue = queueById.get(p.player_id);
      const memberIds = getPlayerMemberIds(p);
      const memberPlayers = memberIds
        .map(id => visiblePlayerById.get(id))
        .filter(Boolean);

      const otherMembers = memberPlayers.filter(m => m.player_id !== p.player_id);
      const isZone = p.type === 'group' || p.type === 'stereo_pair';
      const isGroup = isZone || otherMembers.length > 0;

      let displayName = p.name;
      if (isZone) {
        if (memberPlayers.length > 0) {
          displayName = memberPlayers.map(m => m.name).join(' + ');
        }
      } else if (otherMembers.length > 0) {
        // For synced players, ensure the leader itself is included in the joined name
        const hasLeader = memberPlayers.some(m => m.player_id === p.player_id);
        const orderedNames = hasLeader
          ? memberPlayers.map(m => m.name)
          : [p.name, ...otherMembers.map(m => m.name)];
        displayName = orderedNames.join(' + ');
      }

      return {
        name: displayName,
        udn: p.player_id,
        isZone,
        isGroup,
        isPlaying: isPlayerPlaying(p),
        _raw: p,
        _queue: queue,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Determine whether an external / plugin audio source (AirPlay, Spotify Connect, etc.)
 * is currently active on the player.
 *
 * @param {object} player
 * @param {object} [queue]
 * @returns {boolean}
 */
export function isExternalSourceActive(player, queue) {
  if (!player) return false;
  return Boolean(
    (player.active_source && player.active_source !== player.player_id) ||
    player.current_media?.media_type === 'audio_source' ||
    player.current_media?.media_type === 'plugin_source' ||
    (queue && queue.active === false && isPlayerPlaying(player))
  );
}

/**
 * Extract normalized track metadata (artist, track, image) from a player and its queue.
 *
 * @param {object} player
 * @param {object} [queue]
 * @param {(url: string) => string} [resolveImageUrl]
 * @returns {{ artist: string, track: string, image: string }}
 */
export function extractMetadata(player, queue, resolveImageUrl = (u) => u || '') {
  if (!player) {
    return { artist: '', track: '', image: '' };
  }

  const externalActive = isExternalSourceActive(player, queue);

  // If an external source is active, prefer player.current_media
  if (externalActive && player.current_media) {
    const media = player.current_media;
    return {
      artist: media.artist || '',
      track: media.title || '',
      image: resolveImageUrl(media.image_url || ''),
    };
  }

  // Try Queue Item for regular MA playback
  if (queue && (queue.active !== false || !externalActive) && queue.current_item) {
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
      image: resolveImageUrl(rawImage),
    };
  }

  // Fallback to player current_media
  const media = player.current_media;
  if (!media) {
    return { artist: '', track: '', image: '' };
  }

  return {
    artist: media.artist || '',
    track: media.title || '',
    image: resolveImageUrl(media.image_url || ''),
  };
}
