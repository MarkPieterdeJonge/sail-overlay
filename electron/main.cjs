// Electron main process: windows, file access, InfluxDB, ffprobe/ffmpeg jobs.
const { app, BrowserWindow, ipcMain, dialog, protocol, shell, safeStorage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { Readable } = require('node:stream');
const { once } = require('node:events');
const { readCameraMotion: readDjiMotion } = require('./djimotion.cjs');
const { readGoProMotion } = require('./gopromotion.cjs');

/** Camera tilt for auto-sync from any supported camera: DJI (attitude stream), then GoPro (GPMF). */
function readCameraMotion(ffmpeg, ffprobe, file, onProgress) {
  let current = null, cancelled = false;
  const promise = (async () => {
    for (const reader of [readDjiMotion, readGoProMotion]) {
      if (cancelled) return null;
      current = reader(ffmpeg, ffprobe, file, onProgress);
      const m = await current.promise;
      if (m) return m;
    }
    return null;
  })();
  return { promise, cancel: () => { cancelled = true; current?.cancel(); } };
}
const { makeSources } = require('./sources.cjs');

const unpacked = (p) => p.replace('app.asar', 'app.asar.unpacked');
const FFMPEG = unpacked(require('ffmpeg-static'));
const FFPROBE = unpacked(require('ffprobe-static').path);

protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true } },
]);

let win;
const cacheDir = () => path.join(app.getPath('userData'), 'cache');
const proxyDir = () => path.join(app.getPath('userData'), 'proxies');

function createWindow() {
  win = new BrowserWindow({
    width: 1680,
    height: 1020,
    backgroundColor: '#15171c',
    title: 'Sail Overlay',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  if (process.env.VITE_DEV_SERVER_URL) win.loadURL(process.env.VITE_DEV_SERVER_URL);
  else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  // Test hook for development only: the packaged .exe never runs scripts from an environment variable.
  if (!app.isPackaged && process.env.SAIL_E2E_SCRIPT) runE2E(process.env.SAIL_E2E_SCRIPT, process.env.SAIL_E2E_SHOT);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

// Test hook: run a script in the window, optionally screenshot, print the result and quit.
function runE2E(scriptPath, shotPath) {
  win.webContents.once('did-finish-load', async () => {
    let code = 0;
    try {
      const src = await fsp.readFile(scriptPath, 'utf8');
      const result = await win.webContents.executeJavaScript(src, true);
      if (shotPath) await fsp.writeFile(shotPath, (await win.webContents.capturePage()).toPNG());
      console.log('E2E_RESULT ' + JSON.stringify(result));
    } catch (e) {
      console.log('E2E_ERROR ' + (e && e.stack || e));
      code = 1;
    }
    app.exit(code);
  });
}

// ---------- media:// protocol with Range support (needed for video seeking) ----------
const MIME = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.lrf': 'video/mp4', '.mkv': 'video/x-matroska', '.webm': 'video/webm' };
function registerMedia() {
  protocol.handle('media', async (req) => {
    const u = new URL(req.url);
    const p = path.resolve(decodeURIComponent(u.pathname.slice(1)));
    // Only video files can be read this way, so the page can't use it to read other files on the PC.
    const type = MIME[path.extname(p).toLowerCase()];
    if (!type || req.method !== 'GET') return new Response('forbidden', { status: 403 });
    let stat;
    try { stat = await fsp.stat(p); } catch { return new Response('not found', { status: 404 }); }
    if (!stat.isFile()) return new Response('not found', { status: 404 });
    const size = stat.size;
    const range = req.headers.get('range');
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      let start = m && m[1] ? parseInt(m[1], 10) : 0;
      let end = m && m[2] ? parseInt(m[2], 10) : size - 1;
      if (m && !m[1] && m[2]) { start = Math.max(0, size - parseInt(m[2], 10)); end = size - 1; }
      end = Math.min(end, size - 1);
      if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
      return new Response(Readable.toWeb(fs.createReadStream(p, { start, end })), {
        status: 206,
        headers: { 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes', 'Content-Length': String(end - start + 1), 'Content-Type': type },
      });
    }
    return new Response(Readable.toWeb(fs.createReadStream(p)), {
      status: 200,
      headers: { 'Accept-Ranges': 'bytes', 'Content-Length': String(size), 'Content-Type': type },
    });
  });
}

// ---------- ffprobe ----------
function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr || err.message));
      else resolve(stdout);
    });
  });
}

