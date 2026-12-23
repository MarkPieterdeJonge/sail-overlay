# Third-party software

Sail Overlay is licensed under the GNU General Public License v3.0 (see `LICENSE`). The release builds include:

| Component | Version | License | Notes |
|---|---|---|---|
| FFmpeg (`ffmpeg.exe`, via `ffmpeg-static`) | 6.1.1 (gyan.dev "essentials" build) | GPL-3.0-or-later | Built with `--enable-gpl --enable-version3`, no non-free parts. |
| FFprobe (`ffprobe.exe`, via `ffprobe-static`) | 4.0.2 (bundled with ffprobe-static 3.1.0) | GPL-3.0-or-later | Same FFmpeg licence; the npm wrapper itself is MIT. |
| Electron (includes Chromium and Node.js) | 45 | MIT; Chromium components under their own licences | Release builds include Electron's `LICENSE` and `LICENSES.chromium.html`. |
| React, React DOM, scheduler | 19 | MIT | |
| zustand | 5 | MIT | |
| Inter font (`@fontsource/inter`) | 5 | SIL Open Font License 1.1 | |

## FFmpeg source code

The GPL requires that the source code of the FFmpeg binaries is available to anyone who receives them. Each release
should link to the exact FFmpeg source used for that build:

- FFmpeg 6.1.1 (`ffmpeg.exe`): https://ffmpeg.org/releases/ffmpeg-6.1.1.tar.xz
- FFmpeg 4.0.2 (`ffprobe.exe`): https://ffmpeg.org/releases/ffmpeg-4.0.2.tar.xz
- Build information for `ffmpeg.exe`: https://www.gyan.dev/ffmpeg/builds/

If the FFmpeg version changes (`npm update ffmpeg-static`), update this file.
