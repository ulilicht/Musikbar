#!/usr/bin/env node

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv, createMaFetcher } from './ma-env.mjs';
import {
  TESTED_SCHEMA_VERSION,
  AUDIO_PLAYER_TYPES,
  KNOWN_NON_AUDIO_PLAYER_TYPES,
  USED_COMMANDS,
  USED_MODEL_FIELDS,
  checkSchemaCompatibility,
} from '../src/react/api/maContract.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const env = loadEnv(rootDir);
const primaryUrl = env.MUSIC_ASSISTANT_URL;
const localUrl = env.MUSIC_ASSISTANT_LOCAL_URL;
const token = env.MUSIC_ASSISTANT_TOKEN || '';

if (!primaryUrl) {
  console.error('Error: MUSIC_ASSISTANT_URL is not set.');
  console.error('Please configure your .env.local file based on .env.example.');
  process.exit(1);
}

const fetchRaw = createMaFetcher({ primaryUrl, localUrl });
async function fetchWithFallback(subpath, options = {}) {
  const { res, url } = await fetchRaw(subpath, options);
  return { data: await res.json(), url };
}

async function main() {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const errors = [];
  const warnings = [];

  console.log('Checking Musikbar API contract against live Music Assistant server...');

  // 1. Server Info & Schema Version
  const { data: serverInfo, url: infoUrl } = await fetchWithFallback('/info');
  console.log(`Server: MA v${serverInfo.server_version} (schema v${serverInfo.schema_version}) via ${infoUrl}`);

  const compat = checkSchemaCompatibility(serverInfo);
  if (compat.status === 'older') {
    errors.push(compat.message);
  } else if (compat.status === 'newer') {
    warnings.push(
      `${compat.message}. Review changes and bump TESTED_SCHEMA_VERSION.tested in src/react/api/maContract.mjs if compatible.`
    );
  } else if (compat.status === 'unknown') {
    warnings.push(compat.message);
  }

  // 2. Commands Contract Check
  const { data: commands } = await fetchWithFallback('/api-docs/commands.json', { headers });
  const commandMap = new Map(commands.map(c => [c.command, c]));

  for (const [cmdName, sentParams] of Object.entries(USED_COMMANDS)) {
    const spec = commandMap.get(cmdName);
    if (!spec) {
      errors.push(`Command '${cmdName}' is missing from /api-docs/commands.json`);
      continue;
    }

    const specParams = new Map((spec.parameters || []).map(p => [p.name, p]));

    for (const paramName of sentParams) {
      if (!specParams.has(paramName)) {
        errors.push(`Command '${cmdName}' does not accept parameter '${paramName}'`);
      }
    }

    for (const [paramName, paramSpec] of specParams.entries()) {
      // MA's commands.json lists Python **kwargs as required on some library endpoints
      if (paramSpec.required && paramName !== 'kwargs' && !sentParams.includes(paramName)) {
        errors.push(`Command '${cmdName}' requires parameter '${paramName}', which Musikbar does not send`);
      }
    }
  }

  // 3. OpenAPI Model Fields & PlayerType Enum Check
  const { data: openapi } = await fetchWithFallback('/api-docs/openapi.json', { headers });
  const schemas = openapi?.components?.schemas || {};

  for (const [modelName, requiredFields] of Object.entries(USED_MODEL_FIELDS)) {
    const schema = schemas[modelName];
    if (!schema || !schema.properties) {
      errors.push(`OpenAPI schema '${modelName}' not found in /api-docs/openapi.json`);
      continue;
    }
    for (const field of requiredFields) {
      if (!(field in schema.properties)) {
        errors.push(`Field '${modelName}.${field}' is missing from OpenAPI schema`);
      }
    }
  }

  const playerTypeEnum = schemas?.PlayerType?.enum;
  if (Array.isArray(playerTypeEnum)) {
    for (const enumVal of playerTypeEnum) {
      if (!AUDIO_PLAYER_TYPES.has(enumVal) && !KNOWN_NON_AUDIO_PLAYER_TYPES.has(enumVal)) {
        errors.push(
          `Unclassified PlayerType enum value '${enumVal}' — add to AUDIO_PLAYER_TYPES or KNOWN_NON_AUDIO_PLAYER_TYPES in src/react/api/maContract.mjs`
        );
      }
    }
  } else {
    warnings.push('PlayerType enum not found in /api-docs/openapi.json');
  }

  // 4. Report
  console.log('');
  console.log(`Checked ${Object.keys(USED_COMMANDS).length} commands, ${Object.keys(USED_MODEL_FIELDS).length} models, and PlayerType enum.`);

  if (warnings.length > 0) {
    console.warn('\nWarnings:');
    for (const w of warnings) console.warn(`  - ${w}`);
  }

  if (errors.length > 0) {
    console.error('\nContract violations detected:');
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }

  console.log(`\nOK: Musikbar API contract matches MA v${serverInfo.server_version} (schema v${serverInfo.schema_version}, tested up to v${TESTED_SCHEMA_VERSION.tested}).`);
}

main().catch(err => {
  console.error(`Contract check failed: ${err.message}`);
  process.exit(1);
});
