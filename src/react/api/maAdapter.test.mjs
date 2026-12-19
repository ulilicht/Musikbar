import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isBaseVisibleAudioPlayer,
  isVisibleAudioPlayer,
  mapPlayersToZones,
  extractMetadata,
  isExternalSourceActive,
} from './maAdapter.mjs';
import { checkSchemaCompatibility, TESTED_SCHEMA_VERSION } from './maContract.mjs';

const makePlayer = (overrides = {}) => ({
  player_id: 'p1',
  name: 'Living Room',
  type: 'player',
  provider: 'sendspin',
  available: true,
  enabled: true,
  powered: true,
  hide_in_ui: false,
  playback_state: 'idle',
  synced_to: null,
  group_members: [],
  ...overrides,
});

// --- MA 2.11 Golden Fixture & Availability Filtering ---

test('MA 2.11 golden fixture: filters out unavailable players and resolves duplicate names', () => {
  const ma211Players = [
    makePlayer({ player_id: 'media_player.office_legacy', name: 'Office', provider: 'hass_players', available: false }),
    makePlayer({ player_id: 'media_player.bedroom_legacy', name: 'Bedroom', provider: 'hass_players', available: false }),
    makePlayer({ player_id: 'media_player.living_room_legacy', name: 'Living Room', provider: 'hass_players', available: false }),
    makePlayer({ player_id: 'cc-kitchen', name: 'Kitchen', provider: 'chromecast', available: false }),
    makePlayer({ player_id: 'cc-group', name: 'Upstairs Group', type: 'group', provider: 'chromecast', available: false }),
    makePlayer({ player_id: 'sp-phone', name: 'Phone', provider: 'sendspin', available: false }),
    makePlayer({ player_id: 'sp-cast', name: 'Cast Receiver', provider: 'sendspin', available: false }),
    makePlayer({ player_id: 'sp-laptop', name: 'Laptop', provider: 'sendspin', available: false }),
    makePlayer({ player_id: 'up-office', name: 'Office', available: true }),
    makePlayer({ player_id: 'up-bathroom', name: 'Bathroom', available: true }),
    makePlayer({ player_id: 'up-living-room', name: 'Living Room', available: true, playback_state: 'playing' }),
    makePlayer({ player_id: 'up-bedroom', name: 'Bedroom', available: true }),
  ];

  const zones = mapPlayersToZones(ma211Players);
  assert.deepEqual(
    zones.map(z => ({ udn: z.udn, name: z.name, isPlaying: z.isPlaying })),
    [
      { udn: 'up-bathroom', name: 'Bathroom', isPlaying: false },
      { udn: 'up-bedroom', name: 'Bedroom', isPlaying: false },
      { udn: 'up-living-room', name: 'Living Room', isPlaying: true },
      { udn: 'up-office', name: 'Office', isPlaying: false },
    ]
  );
});

test('excludes disabled and hide_in_ui players', () => {
  const players = [
    makePlayer({ player_id: 'ok', name: 'OK' }),
    makePlayer({ player_id: 'disabled', name: 'Disabled', enabled: false }),
    makePlayer({ player_id: 'hidden', name: 'Hidden', hide_in_ui: true }),
  ];

  const zones = mapPlayersToZones(players);
  assert.deepEqual(zones.map(z => z.udn), ['ok']);
});

test('includes all audio PlayerTypes (including multi_channel) and excludes non-audio types', () => {
  const players = [
    makePlayer({ player_id: 'a1', name: 'A1', type: 'player' }),
    makePlayer({ player_id: 'a2', name: 'A2', type: 'multi_channel' }),
    makePlayer({ player_id: 'a3', name: 'A3', type: 'stereo_pair' }),
    makePlayer({ player_id: 'a4', name: 'A4', type: 'group' }),
    makePlayer({ player_id: 'n1', name: 'Hue', type: 'light' }),
    makePlayer({ player_id: 'n2', name: 'AirPlay Proto', type: 'protocol' }),
    makePlayer({ player_id: 'n3', name: 'Vis', type: 'visualizer' }),
    makePlayer({ player_id: 'n4', name: 'Screen', type: 'display' }),
    makePlayer({ player_id: 'n5', name: 'Source', type: 'source' }),
    makePlayer({ player_id: 'n6', name: 'Ctrl', type: 'controller' }),
  ];

  const zones = mapPlayersToZones(players);
  assert.deepEqual(zones.map(z => z.udn), ['a1', 'a2', 'a3', 'a4']);
});

test('MA <= 2.10 legacy compatibility: respects hide_player_in_ui and legacy state/group_childs', () => {
  const players = [
    makePlayer({
      player_id: 'legacy-ok',
      name: 'Legacy Leader',
      playback_state: undefined,
      state: 'playing',
      group_members: undefined,
      group_childs: ['legacy-ok', 'legacy-child'],
      hide_player_in_ui: ['when_unavailable'],
    }),
    makePlayer({
      player_id: 'legacy-child',
      name: 'Legacy Child',
      synced_to: 'legacy-ok',
      group_members: undefined,
    }),
    makePlayer({
      player_id: 'legacy-always',
      name: 'Always Hidden',
      hide_player_in_ui: ['always'],
    }),
    makePlayer({
      player_id: 'legacy-off',
      name: 'Powered Off',
      powered: false,
      hide_player_in_ui: ['when_powered_off'],
    }),
  ];

  const zones = mapPlayersToZones(players);
  assert.equal(zones.length, 1);
  assert.equal(zones[0].udn, 'legacy-ok');
  assert.equal(zones[0].name, 'Legacy Leader + Legacy Child');
  assert.equal(zones[0].isGroup, true);
  assert.equal(zones[0].isPlaying, true);
});