function parseRate(r) {
  if (!r || r === '0/0') return null;
  const [n, d] = r.split('/').map(Number);
  if (!n || !d) return null;
  return { num: n, den: d };
}

// DJI_20260926143512_0001_D.MP4 -> "2026-09-26T14:35:12"
function timeFromFilename(name) {
  const m = /(20\d{2})(\d{2})(\d{2})[_-]?(\d{2})(\d{2})(\d{2})/.exec(name);
  if (!m) return null;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
}

async function timeFromSrt(videoPath) {
  const base = videoPath.replace(/\.[^.]+$/, '');
  for (const ext of ['.SRT', '.srt']) {
    try {
      const txt = await fsp.readFile(base + ext, 'utf8');
      const m = /(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:[.,](\d{1,3}))?/.exec(txt);
      if (m) return `${m[1]}T${m[2]}${m[3] ? '.' + m[3].padEnd(3, '0') : ''}`;
    } catch { /* no sidecar */ }
  }
  return null;
}

async function probe(file) {
  const out = await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  const j = JSON.parse(out);
  const v = (j.streams || []).find((s) => s.codec_type === 'video');
  if (!v) throw new Error('No video stream in ' + file);
  const rate = parseRate(v.r_frame_rate) || parseRate(v.avg_frame_rate) || { num: 30, den: 1 };
  let rotation = 0;
  for (const sd of v.side_data_list || []) if (typeof sd.rotation === 'number') rotation = sd.rotation;
  if (v.tags && v.tags.rotate) rotation = Number(v.tags.rotate);
  let width = v.width, height = v.height;
  if (Math.abs(rotation) % 180 === 90) [width, height] = [height, width];
  const tags = { ...(j.format.tags || {}), ...(v.tags || {}) };
  return {
    path: file,
    name: path.basename(file),
    duration: Number(j.format.duration || v.duration || 0),
    fpsNum: rate.num,
    fpsDen: rate.den,
    width,
    height,
    codec: v.codec_name,
    pixFmt: v.pix_fmt,
    hasAudio: (j.streams || []).some((s) => s.codec_type === 'audio'),
    times: {
      metadata: tags.creation_time || null,
      filename: timeFromFilename(path.basename(file)),
      srt: await timeFromSrt(file),
    },
    size: Number(j.format.size || 0),
  };
}

// ---------- InfluxDB password, encrypted with Windows' own user encryption (DPAPI via safeStorage) ----------
const credFile = () => path.join(app.getPath('userData'), 'credentials.json');
const credKey = (url, user) => `${url}|${user || ''}`;
async function readCreds() { try { return JSON.parse(await fsp.readFile(credFile(), 'utf8')); } catch { return {}; } }
async function getPassword(url, user) {
  const e = (await readCreds())[credKey(url, user)];
  if (!e || !safeStorage.isEncryptionAvailable()) return '';
  try { return safeStorage.decryptString(Buffer.from(e, 'base64')); } catch { return ''; }
}
async function setPassword(url, user, pw) {
  if (pw && !safeStorage.isEncryptionAvailable()) throw new Error('Windows could not encrypt the password, so it is only kept until the app closes.');
  const creds = await readCreds();
  if (pw) creds[credKey(url, user)] = safeStorage.encryptString(pw).toString('base64');
  else delete creds[credKey(url, user)];
  await fsp.writeFile(credFile(), JSON.stringify(creds));
  return true;
}

