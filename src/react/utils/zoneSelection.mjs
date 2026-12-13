/**
 * Resolve which zone should be automatically selected when opening Musikbar.
 *
 * Rules:
 * 1. If one or more zones are currently playing:
 *    - Keep the previously selected zone if it is among the playing zones.
 *    - Otherwise, select the first playing zone in the list.
 * 2. If no zone is currently playing:
 *    - Keep the previously selected zone if it is still available.
 *    - Otherwise, fall back to the first available zone.
 *
 * @param {Array<{ udn: string, name: string, isPlaying?: boolean }>} availableZones
 * @param {{ udn?: string, name?: string }} [previousZone]
 * @returns {object | null}
 */
export function resolveAutoSelectedZone(availableZones, previousZone = {}) {
    if (!Array.isArray(availableZones) || availableZones.length === 0) {
        return null;
    }

    const prevUdn = previousZone?.udn || '';
    const prevName = previousZone?.name || '';

    let matchedPrevious = null;
    if (prevUdn) {
        matchedPrevious = availableZones.find(zone => zone.udn === prevUdn) || null;
    }
    if (!matchedPrevious && prevName) {
        matchedPrevious = availableZones.find(zone => zone.name === prevName) || null;
    }

    const playingZones = availableZones.filter(zone => Boolean(zone.isPlaying));
    if (playingZones.length > 0) {
        if (matchedPrevious && matchedPrevious.isPlaying) {
            return matchedPrevious;
        }
        return playingZones[0];
    }

    return matchedPrevious || availableZones[0];
}
