# Desktop Build & Install

Build and install the packaged Nestor desktop app on macOS (`.dmg`) or Windows (NSIS `.exe`).

## One-Command Build & Install

```bash
pnpm desktop:install
```

Quit any running Nestor app before running `desktop:install`; the script refuses to overwrite a running app and never kills existing processes.

Useful flags:

- `pnpm desktop:install -- --dry-run` — print the planned steps without building or modifying files.
- `pnpm desktop:install -- --skip-build` — install the existing artifact in `apps/desktop/release/`.
- `pnpm desktop:install -- --silent` — Windows only: run the NSIS installer silently (`/S`) into `%LOCALAPPDATA%\Programs\Nestor`.
- `pnpm desktop:install -- --no-sign` — force unsigned local packaging (`CSC_IDENTITY_AUTO_DISCOVERY=false`, already the default when `CSC_LINK` is unset).

## Build Installers Without Installing

- **macOS (Apple Silicon `.dmg`):** `pnpm desktop:package:mac`
  - Output: `apps/desktop/release/Nestor-<version>-arm64.dmg`
  - Unpacked `.app` bundle only: `pnpm --filter @nestor/desktop package:mac:dir`
- **Windows (`x64` NSIS `.exe` + portable `.exe`):** `pnpm desktop:package:win`
  - NSIS installer: `apps/desktop/release/Nestor-<version>-x64.exe`
  - Portable build: `apps/desktop/release/Nestor-<version>-x64-portable.exe`

Code signing auto-discovery is disabled locally unless `CSC_LINK` is configured, so release environments with signing certificates work without config changes.

## Chrome Companion Extension Folder

On startup and whenever you click **Open extension folder** in Nestor, the app automatically mirrors its bundled extension into a stable, upgrade-safe folder inside your Nestor data directory:

- **macOS:** `~/Library/Application Support/Nestor/browser-extension`
- **Windows:** `%APPDATA%\Nestor\browser-extension`

Turn on Developer mode in `chrome://extensions` and drag that folder onto the page once, or point **Load unpacked** at it. Leave Developer mode on. After upgrading or reinstalling Nestor, restart Nestor (which refreshes `<userData>/browser-extension` automatically when the build ID changes). The extension loads the new files by itself. Versions before 0.3.3 need one click on **Reload** in `chrome://extensions`.