// ---------- InfluxDB 1.x (InfluxQL) ----------
async function influxAuth(cfg) {
  if (!cfg.username) return {};
  const pw = cfg.password ?? (await getPassword(cfg.url, cfg.username)); // the renderer doesn't keep it after a restart
  return { Authorization: 'Basic ' + Buffer.from(`${cfg.username}:${pw}`).toString('base64') };
}

/** fetch with a time limit, so an unreachable server gives an error instead of hanging. */
async function fetchTimeout(url, opts = {}, ms = 10000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } catch (e) {
    if (ctrl.signal.aborted) throw new Error(`No answer from ${new URL(url).host} within ${ms / 1000} s. Is the server on and this PC on the same network?`);
    if (e?.message === 'fetch failed') throw new Error(`Can't reach ${new URL(url).host}${e.cause?.code ? ` (${e.cause.code})` : ''}. Check the address and that the server is on.`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function influxQuery(cfg, q) {
  const u = new URL('/query', cfg.url);
  u.searchParams.set('db', cfg.db);
  u.searchParams.set('epoch', 'ms');
  u.searchParams.set('q', q);
  const r = await fetchTimeout(u, { headers: await influxAuth(cfg) }, 60000);
  const text = await r.text();
  if (!r.ok) throw new Error(`InfluxDB HTTP ${r.status}: ${text.slice(0, 300)}`);
  const j = JSON.parse(text);
  if (j.error) throw new Error(j.error);
  for (const res of j.results || []) if (res.error) throw new Error(res.error);
  return j.results || [];
}

const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const escId = (s) => String(s).replace(/"/g, '\\"');

// InfluxDB 2.x, data files and demo data (sources.cjs); kind 'influx1' or none = InfluxDB 1.x below.
let sources;
const otherSource = (cfg) => {
  sources ??= makeSources({ fetchTimeout, getSecret: getPassword });
  return cfg.kind && cfg.kind !== 'influx1' ? sources[cfg.kind] : null;
};

async function influxInfo(cfg) {
  if (otherSource(cfg)) return otherSource(cfg).info(cfg);
  const ping = await fetchTimeout(new URL('/ping', cfg.url), {}, 5000);
  const version = ping.headers.get('x-influxdb-version');
  const dbs = (await influxQuery({ ...cfg, db: '' }, 'SHOW DATABASES'))[0]?.series?.[0]?.values?.map((v) => v[0]) || [];
  let measurements = [], contexts = [], selfContext = null;
  if (cfg.db && dbs.includes(cfg.db)) {
    measurements = (await influxQuery(cfg, 'SHOW MEASUREMENTS LIMIT 2000'))[0]?.series?.[0]?.values?.map((v) => v[0]) || [];
    const ctxRes = await influxQuery(cfg, 'SHOW TAG VALUES FROM "navigation.speedOverGround" WITH KEY = "context"');
    contexts = ctxRes[0]?.series?.[0]?.values?.map((v) => v[1]) || [];
    // The own vessel is the one that has wind / heading data (AIS targets don't).
    for (const m of ['environment.wind.angleApparent', 'navigation.headingTrue', 'navigation.attitude.roll']) {
      if (!measurements.includes(m)) continue;
      const r = await influxQuery(cfg, `SHOW TAG VALUES FROM "${m}" WITH KEY = "context"`);
      const vals = r[0]?.series?.[0]?.values?.map((v) => v[1]) || [];
      if (vals.length) { selfContext = vals[0]; break; }
    }
  }
  return { version, databases: dbs, measurements, contexts, selfContext };
}


// Days that have data: [{day: 'YYYY-MM-DD', count}]
async function influxDays(cfg, measurement) {
  if (otherSource(cfg)) return otherSource(cfg).days(cfg, measurement);
  const ctx = cfg.context ? ` AND "context" = '${esc(cfg.context)}'` : '';
  const r = await influxQuery(cfg, `SELECT count("value") FROM "${escId(measurement)}" WHERE time > now() - 1000d${ctx} GROUP BY time(1d) fill(none)`);
  return (r[0]?.series?.[0]?.values || []).map((v) => ({ day: new Date(v[0]).toISOString().slice(0, 10), count: v[1] }));
}

// Raw points for one path/field in [start,end] ms, split by Signal K source. Cached on disk.
async function influxSeries(cfg, req) {
  const kind = cfg.kind || 'influx1';
  // Files and demo data are read locally: no need for the disk cache.
  if (kind === 'file' || kind === 'demo') return otherSource(cfg).series(cfg, req);
  const key = crypto.createHash('sha1').update(JSON.stringify([kind, cfg.url, cfg.org, cfg.db, cfg.context, req.path, req.field, req.start, req.end])).digest('hex');
  const file = path.join(cacheDir(), key + '.json');
  const now = Date.now();
  // Ranges that end in the past more than an hour ago don't change any more -> cache them.
  const cacheable = req.end < now - 3600e3;
  if (cacheable) {
    try {
      const hit = JSON.parse(await fsp.readFile(file, 'utf8'));
      touch(file);
      return hit;
    } catch { /* miss */ }
  }
  if (kind === 'influx2') {
    const out = await otherSource(cfg).series(cfg, req);
    if (cacheable) { await fsp.mkdir(cacheDir(), { recursive: true }); await fsp.writeFile(file, JSON.stringify(out)); }
    return out;
  }
  const ctx = cfg.context ? ` AND "context" = '${esc(cfg.context)}'` : '';
  const q = `SELECT "${escId(req.field)}" FROM "${escId(req.path)}" WHERE time >= ${Math.floor(req.start)}ms AND time <= ${Math.ceil(req.end)}ms${ctx} GROUP BY "source"`;
  const res = await influxQuery(cfg, q);
  const bySource = {};
  for (const s of res[0]?.series || []) {
    const src = (s.tags && s.tags.source) || '(none)';
    const t = [], v = [];
    for (const row of s.values) {
      if (row[1] === null || (typeof row[1] !== 'number' && typeof row[1] !== 'string')) continue; // strings: e.g. autopilot state
      t.push(row[0]);
      v.push(row[1]);
    }
    if (bySource[src]) { // merge (should not happen)
      bySource[src].t.push(...t); bySource[src].v.push(...v);
    } else bySource[src] = { t, v };
  }
  const out = { bySource };
  if (cacheable) {
    await fsp.mkdir(cacheDir(), { recursive: true });
    await fsp.writeFile(file, JSON.stringify(out));
  }
  return out;
}

// Mark a cache file as used (Windows usually doesn't update access times), so pruning keeps it.
function touch(file) { const n = new Date(); fsp.utimes(file, n, n).catch(() => {}); }

// Keep the query cache from growing forever: drop files unused for 90 days, then the oldest beyond 2 GB.
// Preview copies are left alone (a project may still point at one), except unfinished ".part" files.
async function pruneCache({ maxAgeDays = 90, maxBytes = 2 * 1024 ** 3 } = {}) {
  let files = [];
  try {
    for (const name of await fsp.readdir(cacheDir())) {
      const p = path.join(cacheDir(), name);
      const s = await fsp.stat(p).catch(() => null);
      if (s?.isFile()) files.push({ p, t: s.mtimeMs, size: s.size });
    }
  } catch { return { removed: 0 }; }
  const cutoff = Date.now() - maxAgeDays * 86400e3;
  files.sort((a, b) => b.t - a.t); // newest first
  let total = 0, removed = 0;
  for (const f of files) {
    total += f.size;
    if (f.t < cutoff || total > maxBytes) { await fsp.rm(f.p, { force: true }).catch(() => {}); removed++; }
  }
  try {
    for (const name of await fsp.readdir(proxyDir())) if (name.endsWith('.part.mp4') && !proxyJobs.size) await fsp.rm(path.join(proxyDir(), name), { force: true }).catch(() => {});
  } catch { /* no proxies yet */ }
  return { removed, kept: files.length - removed };
}

// ---------- proxies ----------
const proxyJobs = new Map();
const proxyBuilds = new Map(); // output path -> promise, so two requests for one file share one ffmpeg run
async function makeProxy(file) {
  // Size and modification time are part of the key: a re-saved file with the same name gets a fresh copy.
  const stat = await fsp.stat(file);
  const key = crypto.createHash('sha1').update(JSON.stringify([file, stat.size, stat.mtimeMs])).digest('hex').slice(0, 16);
  await fsp.mkdir(proxyDir(), { recursive: true });
  const out = path.join(proxyDir(), key + '.mp4');
  try { await fsp.access(out); return out; } catch { /* build it */ }
  if (!proxyBuilds.has(out)) proxyBuilds.set(out, buildProxy(file, out).finally(() => proxyBuilds.delete(out)));
  return proxyBuilds.get(out);
}

async function buildProxy(file, out) {
  const tmp = out + '.part.mp4';
  const info = await probe(file);
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG, ['-y', '-i', file, '-vf', 'scale=-2:720', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-pix_fmt', 'yuv420p',
      '-g', '15', '-c:a', 'aac', '-b:a', '128k', '-progress', 'pipe:1', '-nostats', tmp], { windowsHide: true });
    proxyJobs.set(file, p);
    let err = '';
    p.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    p.stdout.on('data', (d) => {
      const m = /out_time_us=(\d+)/.exec(String(d));
      if (m && win) win.webContents.send('proxy:progress', { file, progress: Math.min(1, Number(m[1]) / 1e6 / (info.duration || 1)) });
    });
    p.on('close', async (code) => {
      proxyJobs.delete(file);
      if (code === 0) {
        try { await fsp.rename(tmp, out); resolve(out); } catch (e) { reject(e); }
      } else {
        fsp.rm(tmp, { force: true }).catch(() => {});
        reject(new Error('Preview copy failed: ' + err.slice(-800)));
      }
    });
  });
}

