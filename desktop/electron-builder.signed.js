// Release config for a Developer ID-signed, notarised Mac app: the usual config from package.json,
// with the ad-hoc signing swapped for the certificate in CSC_LINK, hardened runtime (which notarisation
// requires; electron-builder adds Electron's standard entitlements) and notarisation through the
// APPLE_API_KEY / APPLE_API_KEY_ID / APPLE_API_ISSUER environment variables.
// Used by `npm run dist:signed`; plain `npm run dist` stays ad-hoc signed and needs no Apple account.
const { build } = require("./package.json");

const { identity, ...mac } = build.mac;

module.exports = {
  ...build,
  mac: { ...mac, hardenedRuntime: true, notarize: true },
};
