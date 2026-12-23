// Data sources besides InfluxDB 1.x (which lives in main.cjs): InfluxDB 2.x, CSV / GPX files, and generated demo data.
// Each one answers the same three questions as InfluxDB 1.x:
//   info(cfg)              -> { version, databases, measurements, contexts, selfContext }
//   days(cfg, path)        -> [{ day: 'YYYY-MM-DD', count }]
//   series(cfg, req)       -> { bySource: { [source]: { t: ms[], v: (number|string)[] } } }   req = { path, field, start, end }
// Values are in Signal K units (SI: m/s, radians, ...), like Signal K writes them to InfluxDB.
const fsp = require('node:fs/promises');
const path = require('node:path');

// ---------------------------------------------------------------- InfluxDB 2.x (Flux), signalk-to-influxdb2 layout
// The plugin writes measurement = Signal K path, tags context / source / self, field "value" (lat / lon for positions).

/** Parses the CSV that InfluxDB 2.x returns for a Flux query (one or more tables, each with its own header). */
function parseFluxCsv(text) {
  const rows = [];
  let header = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) { header = null; continue; }
    if (line.startsWith('#')) continue; // annotations
    const cells = splitCsv(line, ',');
    if (!header) { header = cells; continue; }
    const row = {};
    header.forEach((h, i) => { if (h) row[h] = cells[i]; });
    rows.push(row);
  }
  return rows;
}

/** One CSV line into cells; handles "quoted, cells" and "" escapes. */
function splitCsv(line, sep) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out;
}

const fluxStr = (s) => JSON.stringify(String(s)); // Flux string literals use the same escaping as JSON
const iso = (ms) => new Date(ms).toISOString();
const asValue = (s) => (s !== '' && s !== undefined && Number.isFinite(Number(s)) ? Number(s) : s);

function influx2(helpers) {
  const { fetchTimeout, getSecret } = helpers;
  const token = async (cfg) => cfg.password ?? (await getSecret(cfg.url, 'token@' + (cfg.org || '')));
  const headers = async (cfg, extra = {}) => ({ Authorization: 'Token ' + (await token(cfg)), ...extra });

  async function flux(cfg, query) {
    const u = new URL('/api/v2/query', cfg.url);
    u.searchParams.set('org', cfg.org || '');
    const r = await fetchTimeout(u, {
      method: 'POST',
      headers: await headers(cfg, { 'Content-Type': 'application/vnd.flux', Accept: 'application/csv' }),
      body: query,
    }, 60000);
    const text = await r.text();
    if (!r.ok) {
      let msg = text.slice(0, 300);
      try { msg = JSON.parse(text).message || msg; } catch { /* plain text */ }
      throw new Error(`InfluxDB HTTP ${r.status}: ${msg}`);
    }
    return parseFluxCsv(text);
  }

  const ctxFilter = (cfg) => (cfg.context ? ` and r.context == ${fluxStr(cfg.context)}` : '');

  return {
    async info(cfg) {
      const h = await fetchTimeout(new URL('/health', cfg.url), {}, 5000);
      const version = (await h.json().catch(() => ({}))).version || null;
      const b = await fetchTimeout(new URL(`/api/v2/buckets?limit=100&org=${encodeURIComponent(cfg.org || '')}`, cfg.url), { headers: await headers(cfg) }, 10000);
      if (!b.ok) throw new Error(`InfluxDB HTTP ${b.status}: ${(await b.json().catch(() => ({}))).message || b.statusText} (check the organization and the token)`);
      const databases = ((await b.json()).buckets || []).map((x) => x.name).filter((n) => !n.startsWith('_'));
      let measurements = [], contexts = [], selfContext = null;
      if (cfg.db && databases.includes(cfg.db)) {
        const B = fluxStr(cfg.db);
        measurements = (await flux(cfg, `import "influxdata/influxdb/schema"\nschema.measurements(bucket: ${B}, start: -1000d)`)).map((r) => r._value);
        const tagValues = async (m, predicate = '') => (await flux(cfg,
          `import "influxdata/influxdb/schema"\nschema.measurementTagValues(bucket: ${B}, measurement: ${fluxStr(m)}, tag: "context", start: -1000d${predicate})`)).map((r) => r._value);
        if (measurements.includes('navigation.speedOverGround')) contexts = await tagValues('navigation.speedOverGround');
        // The plugin tags the own vessel with self=true; otherwise use the one that has wind / heading data (AIS targets don't).
        try {
          const self = await flux(cfg, `import "influxdata/influxdb/schema"\nschema.tagValues(bucket: ${B}, tag: "context", predicate: (r) => r.self == "true", start: -1000d)`);
          selfContext = self[0]?._value || null;
        } catch { /* no self tag */ }
        for (const m of ['environment.wind.angleApparent', 'navigation.headingTrue', 'navigation.attitude.roll']) {
          if (selfContext) break;
          if (!measurements.includes(m)) continue;
          selfContext = (await tagValues(m))[0] || null;
        }
        if (selfContext && !contexts.includes(selfContext)) contexts.unshift(selfContext);
      }
      return { version, databases, measurements, contexts, selfContext };
    },

    async days(cfg, measurement) {
      const rows = await flux(cfg, `from(bucket: ${fluxStr(cfg.db)})
  |> range(start: -1000d)
  |> filter(fn: (r) => r._measurement == ${fluxStr(measurement)}${ctxFilter(cfg)})
  |> group()
  |> aggregateWindow(every: 1d, fn: count, createEmpty: false)`);
      // aggregateWindow stamps each day with its end time: step back 1 ms to get the day itself.
      return rows.filter((r) => Number(r._value) > 0).map((r) => ({ day: iso(Date.parse(r._time) - 1).slice(0, 10), count: Number(r._value) }));
    },

    async series(cfg, req) {
      const rows = await flux(cfg, `from(bucket: ${fluxStr(cfg.db)})
  |> range(start: ${iso(Math.floor(req.start))}, stop: ${iso(Math.ceil(req.end) + 1)})
  |> filter(fn: (r) => r._measurement == ${fluxStr(req.path)} and r._field == ${fluxStr(req.field)}${ctxFilter(cfg)})
  |> keep(columns: ["_time", "_value", "source"])`);
      const bySource = {};
      for (const r of rows) {
        if (r._value === undefined || r._value === '') continue;
        const s = (bySource[r.source || '(none)'] ??= { t: [], v: [] });
        s.t.push(Date.parse(r._time));
        s.v.push(asValue(r._value));
      }
      for (const s of Object.values(bySource)) sortByTime(s);
      return { bySource };
    },
  };
}

