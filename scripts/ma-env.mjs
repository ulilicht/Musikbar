import fs from 'node:fs';
import path from 'node:path';

/**
 * Load environment variables from `.env.local` (preferred) or `.env` without external dependencies.
 * Existing `process.env` values take precedence.
 *
 * @param {string} rootDir
 * @returns {Record<string, string>}
 */
export function loadEnv(rootDir) {
  const envFiles = [path.resolve(rootDir, '.env.local'), path.resolve(rootDir, '.env')];
  const env = { ...process.env };

  for (const file of envFiles) {
    if (fs.existsSync(file)) {
      const content = fs.readFileSync(file, 'utf8');
      for (const line of content.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx !== -1) {
          const key = trimmed.slice(0, eqIdx).trim();
          const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
          if (!env[key]) env[key] = val;
        }
      }
      break;
    }
  }
  return env;
}

/**
 * Create a fetch helper that tries primary Music Assistant URL first, then optional LAN fallback.
 *
 * @param {{ primaryUrl: string, localUrl?: string }} config
 */
export function createMaFetcher({ primaryUrl, localUrl }) {
  const baseUrls = [primaryUrl, localUrl]
    .filter(Boolean)
    .map(u => u.replace(/\/$/, ''));

  return async function fetchWithFallback(subpath, options = {}) {
    let lastError = null;
    for (const base of baseUrls) {
      const url = `${base}${subpath}`;
      try {
        const res = await fetch(url, options);
        if (res.ok) {
          return { res, url };
        }
        lastError = new Error(`HTTP ${res.status} from ${url}`);
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError;
  };
}
