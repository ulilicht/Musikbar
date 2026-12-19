# Musikbar

macOS menubar app to control Music Assistant.

## Architecture

- **Stack**: React frontend running in Tauri v2 (macOS menubar application).
- **Single Source of Truth for Versions**: See `package.json` and `src-tauri/Cargo.toml`.
- **Context**: See `context/` if available (local only folder, not in git). 

## Music Assistant API Insights

- **Protocol**: WebSocket (`/ws`) handles both events and commands.
  - **Auth**: Must send `{ command: 'auth', args: { token: ... } }` immediately upon connecting.
  - **Message IDs**: Request `message_id` is an integer or string, but response `message_id` is returned as a **String** (`"1"`). Always compare loosely (`==`) or normalize to string.
- **Key Commands**:
  - Play Media: `player_queues/play_media` (Args: `queue_id` (=player_id), `media` (=uri)). **Never** use `players/cmd/play_media`.
  - Recents: `music/recently_played_items`.
  - Queues: `player_queues/all` (Required for metadata).
- **Metadata Logic**:
  - Regular MA playback: `queue.current_item` from the corresponding Queue object is the reliable source.
  - External / Audio Sources (e.g. Spotify Connect, AirPlay): When active (`player.active_source !== player.player_id` or `media_type === 'audio_source'`), the player's queue is inactive (`queue.active === false`) with stale data. In that case, `player.current_media` contains the real-time metadata (title, artist, album, image_url).
- **Player Filtering**:
  - Only audio player types (`player`, `multi_channel`, `stereo_pair`, `group`) represent playable zones in Musikbar (centralized in `src/react/api/maContract.mjs` & `src/react/api/maAdapter.mjs`).
  - Music Assistant also exposes non-audio devices (e.g. `light` for Hue entertainment zones, `visualizer`, `display`, `source`, `protocol`, `controller`). These must be filtered out.
  - Exclude players when `p.enabled === false`, `p.available === false`, `p.hide_in_ui === true`, or (legacy MA ≤ 2.10) `p.hide_player_in_ui` matches.
  - Call `players/all` with `{ return_unavailable: false, return_disabled: false }` via `MusicAssistantClient.fetchPlayers()`.
- **Full API Reference**: See `context/ma-api-docs/music-assistant-api.md` (generated via `npm run docs:update`).

## Development & Maintenance

- `npm run dev`: Start Vite development server.
- `npm run start`: Run Tauri in development mode (`tauri dev`).
- `npm run build`: Build web assets with Vite.
- `npm run make`: Build the full Tauri menubar application bundle.
- `npm test`: Run unit tests (`src/react/**/*.test.mjs`).
- `npm run api:check`: Validate Musikbar's API contract (`src/react/api/maContract.mjs`) against the live Music Assistant server (`/info`, `/api-docs/commands.json`, `/api-docs/openapi.json`). Run after every Music Assistant server update.
- `npm run docs:update`: Fetch latest API commands & OpenAPI model schemas and regenerate `context/ma-api-docs/music-assistant-api.md` from the live Music Assistant server.
- `npm run context:lint`: Validate documentation in `context/` against OKF v0.2.