function sortByTime(s) {
  const idx = s.t.map((_, i) => i).sort((a, b) => s.t[a] - s.t[b]);
  if (idx.every((v, i) => v === i)) return;
  s.t = idx.map((i) => s.t[i]);
  s.v = idx.map((i) => s.v[i]);
}

// ---------------------------------------------------------------- CSV / GPX files
// CSV: a time column (ISO 8601 / epoch ms / epoch s; times without a zone are read as UTC) plus one column per
// Signal K path, values in Signal K units. "path:field" picks another field, e.g. "navigation.position:lat".
// GPX: track points become navigation.position (lat / lon); speed and course over ground are computed from them.

const TIME_COL = /^(time|timestamp|datetime|date ?time|utc)$/i;

function parseTime(s) {
  const x = String(s).trim();
  if (/^\d+(\.\d+)?$/.test(x)) { const n = Number(x); return n > 1e11 ? n : n * 1000; }
  const hasZone = /(Z|[+-]\d\d:?\d\d)$/i.test(x);
  return Date.parse(hasZone ? x : x.replace(' ', 'T') + 'Z');
}

/** CSV text -> { 'path|field': { t, v } } */
function parseCsvData(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('#'));
  if (!lines.length) return {};
  const first = lines[0];
  const sep = [',', ';', '\t'].map((s) => [s, first.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
  const head = splitCsv(first, sep).map((h) => h.trim());
  const ti = head.findIndex((h) => TIME_COL.test(h));
  if (ti < 0) throw new Error('CSV file has no time column (name it "time").');
  const cols = head.map((h, i) => {
    if (i === ti || !h) return null;
    const [p, f] = h.split(':');
    return `${p.trim()}|${(f || 'value').trim()}`;
  });
  const out = {};
  for (const line of lines.slice(1)) {
    const cells = splitCsv(line, sep);
    const t = parseTime(cells[ti]);
    if (!Number.isFinite(t)) continue;
    cols.forEach((key, i) => {
      if (!key) return;
      const raw = (cells[i] ?? '').trim();
      if (raw === '') return;
      const s = (out[key] ??= { t: [], v: [] });
      s.t.push(t);
      s.v.push(asValue(raw.replace(/^(-?\d+),(\d+)$/, '$1.$2'))); // also "3,5" from European spreadsheets
    });
  }
  for (const s of Object.values(out)) sortByTime(s);
  return out;
}

const toRad = (d) => (d * Math.PI) / 180;
/** GPX text -> position, speed and course over ground. */
function parseGpxData(text) {
  const pts = [];
  const re = /<(?:trkpt|rtept)\b([^>]*)>([\s\S]*?)<\/(?:trkpt|rtept)>/g;
  for (let m; (m = re.exec(text));) {
    const lat = Number(/lat="([^"]+)"/.exec(m[1])?.[1]), lon = Number(/lon="([^"]+)"/.exec(m[1])?.[1]);
    const t = Date.parse(/<time>([^<]+)<\/time>/.exec(m[2])?.[1] ?? '');
    if (Number.isFinite(lat) && Number.isFinite(lon) && Number.isFinite(t)) pts.push({ t, lat, lon });
  }
  pts.sort((a, b) => a.t - b.t);
  const lat = { t: [], v: [] }, lon = { t: [], v: [] }, sog = { t: [], v: [] }, cog = { t: [], v: [] };
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    lat.t.push(p.t); lat.v.push(p.lat); lon.t.push(p.t); lon.v.push(p.lon);
    if (i === 0) continue;
    const q = pts[i - 1], dt = (p.t - q.t) / 1000;
    if (dt <= 0) continue;
    const φ1 = toRad(q.lat), φ2 = toRad(p.lat), dλ = toRad(p.lon - q.lon);
    const d = 2 * 6371e3 * Math.asin(Math.sqrt(Math.sin((φ2 - φ1) / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(dλ / 2) ** 2));
    const brg = Math.atan2(Math.sin(dλ) * Math.cos(φ2), Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(dλ));
    const tm = (p.t + q.t) / 2;
    sog.t.push(tm); sog.v.push(d / dt);
    if (d > 0.5) { cog.t.push(tm); cog.v.push((brg + 2 * Math.PI) % (2 * Math.PI)); }
  }
  return {
    'navigation.position|lat': lat, 'navigation.position|lon': lon,
    'navigation.speedOverGround|value': sog, 'navigation.courseOverGroundTrue|value': cog,
  };
}

function files() {
  const cache = new Map(); // file -> { mtimeMs, data }
  async function load(file) {
    const st = await fsp.stat(file);
    const hit = cache.get(file);
    if (hit && hit.mtimeMs === st.mtimeMs) return hit.data;
    const text = await fsp.readFile(file, 'utf8');
    const data = /\.gpx$/i.test(file) ? parseGpxData(text) : parseCsvData(text);
    cache.set(file, { mtimeMs: st.mtimeMs, data });
    return data;
  }
  const all = async (cfg) => {
    const list = cfg.files || [];
    if (!list.length) throw new Error('No data files chosen yet.');
    return Promise.all(list.map(async (f) => ({ name: path.basename(f), data: await load(f) })));
  };
  return {
    async info(cfg) {
      const sets = await all(cfg);
      const measurements = [...new Set(sets.flatMap((s) => Object.keys(s.data).map((k) => k.split('|')[0])))].sort();
      return { version: `${sets.length} file(s)`, databases: [], measurements, contexts: ['file'], selfContext: 'file' };
    },
    async days(cfg, measurement) {
      const count = new Map();
      for (const s of await all(cfg)) {
        for (const [k, ser] of Object.entries(s.data)) {
          if (k.split('|')[0] !== measurement) continue;
          for (const t of ser.t) { const d = iso(t).slice(0, 10); count.set(d, (count.get(d) || 0) + 1); }
        }
      }
      return [...count].sort().map(([day, c]) => ({ day, count: c }));
    },
    async series(cfg, req) {
      const bySource = {};
      for (const s of await all(cfg)) {
        const ser = s.data[`${req.path}|${req.field}`];
        if (!ser) continue;
        const t = [], v = [];
        for (let i = 0; i < ser.t.length; i++) if (ser.t[i] >= req.start && ser.t[i] <= req.end) { t.push(ser.t[i]); v.push(ser.v[i]); }
        if (t.length) bySource[s.name] = { t, v };
      }
      return { bySource };
    },
  };
}

// ---------------------------------------------------------------- demo data
// A boat upwind in a moderate breeze, tacking every 10 minutes, with wave motion: enough to try every widget.
// Deterministic: the same time always gives the same values.

const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const DEMO_START = { lat: 54.5, lon: 10.4 }; // open water; the track starts here at 00:00 UTC each day

function demoAt(tMs) {
  const t = tMs / 1000;
  const S = (p, a = 1, ph = 0) => a * Math.sin((2 * Math.PI * t) / p + ph);
  const tws = 7 + S(1800, 1.5) + S(97, 0.8) + S(13, 0.4);
  const twd = 4.0 + S(2700, 0.12) + S(141, 0.05);
  const leg = Math.floor(t / 600) % 2 ? 1 : -1; // tack every 10 min
  const sinceTack = t % 600;
  const twa = leg * 0.75 * Math.min(1, sinceTack / 20) + S(23, 0.04);
  const hdg = (twd - twa + 4 * Math.PI) % (2 * Math.PI);
  const stw = (2.4 + 0.12 * tws) * (0.5 + 0.5 * Math.min(1, sinceTack / 40)) + S(9, 0.08);
  const sog = stw + S(1300, 0.2);
  // Apparent wind from true wind and boat speed.
  const ax = tws * Math.cos(twa) + stw, ay = tws * Math.sin(twa);
  const awa = Math.atan2(ay, ax), aws = Math.hypot(ax, ay);
  const roll = -leg * (0.22 + 0.015 * tws) * Math.min(1, sinceTack / 20) + S(4.1, 0.06) + S(6.7, 0.03, 1);
  return {
    'environment.wind.speedTrue': tws, 'environment.wind.directionTrue': twd % (2 * Math.PI),
    'environment.wind.angleTrueWater': twa, 'environment.wind.angleApparent': awa, 'environment.wind.speedApparent': aws,
    'navigation.headingTrue': hdg, 'navigation.courseOverGroundTrue': (hdg + 0.05) % (2 * Math.PI),
    'navigation.speedThroughWater': stw, 'navigation.speedOverGround': sog,
    'navigation.attitude.roll': roll, 'navigation.attitude.pitch': S(3.3, 0.04) + S(5.9, 0.02, 2),
    'steering.rudderAngle': S(5, 0.05) + S(2.3, 0.02) + (sinceTack < 15 ? leg * 0.3 : 0),
    'performance.polarSpeedRatio': 0.9 + S(300, 0.05), 'performance.velocityMadeGood': stw * Math.cos(twa),
    'environment.depth.belowSurface': 14 + S(2000, 3),
    'steering.autopilot.state': sinceTack < 30 ? 'standby' : 'auto',
    'steering.autopilot.target.headingMagnetic': (hdg - 0.05 + 2 * Math.PI) % (2 * Math.PI),
    'steering.autopilot.target.windAngleApparent': awa,
  };
}

/** Position by stepping along course and speed from the day's start point (10 s steps). */
function demoPositions(start, end, stepMs) {
  const day0 = Math.floor(start / 86400e3) * 86400e3;
  let lat = DEMO_START.lat, lon = DEMO_START.lon;
  const out = { t: [], lat: [], lon: [] };
  const dt = 10e3;
  let next = Math.ceil(start / stepMs) * stepMs;
  for (let t = day0; t <= end; t += dt) {
    const d = demoAt(t);
    const dist = d['navigation.speedOverGround'] * (dt / 1000), c = d['navigation.courseOverGroundTrue'];
    while (next <= t + dt && next <= end) {
      if (next >= start) {
        const f = (next - t) / dt;
        out.t.push(next);
        out.lat.push(lat + (f * dist * Math.cos(c)) / 111320);
        out.lon.push(lon + (f * dist * Math.sin(c)) / (111320 * Math.cos(toRad(lat))));
      }
      next += stepMs;
    }
    lat += (dist * Math.cos(c)) / 111320;
    lon += (dist * Math.sin(c)) / (111320 * Math.cos(toRad(lat)));
  }
  return out;
}

function demo() {
  const paths = [...Object.keys(demoAt(0)), 'navigation.position'].sort();
  return {
    async info() {
      return { version: 'demo data', databases: [], measurements: paths, contexts: ['vessels.demo'], selfContext: 'vessels.demo' };
    },
    async days(_cfg, measurement) {
      if (!paths.includes(measurement)) return [];
      const today = Math.floor(Date.now() / 86400e3) * 86400e3;
      return Array.from({ length: 14 }, (_, i) => ({ day: iso(today - i * 86400e3).slice(0, 10), count: 172800 })).reverse();
    },
    async series(_cfg, req) {
      const step = req.path === 'navigation.attitude.roll' || req.path === 'navigation.attitude.pitch' ? 100 : 500;
      if (req.end - req.start > 3 * 86400e3) throw new Error('Demo data: ask for at most 3 days at a time.');
      const t = [], v = [];
      if (req.path === 'navigation.position') {
        const p = demoPositions(req.start, req.end, 1000);
        return { bySource: { demo: { t: p.t, v: req.field === 'lon' ? p.lon : p.lat } } };
      }
      if (req.field !== 'value' && req.field !== 'stringValue') return { bySource: {} };
      for (let x = Math.ceil(req.start / step) * step; x <= req.end; x += step) {
        const val = demoAt(x)[req.path];
        if (val === undefined) return { bySource: {} };
        t.push(x); v.push(val);
      }
      return { bySource: { demo: { t, v } } };
    },
  };
}

function makeSources(helpers) {
  return { influx2: influx2(helpers), file: files(), demo: demo() };
}

module.exports = { makeSources, parseFluxCsv, parseCsvData, parseGpxData, splitCsv, demoAt };