test('defensively keeps player when available is undefined (partial event)', () => {
  const partialPlayer = makePlayer({ player_id: 'partial', name: 'Partial', available: undefined });
  assert.equal(isBaseVisibleAudioPlayer(partialPlayer), true);
  assert.equal(isVisibleAudioPlayer(partialPlayer), true);
});

// --- Review Edge-Cases ---

test('group_members containing only selfId or offline children does not mark normal player as group', () => {
  const players = [
    makePlayer({ player_id: 'solo', name: 'Solo', group_members: ['solo'] }),
    makePlayer({ player_id: 'leader', name: 'Leader', group_members: ['leader', 'offline-child'] }),
    makePlayer({ player_id: 'offline-child', name: 'Offline Child', available: false }),
  ];

  const zones = mapPlayersToZones(players);
  assert.deepEqual(
    zones.map(z => ({ udn: z.udn, name: z.name, isGroup: z.isGroup })),
    [
      { udn: 'leader', name: 'Leader', isGroup: false },
      { udn: 'solo', name: 'Solo', isGroup: false },
    ]
  );
});

test('offline or hidden group does NOT hide its online member players via syncedChildIds', () => {
  const players = [
    makePlayer({
      player_id: 'offline-group',
      name: 'Upstairs Group',
      type: 'group',
      available: false,
      group_members: ['bedroom', 'bathroom'],
    }),
    makePlayer({ player_id: 'bedroom', name: 'Bedroom', available: true }),
    makePlayer({ player_id: 'bathroom', name: 'Bathroom', available: true }),
  ];

  const zones = mapPlayersToZones(players);
  assert.deepEqual(zones.map(z => z.udn), ['bathroom', 'bedroom']);
});

test('sync group display name includes leader even when group_members omits leader id', () => {
  const players = [
    makePlayer({ player_id: 'leader', name: 'Living Room', group_members: ['child'] }),
    makePlayer({ player_id: 'child', name: 'Kitchen', synced_to: 'leader' }),
  ];

  const zones = mapPlayersToZones(players);
  assert.equal(zones.length, 1);
  assert.equal(zones[0].udn, 'leader');
  assert.equal(zones[0].name, 'Living Room + Kitchen');
  assert.equal(zones[0].isGroup, true);
});

// --- Metadata Extraction ---

test('extractMetadata uses queue.current_item for regular MA playback', () => {
  const player = makePlayer({ player_id: 'p1', playback_state: 'playing', active_source: 'p1' });
  const queue = {
    queue_id: 'p1',
    active: true,
    current_item: {
      name: 'Track Name',
      image: { path: '/img/cover.jpg' },
      media_item: {
        name: 'Track Name',
        artists: [{ name: 'Artist A' }, { name: 'Artist B' }],
      },
    },
  };

  assert.equal(isExternalSourceActive(player, queue), false);
  const meta = extractMetadata(player, queue, u => `http://ma${u}`);
  assert.deepEqual(meta, {
    artist: 'Artist A, Artist B',
    track: 'Track Name',
    image: 'http://ma/img/cover.jpg',
  });
});

test('extractMetadata prefers player.current_media when external source is active', () => {
  const player = makePlayer({
    player_id: 'p1',
    playback_state: 'playing',
    active_source: 'spotify_connect',
    current_media: {
      title: 'External Song',
      artist: 'External Artist',
      image_url: 'https://cdn.example/art.jpg',
      media_type: 'audio_source',
    },
  });
  const staleQueue = {
    queue_id: 'p1',
    active: false,
    current_item: { name: 'Stale Track', media_item: { name: 'Stale Track', artist: 'Old' } },
  };

  assert.equal(isExternalSourceActive(player, staleQueue), true);
  const meta = extractMetadata(player, staleQueue);
  assert.deepEqual(meta, {
    artist: 'External Artist',
    track: 'External Song',
    image: 'https://cdn.example/art.jpg',
  });
});

// --- Schema Compatibility ---

test('checkSchemaCompatibility classifies compatible, newer, older, and unknown versions', () => {
  assert.equal(checkSchemaCompatibility({ server_version: '2.11.1', schema_version: TESTED_SCHEMA_VERSION.tested }).status, 'compatible');
  assert.equal(checkSchemaCompatibility({ server_version: '2.12.0', schema_version: TESTED_SCHEMA_VERSION.tested + 5 }).status, 'newer');
  assert.equal(checkSchemaCompatibility({ server_version: '2.0.0', schema_version: TESTED_SCHEMA_VERSION.min - 1 }).status, 'older');
  assert.equal(checkSchemaCompatibility(null).status, 'unknown');
});
