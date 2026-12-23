// Camera motion from DJI Action 2 files.
//
// The camera writes a "DJI dbgi" data stream next to the video: one protobuf message per frame. Inside it
// (field path 1.11.7.4 of each frame) is the camera's attitude as a float32 quaternion w,x,y,z, and the
// camera's frame clock in microseconds (1.1.2). Roll / pitch from that quaternion follow the boat's heel and
// pitch, which is what auto-sync matches against the logged Signal K attitude.
const { spawn, execFile } = require('node:child_process');

/** Reads a protobuf varint at i. Returns [value, next] or null when the buffer ends first. Exact up to 2^53. */
function varint(b, i) {
  let r = 0, mul = 1;
  for (;;) {
    if (i >= b.length) return null;
    const c = b[i++];
    r += (c & 0x7f) * mul;
    if (c < 0x80) return [r, i];
    mul *= 128;
  }
}

/** Value at a field path (field numbers), or undefined. Length-delimited fields give a Buffer, varints a number. */
function pbGet(b, ...path) {
  let cur = b;
  for (let depth = 0; depth < path.length; depth++) {
    const want = path[depth];
    let i = 0, found;
    while (i < cur.length) {
      const k = varint(cur, i);
      if (!k) return undefined;
      const fn = Math.floor(k[0] / 8), wt = k[0] & 7;
      i = k[1];
      let val;
      if (wt === 0) { const v = varint(cur, i); if (!v) return undefined; val = v[0]; i = v[1]; }
      else if (wt === 1) { val = cur.subarray(i, i + 8); i += 8; }
      else if (wt === 5) { val = cur.subarray(i, i + 4); i += 4; }
      else if (wt === 2) { const n = varint(cur, i); if (!n) return undefined; val = cur.subarray(n[1], n[1] + n[0]); i = n[1] + n[0]; }
      else return undefined;
      if (fn === want) { found = val; break; }
    }
    if (found === undefined) return undefined;
    if (depth < path.length - 1 && !Buffer.isBuffer(found)) return undefined;
    cur = found;
  }
  return cur;
}

/** Roll and pitch (degrees) from a unit quaternion. */
function rollPitch(w, x, y, z) {
  const roll = Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y));
  const pitch = Math.asin(Math.max(-1, Math.min(1, 2 * (w * y - z * x))));
  return [(roll * 180) / Math.PI, (pitch * 180) / Math.PI];
}

function probeStreams(ffprobe, file) {
  return new Promise((resolve, reject) => {
    execFile(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file], { maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (err, out, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve(JSON.parse(out))));
  });
}

/**
 * Camera roll / pitch at 10 Hz: { t: video seconds, roll, pitch } (degrees), or null if the file has no
 * DJI motion data. onProgress(0..1) is called while reading. Returns { cancel, promise }.
 */
function readCameraMotion(ffmpeg, ffprobe, file, onProgress = () => {}) {
  let proc = null, cancelled = false;
  const promise = (async () => {
    const info = await probeStreams(ffprobe, file);
    const streams = info.streams || [];
    const dbgi = streams.find((s) => s.codec_type === 'data' && /dbgi/i.test((s.tags && s.tags.handler_name) || ''));
    if (!dbgi || cancelled) return null;
    const duration = Number(info.format && info.format.duration) || 0;
    const video = streams.find((s) => s.codec_type === 'video');
    const [fn, fd] = String((video && video.r_frame_rate) || '30/1').split('/').map(Number);
    const fps = fn && fd ? fn / fd : 30;

    const bins = new Map(); // 0.1 s bin -> [n, sumT, sumRoll, sumPitch]
    let cam0 = null, frame = 0, bad = false, prevRoll = null;
    const handleFrame = (msg) => {
      const q = pbGet(msg, 1, 11, 7, 4);
      const cam = pbGet(msg, 1, 1, 2);
      const t = typeof cam === 'number' ? (cam0 ??= cam, (cam - cam0) / 1e6) : frame / fps;
      frame++;
      if (!Buffer.isBuffer(q) || q.length !== 16) return;
      const w = q.readFloatLE(0), x = q.readFloatLE(4), y = q.readFloatLE(8), z = q.readFloatLE(12);
      const norm = Math.hypot(w, x, y, z);
      if (!(Math.abs(norm - 1) < 0.05)) return; // not a unit quaternion -> not the field we expect
      let [roll, pitch] = rollPitch(w / norm, x / norm, y / norm, z / norm);
      // Keep roll continuous: a camera mounted upside down sits near ±180° and would jump between +179 and -179.
      if (prevRoll !== null) roll = prevRoll + ((((roll - prevRoll + 180) % 360) + 360) % 360) - 180;
      prevRoll = roll;
      const k = Math.floor(t * 10);
      const b = bins.get(k) || [0, 0, 0, 0];
      b[0]++; b[1] += t; b[2] += roll; b[3] += pitch;
      bins.set(k, b);
      if (frame % 300 === 0 && duration) onProgress(Math.min(1, t / duration));
    };

    await new Promise((resolve, reject) => {
      // Copy only the motion stream out of the file; each top-level protobuf field 2 is one frame.
      proc = spawn(ffmpeg, ['-v', 'error', '-i', file, '-map', `0:${dbgi.index}`, '-c', 'copy', '-f', 'data', '-'], { windowsHide: true });
      let buf = Buffer.alloc(0), err = '';
      proc.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
      proc.stdout.on('data', (d) => {
        buf = buf.length ? Buffer.concat([buf, d]) : d;
        let i = 0;
        while (i < buf.length) {
          const k = varint(buf, i);
          if (!k) break;
          if ((k[0] & 7) !== 2) { bad = true; proc.kill(); break; } // top level must be length-delimited
          const n = varint(buf, k[1]);
          if (!n || n[1] + n[0] > buf.length) break;
          if (k[0] >> 3 === 2) handleFrame(buf.subarray(n[1], n[1] + n[0]));
          i = n[1] + n[0];
        }
        buf = Buffer.from(buf.subarray(i)); // copy the small remainder so the big chunk can be freed
      });
      proc.on('error', reject);
      proc.on('close', (code) => {
        if (cancelled) reject(new Error('cancelled'));
        else if (code !== 0 && !bad) reject(new Error('Reading camera motion failed: ' + err));
        else resolve();
      });
    });
    if (bad || !bins.size) return null;
    const keys = [...bins.keys()].sort((a, b) => a - b);
    const out = { t: [], roll: [], pitch: [] };
    for (const k of keys) {
      const [n, st, sr, sp] = bins.get(k);
      out.t.push(+(st / n).toFixed(4));
      out.roll.push(+(sr / n).toFixed(3));
      out.pitch.push(+(sp / n).toFixed(3));
    }
    onProgress(1);
    return out;
  })();
  return { promise, cancel: () => { cancelled = true; if (proc) proc.kill(); } };
}

module.exports = { readCameraMotion, pbGet, varint, rollPitch };