// ---------- camera motion for auto-sync (DJI attitude stream), cached per file version ----------
const motionJobs = new Set();
async function cameraMotion(file) {
  const stat = await fsp.stat(file);
  const key = crypto.createHash('sha1').update(JSON.stringify(['motion-v2', file, stat.size, stat.mtimeMs])).digest('hex');
  const cacheFile = path.join(cacheDir(), 'motion-' + key + '.json');
  try { const hit = JSON.parse(await fsp.readFile(cacheFile, 'utf8')); touch(cacheFile); return hit; } catch { /* not read yet */ }
  const job = readCameraMotion(FFMPEG, FFPROBE, file, (progress) => { if (win) win.webContents.send('motion:progress', { file, progress }); });
  motionJobs.add(job);
  try {
    const m = await job.promise; // null = no DJI motion data in this file (cached too)
    await fsp.mkdir(cacheDir(), { recursive: true });
    await fsp.writeFile(cacheFile, JSON.stringify(m));
    return m;
  } finally {
    motionJobs.delete(job);
  }
}

// ---------- export jobs (frames are rendered in the window and piped to ffmpeg) ----------
const jobs = new Map();
let jobSeq = 0;

// GPU encoders: quality q is on the libx264 CRF scale (lower = better); each maps it to its own constant-quality mode.
const amfQp = (q) => ['-rc', 'cqp', '-qp_i', String(q + 2), '-qp_p', String(q + 4), '-qp_b', String(q + 6)];
const HW_ENCODERS = {
  h264_nvenc: (q) => ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', String(q + 1), '-b:v', '0'],
  hevc_nvenc: (q) => ['-c:v', 'hevc_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', String(q + 3), '-b:v', '0', '-tag:v', 'hvc1'],
  h264_amf: (q) => ['-c:v', 'h264_amf', '-usage', 'transcoding', '-quality', 'quality', ...amfQp(q)],
  hevc_amf: (q) => ['-c:v', 'hevc_amf', '-usage', 'transcoding', '-quality', 'quality', ...amfQp(q), '-tag:v', 'hvc1'],
  h264_qsv: (q) => ['-c:v', 'h264_qsv', '-preset', 'slow', '-global_quality', String(q + 4)],
  hevc_qsv: (q) => ['-c:v', 'hevc_qsv', '-preset', 'slow', '-global_quality', String(q + 6), '-tag:v', 'hvc1'],
};

