// "Crew Dev" variant for the dev environment (see eas.json profile "dev").
//
// With APP_VARIANT=dev the build installs beside the real Crew app as
// com.quinckle.crew.dev, named "Crew Dev". Without it the config is exactly
// app.json, so production builds and the runtime fingerprint are unchanged
// (checked: the 1.0 line still resolves to c85f8b34 with this file present).
//
// Push notifications don't work in the Dev app: google-services.dev.json reuses
// the real app's Firebase client under the .dev package name, which is enough
// for the build but not registered with Firebase.
module.exports = ({ config }) => {
  if (process.env.APP_VARIANT !== 'dev') return config;
  return {
    ...config,
    name: 'Crew Dev',
    android: {
      ...config.android,
      package: 'com.quinckle.crew.dev',
      googleServicesFile: './google-services.dev.json',
    },
    ios: { ...config.ios, bundleIdentifier: 'com.quinckle.crew.dev' },
  };
};
