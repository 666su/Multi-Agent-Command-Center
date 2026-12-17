# Third-party notices

## 叠号 / Multi-Agent Account Manager

- Upstream: https://github.com/ldjx7/multi-agent-account-manager
- License: Apache License 2.0 (see `app/LICENSE`)
- Base commit used: `d3a228e` (v0.9.0, 2026-12-16)
- Usage: the account center and desktop shell under `app/` are derived from this project.
- Modifications:
  - added `app/src/extensions/local/index.ts` (command center tab)
  - relaxed `frame-src` in `app/src-tauri/tauri.conf.json` to allow the embedded control plane
  - removed the ignore of `src/extensions/local/` in `app/.gitignore`
- This project is an independent repository and does not track the upstream remote.

## Other dependencies

- Electron / electron-builder: MIT (used only by the optional lightweight desktop shell)
- Node.js built-in modules: used by the VPS control plane
- DSH (@deepseek-ai/dsh): installed separately on the VPS; see its license at installation time
- Android build uses the Android SDK command-line tools; the APK includes no third-party runtime libraries
