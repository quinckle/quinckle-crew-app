/**
 * Where credentials are kept (crew token, device secret).
 *
 * Phones: expo-secure-store (Android Keystore / iOS Keychain), unchanged.
 * Desktop and web: secureKV.web.ts, picked by Metro's platform extension,
 * because SecureStore has no web implementation.
 */
import * as SecureStore from 'expo-secure-store';

export const getSecure = (key: string) => SecureStore.getItemAsync(key);
export const setSecure = (key: string, value: string) => SecureStore.setItemAsync(key, value);
export const deleteSecure = (key: string) => SecureStore.deleteItemAsync(key);
