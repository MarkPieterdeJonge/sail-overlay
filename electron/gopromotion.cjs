// Camera tilt from GoPro files for auto-sync. GoPro cameras write a "GoPro MET" data track (GPMF): nested
// key-length-value records. HERO9 and later include GRAV, the gravity direction in camera axes; HERO5–8 only have
// ACCL (accelerometer), whose average over 0.1 s is mostly gravity too. Tilt = the angles of that vector around the
// axis it mostly points along, so it works whichever way the camera is mounted.
// NOT TESTED ON REAL GOPRO FILES YET: built from the GPMF specification (github.com/gopro/gpmf-parser).
const { spawn, execFile } = require('node:child_process');

/** Splits a GPMF buffer into records: { key, type, size, repeat, data } ('\0' type = nested records). */
function gpmfRecords(buf, start = 0, end = buf.length) {
  const out = [];
  let i = start;
  while (i + 8 <= end) {
    const key = buf.toString('latin1', i, i + 4);
    const type = String.fromCharCode(buf[i + 4]);
    const size = buf[i + 5], repeat = buf.readUInt16BE(i + 6);
    const len = size * repeat;
    if (i + 8 + len > end) break;
    out.push({ key, type, size, repeat, data: buf.subarray(i + 8, i + 8 + len) });
    i += 8 + Math.ceil(len / 4) * 4; // records are padded to 4 bytes
  }
  return out;
}

const READ = { s: [2, 'readInt16BE'], S: [2, 'readUInt16BE'], l: [4, 'readInt32BE'], L: [4, 'readUInt32BE'], f: [4, 'readFloatBE'], b: [1, 'readInt8'], B: [1, 'readUInt8'] };
/** Numbers in a record (flat). */
function gpmfNumbers(r) {
  const spec = READ[r.type];
  if (!spec) return [];
  const [n, fn] = spec, out = [];
  for (let o = 0; o + n <= r.data.length; o += n) out.push(r.data[fn](o));
  return out;
}

/** From one GPMF packet: 3-axis samples of GRAV (preferred) or ACCL, scaled. Returns { key, samples: [x,y,z][] } or null. */
function packetVectors(buf) {
  let found = null;
  for (const devc of gpmfRecords(buf)) {
    if (devc.key !== 'DEVC' || devc.type !== '\0') continue;
    for (const strm of gpmfRecords(devc.data)) {
      if (strm.key !== 'STRM' || strm.type !== '\0') continue;
      const recs = gpmfRecords(strm.data);
      const data = recs.find((r) => r.key === 'GRAV') ?? recs.find((r) => r.key === 'ACCL');
      if (!data || (found && found.key === 'GRAV')) continue;
      const scal = gpmfNumbers(recs.find((r) => r.key === 'SCAL') ?? { type: 'x', data: Buffer.alloc(0) });
      const nums = gpmfNumbers(data);
      const samples = [];
      for (let k = 0; k + 3 <= nums.length; k += 3) {
        const s = (j) => scal[j] ?? scal[0] ?? 1;
        samples.push([nums[k] / s(0), nums[k + 1] / s(1), nums[k + 2] / s(2)]);
      }
      if (samples.length) found = { key: data.key, samples };
    }
  }
  return found;
}

/** Tilt (degrees) of gravity vectors around their main axis: [roll, pitch][]; the main axis is found from all of them. */
function tiltAngles(vectors) {
  const mean = [0, 1, 2].map((j) => vectors.reduce((s, v) => s + v[j], 0));
  const d = [0, 1, 2].sort((a, b) => Math.abs(mean[b]) - Math.abs(mean[a]))[0];
  const [u, w] = [0, 1, 2].filter((j) => j !== d);
  const sgn = Math.sign(mean[d]) || 1;
  return vectors.map((v) => [Math.atan2(v[u], sgn * v[d]) * 180 / Math.PI, Math.atan2(v[w], sgn * v[d]) * 180 / Math.PI]);
}

function run(cmd, args) {
  return new Promise((resolve, reject) => execFile(cmd, args, { maxBuffer: 256 * 1024 * 1024, windowsHide: true }, (e, out) => (e ? reject(e) : resolve(out))));
}

/** Same contract as readCameraMotion in djimotion.cjs: { promise -> {t, roll, pitch} | null, cancel }. */
function readGoProMotion(ffmpeg, ffprobe, file, onProgress = () => {}) {
  let proc = null, cancelled = false;
  const promise = (async () => {
    const info = JSON.parse(await run(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_streams', file]));
    const met = (info.streams || []).find((s) => s.codec_type === 'data' && (s.codec_tag_string === 'gpmd' || /GoPro MET/i.test(s.tags?.handler_name || '')));
    if (!met || cancelled) return null;
    // Packet times and sizes, to cut the copied stream back into packets and spread each packet's samples over its time.
    const pk = (await run(ffprobe, ['-v', 'error', '-select_streams', String(met.index), '-show_entries', 'packet=pts_time,duration_time,size', '-of', 'csv=p=0', file]))
      .trim().split(/\r?\n/).map((l) => l.split(',').map(Number)).filter((p) => p.length >= 3 && Number.isFinite(p[0]));
    if (!pk.length || cancelled) return null;
    const raw = await new Promise((resolve, reject) => {
      proc = spawn(ffmpeg, ['-v', 'error', '-i', file, '-map', `0:${met.index}`, '-c', 'copy', '-f', 'data', '-'], { windowsHide: true });
      const parts = [];
      proc.stdout.on('data', (d) => parts.push(d));
      proc.on('error', reject);
      proc.on('close', (code) => (cancelled ? reject(new Error('cancelled')) : code === 0 ? resolve(Buffer.concat(parts)) : reject(new Error('Reading GoPro motion failed'))));
    });
    // ffprobe columns come in the order of -show_entries as ffprobe defines them: pts_time, duration_time, size.
    const times = [], vecs = [];
    let off = 0;
    pk.forEach(([pts, dur, size], n) => {
      const pkt = raw.subarray(off, off + size);
      off += size;
      const got = packetVectors(pkt);
      if (!got) return;
      const len = Number.isFinite(dur) && dur > 0 ? dur : 1;
      got.samples.forEach((v, k) => { times.push(pts + (k / got.samples.length) * len); vecs.push(v); });
      if (n % 20 === 0) onProgress(n / pk.length);
    });
    if (vecs.length < 50) return null;
    const ang = tiltAngles(vecs);
    const bins = new Map();
    times.forEach((t, i) => {
      const k = Math.floor(t * 10), b = bins.get(k) || [0, 0, 0, 0];
      b[0]++; b[1] += t; b[2] += ang[i][0]; b[3] += ang[i][1];
      bins.set(k, b);
    });
    const out = { t: [], roll: [], pitch: [] };
    for (const k of [...bins.keys()].sort((a, b) => a - b)) {
      const [n, st, sr, sp] = bins.get(k);
      out.t.push(+(st / n).toFixed(4)); out.roll.push(+(sr / n).toFixed(3)); out.pitch.push(+(sp / n).toFixed(3));
    }
    onProgress(1);
    return out;
  })();
  return { promise, cancel: () => { cancelled = true; if (proc) proc.kill(); } };
}

module.exports = { readGoProMotion, gpmfRecords, gpmfNumbers, packetVectors, tiltAngles };
