const fs = require('fs');
const path = require('path');
const { withAndroidManifest, withDangerousMod, AndroidConfig } = require('expo/config-plugins');

/**
 * Blocks unencrypted http to our own servers and the update server.
 *
 * Plain http can't be turned off for the whole app: the main station is reached
 * at http://<address on the restaurant's Wi-Fi> (services/station.ts), and
 * Android has no rule for "local addresses only". So http stays possible in
 * general and is refused for every internet host the app signs in to.
 *
 * On Android 7+ this file takes over from `usesCleartextTraffic`.
 */
const HTTPS_ONLY = ['quinckle.com', 'onrender.com', 'expo.dev', 'ably.io', 'ably.net', 'ably-realtime.com'];

const XML = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="true" />
  <domain-config cleartextTrafficPermitted="false">
${HTTPS_ONLY.map((d) => `    <domain includeSubdomains="true">${d}</domain>`).join('\n')}
  </domain-config>
</network-security-config>
`;

module.exports = function withHttpsOnlyCloud(config) {
  config = withDangerousMod(config, [
    'android',
    (config) => {
      const dir = path.join(config.modRequest.platformProjectRoot, 'app/src/main/res/xml');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'network_security_config.xml'), XML);
      return config;
    },
  ]);

  return withAndroidManifest(config, (config) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(config.modResults);
    application.$['android:networkSecurityConfig'] = '@xml/network_security_config';
    return config;
  });
};
