# Sail Overlay (public version)

Electron + Vite + React 19 + TypeScript + zustand. Overlays Signal K boat data on sailing videos. See README.md.

## Commands
- `npm test` — unit tests (node --test, tests/*.test.ts). Run only these unless asked.
- `npx tsc --noEmit` — typecheck.
- `npm run dist` — portable .exe; only when asked.
- Run `npm ci` once after cloning to install dependencies.

## Layout
- `src/core/` pure logic (no DOM); `src/ui/` React; `src/export.ts`; `src/data.ts` data loading.
- `electron/main.cjs` main process; `electron/sources.cjs` InfluxDB 2 / CSV / GPX / demo; `electron/*motion.cjs` camera motion.
- Project settings type: `InfluxConfig` in `src/core/types.ts` (also used for non-Influx sources; `kind` picks the source).

## Rules (keep token use low)
- Don't read node_modules, dist, release, or video files. Don't take screenshots or run the app unless asked.
- Read only the files and line ranges needed; prefer Grep with context over reading whole files.
- Keep command output short (filter with Select-String / Select-Object).
- No subagents or parallel sessions.
- Answer briefly: what changed, test result.
- Don't change the widget smoothing option or its defaults.
- No personal data (IP addresses, database names, vessel ids, real recordings) in code, tests or docs.
- Update PLAN.md when a step is done.