// Which GPU encoders actually work on this PC (driver + hardware present): try a tiny encode with each, once.
let encoderCheck = null;
function availableEncoders() {
  encoderCheck ??= Promise.all(Object.keys(HW_ENCODERS).map((name) => new Promise((resolve) => {
    const p = spawn(FFMPEG, ['-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=640x360:r=30', '-frames:v', '5',
      '-pix_fmt', 'yuv420p', ...HW_ENCODERS[name](20), '-f', 'null', '-'], { windowsHide: true });
    const t = setTimeout(() => p.kill(), 15000);
    p.on('error', () => { clearTimeout(t); resolve(null); });
    p.on('close', (code) => { clearTimeout(t); resolve(code === 0 ? name : null); });
  }))).then((r) => ['libx264', ...r.filter(Boolean)]);
  return encoderCheck;
}

function exportArgs(o) {
  const fps = `${o.fpsNum}/${o.fpsDen}`;
  // The renderer sends only the parts of the frame with widgets, stacked into one small frame (see export.ts).
  const regions = o.regions?.length ? o.regions : [{ x: 0, y: 0, w: o.packW ?? o.width, h: o.packH ?? o.height, py: 0 }];
  const packW = o.regions?.length ? o.packW : regions[0].w, packH = o.regions?.length ? o.packH : regions[0].h;
  const inFps = o.halfRate ? `${o.fpsNum}/${o.fpsDen * 2}` : fps;
  const raw = ['-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${packW}x${packH}`, '-framerate', inFps, '-i', '-'];
  const crops = (input) => {
    const n = regions.length;
    const g = [n > 1 ? `[${input}]split=${n}${regions.map((_, k) => `[s${k}]`).join('')}` : `[${input}]null[s0]`];
    regions.forEach((r, k) => g.push(`[s${k}]crop=${r.w}:${r.h}:0:${r.py}[c${k}]`));
    return g;
  };
  if (o.mode === 'overlay') {
    // Cut the pieces out again and lay them on a transparent full-size frame (copying pixels, so alpha is kept exactly).
    const g = crops('0:v');
    // At half rate the last frame is cloned once so the doubled stream ends with it too; -frames:v trims to the exact count.
    const up = o.halfRate ? `,tpad=stop_mode=clone:stop=1,fps=${fps}` : '';
    const tail = `pad=${o.width}:${o.height}:0:0:color=black@0${up}[o]`;
    if (regions.length === 1) {
      const r = regions[0];
      g.push(`[c0]pad=${o.width}:${o.height}:${r.x}:${r.y}:color=black@0${up}[o]`);
    } else {
      g.push(`${regions.map((_, k) => `[c${k}]`).join('')}xstack=inputs=${regions.length}:layout=${regions.map((r) => `${r.x}_${r.y}`).join('|')}:fill=black@0,${tail}`);
    }
    const total = Math.max(1, Math.round((o.duration * o.fpsNum) / o.fpsDen));
    const head = ['-y', '-hide_banner', ...raw, '-filter_complex', g.join(';'), '-map', '[o]', '-frames:v', String(total)];
    if (o.overlayFormat === 'webm') {
      // VP9 keeps alpha only in yuva420p and without alt-ref frames.
      // Realtime mode: about 3x faster than good / cpu-used 4 on a 4K overlay, SSIM 0.9997 for both, file about 20% bigger.
      return [...head, '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-crf', String(o.webmQ ?? 24), '-b:v', '0',
        '-deadline', 'realtime', '-cpu-used', '5', '-row-mt', '1', '-tile-columns', '4', '-auto-alt-ref', '0', o.output];
    }
    if (o.overlayFormat === 'png') {
      return [...head, '-c:v', 'png', '-pix_fmt', 'rgba', '-start_number', '0', '-f', 'image2', pngPattern(o.output)];
    }
    return [...head, '-c:v', 'prores_ks', '-profile:v', '4444',
      '-pix_fmt', 'yuva444p10le', '-alpha_bits', '16', '-vendor', 'apl0', '-qscale:v', String(o.proresQ ?? 9), o.output];
  }
  const v = [];
  const q = o.quality ?? 18;
  if (HW_ENCODERS[o.codec]) v.push(...HW_ENCODERS[o.codec](q));
  else v.push('-c:v', 'libx264', '-preset', 'medium', '-crf', String(q));
  // Each piece is laid over the video at its own position; at half rate, overlay repeats the last piece for in-between frames.
  const g = crops('1:v');
  let base = '0:v';
  regions.forEach((r, k) => { g.push(`[${base}][c${k}]overlay=${r.x}:${r.y}:format=auto:eof_action=${o.halfRate ? 'repeat' : 'pass'}[m${k}]`); base = `m${k}`; });
  g.push(`[${base}]format=yuv420p[v]`);
  return ['-y', '-hide_banner', '-ss', String(o.start), '-t', String(o.duration), '-i', o.input, ...raw,
    '-filter_complex', g.join(';'), '-map', '[v]', '-map', '0:a?', ...v, '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-shortest', o.output];
}
// A PNG overlay is a folder of frame_000000.png, frame_000001.png, …
const PNG_FRAME = /^frame_\d{6}\.png$/;
const pngPattern = (dir) => path.join(dir, 'frame_%06d.png');
async function clearPngFrames(dir) {
  let names = [];
  try { names = await fsp.readdir(dir); } catch { return; }
  await Promise.all(names.filter((n) => PNG_FRAME.test(n)).map((n) => fsp.rm(path.join(dir, n), { force: true }).catch(() => {})));
}

ipcMain.handle('export:start', async (_e, o) => {
  const id = ++jobSeq;
  const png = o.mode === 'overlay' && o.overlayFormat === 'png';
  if (png) {
    await fsp.mkdir(o.output, { recursive: true });
    await clearPngFrames(o.output); // frames from an earlier, longer export would otherwise be left at the end
  }
  const args = exportArgs(o);
  const proc = spawn(FFMPEG, args, { windowsHide: true });
  const job = { proc, log: '', exited: false, code: null, output: o.output, png };
  job.closed = new Promise((res) => proc.on('close', (code) => { job.exited = true; job.code = code; res(code); }));
  proc.stderr.on('data', (d) => { job.log = (job.log + d).slice(-20000); });
  proc.stdin.on('error', () => { /* reported via exit code */ });
  jobs.set(id, job);
  return id;
});

ipcMain.handle('export:frame', async (_e, id, buf) => {
  const job = jobs.get(id);
  if (!job || job.exited) throw new Error('ffmpeg stopped: ' + (job ? job.log.slice(-1500) : 'no job'));
  const ok = job.proc.stdin.write(Buffer.from(buf));
  if (!ok) await Promise.race([once(job.proc.stdin, 'drain'), job.closed]);
  if (job.exited) throw new Error('ffmpeg stopped: ' + job.log.slice(-1500));
  return true;
});

ipcMain.handle('export:finish', async (_e, id) => {
  const job = jobs.get(id);
  if (!job) return { ok: false, log: 'no job' };
  job.proc.stdin.end();
  const code = await job.closed;
  jobs.delete(id);
  if (code !== 0) await removePartial(job);
  return { ok: code === 0, log: job.log.slice(-4000) };
});

ipcMain.handle('export:cancel', async (_e, id) => {
  const job = jobs.get(id);
  if (!job) return;
  job.proc.kill('SIGKILL');
  await job.closed;
  jobs.delete(id);
  await removePartial(job);
});

// A cancelled or failed export leaves a file that won't open: remove it.
// For a PNG folder only our own frames go, and the folder too if that leaves it empty.
async function removePartial(job) {
  if (job.png) {
    await clearPngFrames(job.output);
    try { await fsp.rmdir(job.output); } catch { /* not empty or gone: leave it */ }
    return;
  }
  try { await fsp.rm(job.output, { force: true }); } catch { /* still locked: leave it */ }
}

// ---------- misc IPC ----------
const wrap = (fn) => async (_e, ...args) => {
  try { return { ok: true, value: await fn(...args) }; } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
};

ipcMain.handle('probe', wrap((file) => probe(file)));
ipcMain.handle('influx:info', wrap((cfg) => influxInfo(cfg)));
ipcMain.handle('password:set', wrap((url, user, pw) => setPassword(url, user, pw)));
ipcMain.handle('password:has', wrap(async (url, user) => !!(await getPassword(url, user))));
ipcMain.handle('influx:days', wrap((cfg, m) => influxDays(cfg, m)));
ipcMain.handle('influx:series', wrap((cfg, req) => influxSeries(cfg, req)));
ipcMain.handle('proxy:make', wrap((file) => makeProxy(file)));
ipcMain.handle('export:encoders', wrap(() => availableEncoders()));
ipcMain.handle('camera:motion', wrap((file) => cameraMotion(file)));
ipcMain.handle('cache:clear', wrap(async () => { await fsp.rm(cacheDir(), { recursive: true, force: true }); return true; }));

ipcMain.handle('dialog:openDataFiles', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose data files', properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Boat data (CSV, GPX)', extensions: ['csv', 'CSV', 'txt', 'gpx', 'GPX'] }],
  });
  return r.canceled ? [] : r.filePaths;
});

