#!/usr/bin/env node
// Build or update the "Crew Dev" app for the dev environment.
//
//   node scripts/dev-env.mjs build     # EAS build of the Crew Dev APK (channel "dev")
//   node scripts/dev-env.mjs update    # OTA the current code to Crew Dev phones
//   node scripts/dev-env.mjs client    # EAS build of a Metro dev client (same app id,
//                                      # replaces Crew Dev). Metro: EXPO_PUBLIC_APP_VARIANT=dev APP_VARIANT=dev npx expo start --dev-client --lan
//
// Why a script and not an eas.json profile / npm script: eas.json and
// package.json are part of the runtime fingerprint. Adding a profile there
// would change the runtime of every future production OTA from main, so live
// phones would stop getting updates. This script adds the "dev" profile to
// eas.json only while the EAS command runs, then restores the file. The same
// patch is applied for build and update, so the Dev app's runtime matches its
// own updates.
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const easPath = path.join(root, 'eas.json');
const cmd = process.argv[2];
if (cmd !== 'build' && cmd !== 'update' && cmd !== 'client') {
  console.error('usage: node scripts/dev-env.mjs build|update|client [extra eas args]');
  process.exit(1);
}

const original = readFileSync(easPath, 'utf8');
const eas = JSON.parse(original);
eas.build.dev = {
  distribution: 'internal',
  channel: 'dev',
  env: { APP_VARIANT: 'dev' },
  android: { buildType: 'apk', gradleCommand: ':app:assembleRelease' },
};
// Dev client: loads JS from Metro on the Mac, so edits show live, no OTA.
eas.build.devclient = {
  developmentClient: true,
  distribution: 'internal',
  channel: 'dev',
  env: { APP_VARIANT: 'dev', EXPO_PUBLIC_APP_VARIANT: 'dev' },
  android: { buildType: 'apk' },
};

const args =
  cmd === 'build' || cmd === 'client'
    ? ['eas', 'build', '--profile', cmd === 'client' ? 'devclient' : 'dev', '--platform', 'android', '--non-interactive', '--no-wait']
    : ['eas', 'update', '--channel', 'dev', '--platform', 'android', '--non-interactive',
       '--message', process.env.MESSAGE || `dev: ${new Date().toISOString()}`];

let status = 1;
try {
  writeFileSync(easPath, JSON.stringify(eas, null, 2) + '\n');
  const r = spawnSync('npx', [...args, ...process.argv.slice(3)], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, APP_VARIANT: 'dev' },
  });
  status = r.status ?? 1;
} finally {
  writeFileSync(easPath, original);
}
process.exit(status);
