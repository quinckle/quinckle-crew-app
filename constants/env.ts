import { Platform } from 'react-native';
import * as Updates from 'expo-updates';

// ── LOCAL DEV HOST ─────────────────────────────────────────────────────────────
// Testing on physical phones? Set PHYSICAL_DEVICE_IP to your laptop's WiFi IP.
// Run `ipconfig` in PowerShell → look for IPv4 under your WiFi adapter.
// Leave empty ('') when using the Android emulator only.
const PHYSICAL_DEVICE_IP = '';  // e.g. '192.168.1.105'

const LOCAL_HOST = PHYSICAL_DEVICE_IP
  ? PHYSICAL_DEVICE_IP
  : Platform.OS === 'android' ? '10.0.2.2' : 'localhost';
const LOCAL_PORT = 3000;

// Cloudflare-proxied (origin: quinckle-user-app-backend.onrender.com)
const PROD_HOST = 'https://api.quinckle.com';

// Dev environment backend (Render, deploys the backend's `dev` branch).
// See DEV_ENVIRONMENT.md in the backend repo.
const DEV_HOST = 'https://quinckle-ops-dev.onrender.com';

// The "Crew Dev" app is built for the `dev` update channel (eas.json profile
// "dev"). The channel is baked into the native build, so an OTA bundle can't
// change it: a Dev app always talks to the dev backend and a real Crew app
// never does, whichever bundle it runs.
// The desktop (Electron) build has no update channel, so its dev export sets
// EXPO_PUBLIC_APP_VARIANT=dev instead (`npm --prefix desktop run export:dev`);
// Metro inlines it at export time. Phone builds never set it.
export const IS_DEV_ENVIRONMENT =
  Updates.channel === 'dev' || process.env.EXPO_PUBLIC_APP_VARIANT === 'dev';

// Set to true when testing against the production backend from Expo Go.
// Set to false only when running the backend locally on your machine.
const USE_PROD_BACKEND_IN_DEV = true;

export const API_BASE_URL = IS_DEV_ENVIRONMENT
  ? DEV_HOST
  : (!__DEV__ || USE_PROD_BACKEND_IN_DEV)
    ? PROD_HOST
    : `http://${LOCAL_HOST}:${LOCAL_PORT}`;
