/**
 * Declarative Music Assistant API contract used by Musikbar.
 *
 * Serves two purposes:
 * 1. Runtime source of truth for schema compatibility bounds and PlayerType classification.
 * 2. Machine-checked contract validated by `scripts/check-ma-contract.mjs` (`npm run api:check`)
 *    against a live Music Assistant server's `/info`, `/api-docs/commands.json`, and `/api-docs/openapi.json`.
 */

export const TESTED_SCHEMA_VERSION = Object.freeze({
  min: 28,
  tested: 133,
});

/**
 * PlayerType values that represent playable audio zones in Musikbar.
 */
export const AUDIO_PLAYER_TYPES = new Set([
  'player',
  'multi_channel',
  'stereo_pair',
  'group',
]);

/**
 * Known non-audio PlayerType values explicitly ignored by Musikbar.
 * Any new enum value introduced by a future MA version that is in neither set
 * will be flagged by `npm run api:check`.
 */
export const KNOWN_NON_AUDIO_PLAYER_TYPES = new Set([
  'protocol',
  'display',
  'visualizer',
  'light',
  'source',
  'controller',
  'unknown',
]);

/**
 * Commands invoked by Musikbar and the parameter names Musikbar passes.
 * Note: `auth` is a WebSocket handshake command not listed in `/api-docs/commands.json`.
 */
export const USED_COMMANDS = Object.freeze({
  'players/all': ['return_unavailable', 'return_disabled'],
  'player_queues/all': [],
  'players/cmd/play': ['player_id'],
  'players/cmd/pause': ['player_id'],
  'players/cmd/play_pause': ['player_id'],
  'players/cmd/next': ['player_id'],
  'players/cmd/previous': ['player_id'],
  'players/cmd/volume_set': ['player_id', 'volume_level'],
  'players/cmd/volume_mute': ['player_id', 'muted'],
  'players/cmd/set_members': ['target_player', 'player_ids_to_add', 'player_ids_to_remove'],
  'players/cmd/ungroup': ['player_id'],
  'player_queues/transfer': ['source_queue_id', 'target_queue_id', 'auto_play'],
  'player_queues/play_media': ['queue_id', 'media'],
  'music/recommendations': [],
  'music/recently_played_items': ['limit'],
  'music/radios/library_items': ['favorite'],
  'music/playlists/library_items': ['favorite'],
  'music/artists/library_items': ['favorite'],
});

/**
 * OpenAPI component schema fields actively relied on by Musikbar (MA 2.11+).
 * Legacy compatibility fallbacks (e.g. `hide_player_in_ui`, `group_childs`, `state`)
 * are intentionally NOT listed here so older MA versions stay supported while
 * `npm run api:check` enforces the current contract.
 */
export const USED_MODEL_FIELDS = Object.freeze({
  Player: [
    'player_id',
    'name',
    'type',
    'available',
    'enabled',
    'powered',
    'hide_in_ui',
    'playback_state',
    'volume_level',
    'volume_muted',
    'supported_features',
    'synced_to',
    'group_members',
    'active_source',
    'source_list',
    'current_media',
  ],
  PlayerQueue: [
    'queue_id',
    'active',
    'current_item',
    'current_index',
    'items',
  ],
  QueueItem: [
    'name',
    'image',
    'media_item',
    'streamdetails',
  ],
  PlayerMedia: [
    'title',
    'artist',
    'image_url',
    'media_type',
  ],
});

/**
 * Evaluate compatibility of a connected Music Assistant server's schema_version.
 *
 * @param {{ server_version?: string, schema_version?: number, min_supported_schema_version?: number } | null} serverInfo
 * @returns {{ status: 'unknown' | 'compatible' | 'newer' | 'older', schemaVersion: number | null, serverVersion: string, message: string }}
 */
export function checkSchemaCompatibility(serverInfo) {
  const schemaVersion = typeof serverInfo?.schema_version === 'number'
    ? serverInfo.schema_version
    : null;
  const serverVersion = serverInfo?.server_version ? String(serverInfo.server_version) : '';

  if (schemaVersion === null) {
    return {
      status: 'unknown',
      schemaVersion: null,
      serverVersion,
      message: 'Server schema version unknown',
    };
  }

  if (schemaVersion < TESTED_SCHEMA_VERSION.min) {
    return {
      status: 'older',
      schemaVersion,
      serverVersion,
      message: `Music Assistant schema v${schemaVersion} is older than minimum supported v${TESTED_SCHEMA_VERSION.min}`,
    };
  }

  if (schemaVersion > TESTED_SCHEMA_VERSION.tested) {
    return {
      status: 'newer',
      schemaVersion,
      serverVersion,
      message: `Music Assistant schema v${schemaVersion} is newer than tested v${TESTED_SCHEMA_VERSION.tested}`,
    };
  }

  return {
    status: 'compatible',
    schemaVersion,
    serverVersion,
    message: `Compatible (schema v${schemaVersion})`,
  };
}