ipcMain.handle('dialog:openVideos', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Add videos', properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Video', extensions: ['mp4', 'MP4', 'mov', 'MOV', 'm4v', 'mkv'] }],
  });
  return r.canceled ? [] : r.filePaths;
});

ipcMain.handle('dialog:saveFile', async (_e, opts) => {
  const r = await dialog.showSaveDialog(win, opts);
  return r.canceled ? null : r.filePath;
});

ipcMain.handle('project:save', wrap(async (file, json) => { await fsp.writeFile(file, json, 'utf8'); return file; }));
ipcMain.handle('text:save', wrap(async (file, text) => { await fsp.writeFile(file, text, 'utf8'); return file; }));
ipcMain.handle('project:open', wrap(async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Open project', properties: ['openFile'], filters: [{ name: 'Sail Overlay project', extensions: ['sailoverlay.json', 'json'] }] });
  if (r.canceled) return null;
  return { path: r.filePaths[0], json: await fsp.readFile(r.filePaths[0], 'utf8') };
}));
ipcMain.handle('shell:showItem', (_e, p) => shell.showItemInFolder(p));
ipcMain.handle('file:exists', async (_e, p) => { try { await fsp.access(p); return true; } catch { return false; } });

app.whenReady().then(() => {
  registerMedia();
  createWindow();
  setTimeout(() => pruneCache().catch(() => {}), 20000); // in the background, after start-up
});
app.on('window-all-closed', async () => {
  for (const p of proxyJobs.values()) p.kill('SIGKILL');
  for (const m of motionJobs) m.cancel();
  // Stop running exports and remove their unfinished files (wait at most 3 s for ffmpeg to let go of them).
  const running = [...jobs.values()];
  for (const j of running) j.proc.kill('SIGKILL');
  await Promise.race([Promise.all(running.map((j) => j.closed)), new Promise((r) => setTimeout(r, 3000))]);
  await Promise.all(running.map((j) => removePartial(j)));
  app.quit();
});
