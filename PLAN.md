# Plan: public release

## Done (first setup)
- [x] Clean copy of the code (no videos, builds, personal settings); `.gitignore`.
- [x] Personal details removed: default server is `http://localhost:8086`, database `signalk`; neutral examples in docs and tests.
- [x] Data sources: InfluxDB 1.x, InfluxDB 2.x (Flux), CSV / GPX files, demo data (`electron/sources.cjs`).
- [x] First-run setup screen (`src/ui/SetupDialog.tsx`); the same form is the Data tab (`src/ui/SourceForm.tsx`).
- [x] GoPro camera motion for auto-sync (`electron/gopromotion.cjs`), tried after DJI.
- [x] Tests for the new parsers and sources (41 tests pass).
- [x] Platform: Windows only (64-bit). The code has no macOS/Linux build or hardware encoders.
- [x] Name: Sail Overlay; app ID `com.sailoverlay.app`.
- [x] License: GPL-3.0-only (`LICENSE`, `THIRD_PARTY_LICENSES.md`, package.json).

## To decide
- [ ] App icon (`build/icon.ico`, 256x256).

## Next
- [x] Git repository with first commit on GitHub (public); releases v0.1.0, v0.2.0 and v0.2.1 published with the .exe.
- [ ] Test InfluxDB 2.x against a real server (a Docker InfluxDB 2 with signalk-to-influxdb2 data).
- [ ] Test GoPro auto-sync with real HERO9+ and HERO5–8 clips; check other DJI models.
- [x] Clicked through the running app: setup, demo, CSV / GPX, a stand-in InfluxDB 2 server, a DJI clip, all export formats, restart.
- [ ] With each GitHub Release: link the FFmpeg source (see THIRD_PARTY_LICENSES.md).
- [ ] GitHub Actions: tests on push; build and attach the .exe to a Release on version tags.
- [x] Boat data export as CSV with the video time, for finding highlights (src/core/csv.ts).
- [x] README screenshots (made with demo data).
- [ ] Optional: Signal K server log import.
