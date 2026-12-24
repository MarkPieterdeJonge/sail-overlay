# Sail Overlay

Desktop app for Windows 10 / 11 (64-bit) that puts your boat's data — speed, wind, heel, heading, autopilot, track — on top of your sailing videos.
**Only tested with influxDB v1 and dji footage.**


![Sailing video with a Sail Overlay: wind dial, speed over ground, speed through water, polar ratio and roll](docs/result.jpg)

- **Data sources:** Signal K data in **InfluxDB 1.x** (`signalk-to-influxdb`) or **InfluxDB 2.x** (`signalk-to-influxdb2`), **CSV / GPX files**, or built-in **demo data** to try the app.
- **Outputs:** a transparent overlay (ProRes 4444 `.mov`, WebM, or PNG frames) to put above the clip in your video editor, or the **full video** with the overlay burned in (H.264 / H.265, on the CPU or an AMD, NVIDIA or Intel GPU). Or the **boat data as a CSV** with the time in the video, to find highlights.
- **Sync:** one clock offset per recording day. **Auto-sync** finds it from the camera's own motion (DJI Action, GoPro HERO9+), whichever way the camera is mounted.
- **Widgets:** value + sparkline, center bar (rudder), graph, compass tape, wind, track map, autopilot status, clock, text, background band. Drag them in the video and edit them on the right.

Nothing is sent anywhere except to the data source you choose. Passwords and tokens are stored encrypted for your Windows user, never in project files.

## Download and use (Windows)

**[Download the .exe from the Releases page](https://github.com/MarkPieterdeJonge/sail-overlay/releases)**: under *Assets*, choose `SailOverlay-<version>-portable.exe`.

There is nothing to install, and you don't need the source code, Node.js or FFmpeg.

1. **Double-click the .exe.** It unpacks itself each time, so the window can take a few seconds to appear.
2. **If Windows shows "Windows protected your PC"**, choose **More info**, then **Run anyway**. This appears because the app isn't code-signed.
3. **Choose where your boat data is** and click **Start**. No data at hand? Choose **Demo data**.
4. **Click + Add videos** and pick your clips.
5. **Sync the time** in the left panel, so the data matches the video.
6. **Arrange the widgets:** drag them in the video, and change them in the right panel.
7. **Click Export…** and choose a transparent overlay for your video editor, or the finished video with the overlay in it.

More detail on each step is under [Getting started](#getting-started). To update, download the newer .exe and use that instead; your settings are kept. To remove the app, delete the .exe.

## Screenshots

The editor: clips and time sync on the left, widgets on the right, the logged data below the video.

![The editor](docs/editor.png)

| Setup on first start | Export |
|---|---|
| ![Setup screen](docs/setup.png) | ![Export dialog](docs/export.png) |

*These three were made with the built-in demo data on a drawn scene; the picture at the top is a real sailing video.*

## Build from source (for developers)

You only need this to change the app. To use it, [download the .exe](#download-and-use-windows).

```powershell
npm install
npm run dev        # development, with hot reload
npm test           # unit tests
npm run dist       # portable .exe in release/
```

FFmpeg comes bundled through `ffmpeg-static` / `ffprobe-static`.

## Getting started

1. On first start, choose where your data is. **Demo data** works straight away.
2. **+ Add videos.** Clips are grouped by recording day. The camera time comes from the file's metadata, a DJI file name or an `.SRT` file.
3. **Time sync** (left panel), once per day:
   - **Auto-sync** compares the camera's tilt with the boat's logged roll and pitch. The match score is 0–1; about 0.7–0.8 is typical and good, because the camera also moves a little relative to the hull. What matters is that the best match clearly beats the next-best one; weak matches are only applied if you choose *Apply anyway*.
   - Or type the real time at a frame, or match an event (a tack) in the graph, then fine-tune by frames.
4. **Channels tab:** which Signal K path each value comes from, units, and which source if several devices send the same path.
5. **Export…**

### Data sources

| Source | Notes |
|---|---|
| InfluxDB 1.x | URL, database, optional user and password. Measurement = Signal K path, field `value` (`lat`/`lon` for position, `stringValue` for text), tags `context` and `source`. |
| InfluxDB 2.x | URL, organization, API token (read access), bucket. Same layout as written by `signalk-to-influxdb2`. *Not yet tested against a real server.* |
| CSV | A `time` column (ISO 8601 in UTC, or epoch seconds / milliseconds) and one column per Signal K path, in Signal K units (m/s, radians). Use `path:field` for other fields, e.g. `navigation.position:lat`. Comma, semicolon or tab separated. |
| GPX | Track points give position; speed and course over ground are computed. |
| Demo | A made-up boat tacking upwind, on any date. |

### Boat data as CSV, for finding highlights

**Export… → Data (CSV)** writes a table with one row per second (or 0.5 / 0.1 s) of the clip, or of all clips of the day in one file. Sync the time first: the export uses the same sync as the overlay.

| Column | Meaning |
|---|---|
| `file` | Full path of the original video |
| `video_time_s` | Seconds from the start of that original video |
| `frame` | The same moment as a frame number, counted from 0 |
| `utc` | Time of the boat data |
| `SOG (kn)`, `Roll (deg)`, … | Every channel that has data, with its unit. Not smoothed; empty = no data at that moment |

If your video editor has an MCP server, an AI assistant such as Claude can read this file, pick the moments and place them on the timeline. An example of what to ask:

> Read `2024-06-15_data.csv`. Find the 8 best moments: highest speed (SOG), most heel (Roll), strongest wind (TWS) and tacks (TWA changes sign). Show me the list first, with the file, start, end and reason. Then put them on the timeline of my video editor in order of time, each from 3 s before to 5 s after the moment.

The times belong to the original video. If you also want the overlay in the highlights, export it for the whole clip, so that both start at frame 0.

### Cameras for auto-sync

| Camera | Motion data | Status |
|---|---|---|
| DJI Action 2 | attitude stream ("DJI dbgi") | tested |
| Other DJI Action / Osmo models | same stream, if present | untested |
| GoPro HERO9 and later | GPMF gravity vector (GRAV) | untested |
| GoPro HERO5–8 | GPMF accelerometer (ACCL) | untested, less precise |

Without motion data, use the manual sync methods. Reports with sample files are welcome.

## Code

| Path | What |
|---|---|
| `src/core/` | Plain TypeScript, no DOM: types, units, interpolation, smoothing, sync math, auto-sync correlation, the canvas renderer. |
| `src/ui/` | React editor. `SourceForm.tsx` / `SetupDialog.tsx`: data source settings and first-run setup. |
| `src/export.ts` | Renders frames on an OffscreenCanvas and pipes them to ffmpeg. |
| `electron/main.cjs` | InfluxDB 1.x, disk cache, ffprobe, preview copies, export jobs, `media://` protocol. |
| `electron/sources.cjs` | InfluxDB 2.x, CSV / GPX files, demo data. |
| `electron/djimotion.cjs`, `electron/gopromotion.cjs` | Camera motion readers for auto-sync. |

## License

[GPL-3.0](LICENSE). You may use, share and change it; versions you share must stay open source under the same licence. Bundled components and their licences: [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
