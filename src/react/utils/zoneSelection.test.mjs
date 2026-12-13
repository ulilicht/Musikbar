import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveAutoSelectedZone } from './zoneSelection.mjs';

const makeZone = (udn, name, isPlaying = false) => ({ udn, name, isPlaying });

test('returns null for empty or invalid zone list', () => {
    assert.equal(resolveAutoSelectedZone([]), null);
    assert.equal(resolveAutoSelectedZone(null), null);
    assert.equal(resolveAutoSelectedZone(undefined), null);
});

test('selects the single playing zone even when a silent zone was previously selected', () => {
    const zones = [
        makeZone('udn-a', 'Büro', false),
        makeZone('udn-b', 'Küche', true),
        makeZone('udn-c', 'Wohnzimmer', false),
    ];

    const selected = resolveAutoSelectedZone(zones, { udn: 'udn-a', name: 'Büro' });
    assert.equal(selected?.udn, 'udn-b');
});

test('selects the single playing zone when no zone was previously selected', () => {
    const zones = [
        makeZone('udn-a', 'Büro', false),
        makeZone('udn-b', 'Küche', true),
    ];

    const selected = resolveAutoSelectedZone(zones);
    assert.equal(selected?.udn, 'udn-b');
});

test('keeps previously selected zone (matched by udn) when multiple zones are playing', () => {
    const zones = [
        makeZone('udn-a', 'Büro', true),
        makeZone('udn-b', 'Küche', true),
        makeZone('udn-c', 'Wohnzimmer', false),
    ];

    const selected = resolveAutoSelectedZone(zones, { udn: 'udn-b', name: 'Küche (alt)' });
    assert.equal(selected?.udn, 'udn-b');
});

test('keeps previously selected zone (matched by name fallback) when multiple zones are playing', () => {
    const zones = [
        makeZone('udn-a', 'Büro', true),
        makeZone('udn-b', 'Küche', true),
    ];

    const selected = resolveAutoSelectedZone(zones, { name: 'Küche' });
    assert.equal(selected?.udn, 'udn-b');
});

test('selects first playing zone when multiple zones are playing and previous zone is silent', () => {
    const zones = [
        makeZone('udn-a', 'Bad', false),
        makeZone('udn-b', 'Büro', true),
        makeZone('udn-c', 'Küche', true),
        makeZone('udn-d', 'Wohnzimmer', false),
    ];

    const selected = resolveAutoSelectedZone(zones, { udn: 'udn-d', name: 'Wohnzimmer' });
    assert.equal(selected?.udn, 'udn-b');
});

test('does not falsely match another playing zone by name when previous udn exists but is silent', () => {
    const zones = [
        makeZone('udn-a', 'Büro', false),
        makeZone('udn-b', 'Küche', true),
        makeZone('udn-c', 'Büro', true),
    ];

    const selected = resolveAutoSelectedZone(zones, { udn: 'udn-a', name: 'Büro' });
    assert.equal(selected?.udn, 'udn-b');
});

test('selects first playing zone when multiple zones are playing and no previous zone exists', () => {
    const zones = [
        makeZone('udn-a', 'Bad', false),
        makeZone('udn-b', 'Büro', true),
        makeZone('udn-c', 'Küche', true),
    ];

    const selected = resolveAutoSelectedZone(zones, {});
    assert.equal(selected?.udn, 'udn-b');
});

test('keeps previously selected zone when no zone is playing', () => {
    const zones = [
        makeZone('udn-a', 'Büro', false),
        makeZone('udn-b', 'Küche', false),
    ];

    const selected = resolveAutoSelectedZone(zones, { udn: 'udn-b', name: 'Küche' });
    assert.equal(selected?.udn, 'udn-b');
});

test('falls back to first zone when no zone is playing and previous zone is gone', () => {
    const zones = [
        makeZone('udn-a', 'Büro', false),
        makeZone('udn-b', 'Küche', false),
    ];

    const selected = resolveAutoSelectedZone(zones, { udn: 'udn-missing', name: 'Schlafzimmer' });
    assert.equal(selected?.udn, 'udn-a');
});
