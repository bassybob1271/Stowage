# BazzyBox for Mac

A BazzyBox folder in Finder that works like Dropbox: it shows in the sidebar under **Locations**, files have cloud badges, and you choose what stays on the Mac.

It's a menu-bar app plus Apple's File Provider extension (the same system Dropbox, Google Drive and OneDrive use on current macOS). Requires macOS 14 Sonoma or later.

## What members get

**Files on this Mac** (Settings → Files)
- **Online only (saves space)**, the default: every file shows in Finder but downloads when it's opened. macOS can drop local copies when the disk runs low.
- **Keep every file on this Mac**: everything downloads and works offline.
- **Always keep these folders**: pin a folder, such as a current session or the project in the edit, and it stays downloaded either way.
- In Finder, right-click → **Download Now** or **Remove Download** for any file or folder.

**Two kinds of delete**
- **Remove from this Mac** (Finder's Remove Download, or **Remove Downloads from This Mac** in the menu bar): frees disk space. The file stays in BazzyBox and the bill doesn't change.
- **Delete** (Finder's Delete), where Settings → Deleting decides what happens:
  - **Move to BazzyBox Trash** (default): the file goes to a trash folder in the cloud and can be restored from box.bazzy.io. It still counts toward storage until the Trash is emptied.
  - **Delete permanently**: gone from BazzyBox at once, and storage drops on the next daily charge.
- **Empty BazzyBox Trash** in the menu bar shows how much the Trash holds, and emptying it lowers the bill.

## Build and install (on the Mac mini or any Mac with Xcode)

1. Install Xcode from the App Store and open it once. Sign in under Xcode → Settings → Accounts with the Apple Developer account.
2. Find the Team ID: developer.apple.com → Account → Membership details.
3. Run:
   ```sh
   cd Stowage && git pull && git checkout bazzybox-mac
   BAZZY_TEAM_ID=YOURTEAMID apps/mac/build.sh
   ```
   This installs XcodeGen if needed, builds the app, copies it to /Applications and opens it.
4. Click the box icon in the menu bar → **Sign In**. A browser sheet opens on box.bazzy.io: sign in (Bazzy TV or password) and click **Connect this Mac**. The BazzyBox folder opens in Finder.

The server needs the matching update deployed: `git pull` + `./update` on the server once this branch is merged.

## Publish the installer (box.bazzy.io/mac)

Members download a signed, notarized **BazzyBox.dmg** from **box.bazzy.io/mac** (linked from the website's menu, hero and FAQ). Until one is published, that page says "Coming soon".

**One-time setup on the Mac that builds it:**

1. **Developer ID certificate:** Xcode → Settings → Accounts → your team → **Manage Certificates** → **+** → **Developer ID Application**. Only the team's Account Holder can create it.
2. **App-specific password:** account.apple.com → Sign-In and Security → App-Specific Passwords → make one called "notary".
3. **Save the notarization credentials** (it asks for that password):
   ```sh
   xcrun notarytool store-credentials bazzy-notary --apple-id YOUR_APPLE_ID --team-id YOURTEAMID
   ```

**Each release** (on the Mac mini, which also runs the server):

```sh
cd ~/BazzyBox-mac && git fetch origin && git checkout -q origin/bazzybox-mac
BAZZY_TEAM_ID=YOURTEAMID apps/mac/release.sh
```

It archives the app, signs it with Developer ID, packs `BazzyBox.dmg`, sends it to Apple to notarize (a few minutes), staples the ticket, checks it with Gatekeeper, and copies it with a `BazzyBox.json` (version, size, SHA-256) into the server's `DATA_DIR/downloads`. The server serves it at `/download/mac` right away, with no restart. Raise `MARKETING_VERSION` in `project.yml` for each new release.

## How it works

- **Sign-in:** `/desktop/link` on the server, opened in `ASWebAuthenticationSession`, ends in `bazzybox://auth?token=…`. Only the app's own sheet receives that callback. The token names a row in the server's `devices` table. Sign Out unlinks it, and the server rejects it from then on.
- **Listing:** opening a folder lists it from the server right away. Every few minutes (Settings → Sync) the app checks the whole tree (`/api/fs/:mount/tree`, NDJSON). The tree has to arrive complete, with an end marker, before anything is treated as deleted.
- **Uploads:** up to 64 MB in one request; larger files go up in resumable 8 MB chunks (tus), under Cloudflare's 100 MB request cap.
- **Local index:** SQLite in the app group container, shared by the app and the extension. Ids survive renames and moves.
- `.DS_Store`, `._*` and symlinks aren't synced.

## Known limits (v0.1)

- **Conflicts:** last write wins. If the same file is edited on two machines between syncs, the later upload replaces the earlier one. Next step: keep both as "name (conflict).ext".
- **Big libraries:** the periodic check lists the whole tree. That's fine for tens of thousands of files and free on B2, but a library in the hundreds of thousands needs a server change feed.
- **Restore from Trash** happens on box.bazzy.io for now (the `.bazzybox-trash` folder), not in the Mac app.
- **Sharing with clients:** to give the app to members, sign it with a Developer ID certificate and notarize it (`xcrun notarytool`). The build script only makes a copy for your own Macs.
