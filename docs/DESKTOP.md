# Desktop app

`desktop/` is a small Electron app that opens your Hakushi server in its own window. It is a thin wrapper:
the server serves the same web UI it serves to your browser, and the app adds a dock icon, an unread badge
and a saved sign-in.

## Using it

1. Start the app. It asks for two things:
   - **Server address**, for example `mail.example.com`. `https://` is added for you. Plain `http://` is
     accepted only for addresses on your own network (`localhost`, `192.168.x.x`, `10.x.x.x`, `*.local` and
     similar), so your key is never sent unencrypted over the internet.
   - **Owner key**: `OWNER_TOKEN` from the server's `.env`.
2. The app checks the address is a Hakushi server (`/health`), signs in, and opens your inbox.

From then on it opens straight to your inbox. The **File** menu (the **Hakushi** menu on macOS) has:

- **Change Server…**: connect to a different server. The current one stays open until the new one works.
- **Sign Out**: removes the key from this computer and returns to the first screen. The address is kept.
- **Open in Browser**: the same server in your default browser.

If you rotate the owner key on the server, the app notices the next time a request is refused and asks for
the new one.

## Where the key is kept

The key is encrypted with Electron's [safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage)
before it's written to the app's settings file:

| System | Encrypted with |
|---|---|
| macOS | Your login Keychain |
| Windows | DPAPI (your Windows account) |
| Linux | The Secret Service (GNOME Keyring, KWallet). Without one, Electron falls back to a fixed key, which only hides the key from casual reading |

The settings file lives in the app's data folder (`~/Library/Application Support/Hakushi` on macOS,
`%APPDATA%\Hakushi` on Windows, `~/.config/Hakushi` on Linux).

## Security

- The server's pages run with `contextIsolation`, `sandbox` and no `nodeIntegration`, and get no preload
  script: they can't reach Electron or Node.
- The window only shows your server. Other links, including links in emails, open in your default browser.
  Pop-ups and webviews are refused.
- Permission requests are refused except notifications, clipboard writes and full screen, and only for your
  server.

## Building

```bash
cd desktop
npm install          # also downloads Electron
npm start            # build and run
npm test             # unit tests
npm run dist         # installers in desktop/release/
```

`npm run dist` builds for the system you run it on: a `.dmg` for Apple silicon Macs,
an installer on Windows, an AppImage on Linux. The **Desktop app** GitHub workflow builds all three on every
change to `desktop/` and attaches them to the run.

### Releases

Push a version tag to publish a GitHub release:

```bash
git tag v0.2.0
git push origin v0.2.0
```

The **Release** workflow builds the three installers with the tag's version (`v0.2.0` → `0.2.0`), then creates
a release for the tag with the installers attached. Its notes cover the changes since the previous `v*.*.*` tag:
Claude summarises them when the repository has an `ANTHROPIC_API_KEY` Actions secret, and otherwise (or if that
fails) they list the commits.
A tag with a suffix, such as `v0.2.0-beta.1`, is published as a pre-release.
Release builds of the Mac app run on a self-hosted runner with the labels `self-hosted`, `macOS` and `ARM64`, so
one must be registered on the repository and online. Pull request and `main` builds stay on GitHub's runners.

Intel Macs aren't built by default; add `x64` to `build.mac.target[0].arch` in `desktop/package.json` to build one.

**Release builds** of the Mac app are signed with an Apple Developer ID and notarised by Apple once the signing
secrets below are set, so they open like any other app. **Every other build** (`npm run dist`, and the workflow's
builds of `main` and pull requests) has an ad-hoc signature only, which Apple silicon needs to run it at all.
macOS blocks apps downloaded from the internet that aren't notarised, so the first time:

1. Open the app. macOS says it "could not verify" Hakushi. Click **Done**.
2. Open System Settings → Privacy & Security, scroll down and click **Open Anyway** next to Hakushi.

Or, in Terminal: `xattr -dr com.apple.quarantine /Applications/Hakushi.app`

Windows SmartScreen may ask you to confirm too.

### Signing the Mac app

Signing and notarising use a Developer ID, which is for apps distributed outside the Mac App Store: it needs an
Apple Developer Program membership, not an App Store listing. Set five GitHub Actions secrets once; release builds
then sign and notarise automatically (`npm run dist:signed`, configured in `desktop/electron-builder.signed.js`).
Without them, releases stay ad-hoc signed.

1. **Certificate.** In Xcode → Settings → Accounts → Manage Certificates, add a **Developer ID Application**
   certificate (not "Apple Distribution", which is for the App Store). In Keychain Access, export it with its
   private key as a `.p12` file with a password, then:

   ```bash
   base64 -i DeveloperID.p12 | gh secret set MAC_CERT_P12
   gh secret set MAC_CERT_PASSWORD
   ```

2. **Notarisation key.** In App Store Connect → Users and Access → Integrations → App Store Connect API, create a
   team key with **Developer** access and download the `.p8` file (you can download it only once). The page shows
   its Key ID and the Issuer ID:

   ```bash
   gh secret set APPLE_API_KEY_P8 < AuthKey_XXXXXXXXXX.p8
   gh secret set APPLE_API_KEY_ID
   gh secret set APPLE_API_ISSUER
   ```

The next tag's Mac build is then signed, notarised and checked with `spctl`, and its release notes say so.

### End-to-end test

`desktop/test/run-e2e.sh` starts a throwaway Hakushi server from the `localhost/hakushi` image (build it with
`podman compose build`) and runs the real app against it in a container with a virtual display. It walks
through onboarding, a wrong key, signing in, blocked navigation, signing back in after the session is lost,
relaunching and signing out.

The app icon is rendered from `brand/hakushi-icon.svg` by `tools/brand/make-app-icon.mjs`.
The installer window's background is Hiroshige's *The Sea off Satta in Suruga Province* (1858, public domain),
faded into the Hakushi paper colour by `tools/brand/dmg/render.mjs`.
