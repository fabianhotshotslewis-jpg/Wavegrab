// WAVEGRAB song sorter: scan songs, find duplicates, pick the best copy of each.
// Duplicates are found three ways: identical files, the same recording in a different file
// (a sound fingerprint of each song is compared), and the same artist + title with the same length.
const { spawn } = require('child_process');
const fs = require('fs'), path = require('path'), crypto = require('crypto');

const AUDIO = /\.(mp3|m4a|aac|wav|flac|ogg|oga|opus|wma|aif|aiff|alac|mp2|ac3|amr|webm|mka)$/i;

function ffrun(ff, args, wantOut) {
  return new Promise((resolve) => {
    const p = spawn(ff, args, { windowsHide: true });
    let err = ''; const out = [];
    p.stderr.on('data', (b) => { if (err.length < 200000) err += b.toString(); });
    p.stdout.on('data', (b) => { if (wantOut) out.push(b); });
    p.on('close', (code) => resolve({ code, err, out: wantOut ? Buffer.concat(out) : null }));
    p.on('error', (e) => resolve({ code: -1, err: String(e.message || e), out: null }));
  });
}

/** All audio files in the given files/folders (folders searched inside too). */
function collect(paths) {
  const found = new Set();
  const walk = (p, depth) => {
    let st; try { st = fs.statSync(p); } catch (e) { return; }
    if (st.isDirectory()) {
      if (depth > 12) return;
      let list = []; try { list = fs.readdirSync(p); } catch (e) { return; }
      for (const n of list) if (!n.startsWith('.') && n !== '$RECYCLE.BIN') walk(path.join(p, n), depth + 1);
    } else if (AUDIO.test(p) && st.size > 50000) found.add(path.resolve(p));
  };
  paths.forEach((p) => walk(p, 0));
  return [...found];
}

/** Duration, bitrate, tags and cover art from ffmpeg's report. */
async function readInfo(ff, file) {
  const r = await ffrun(ff, ['-hide_banner', '-i', file]);
  const t = r.err;
  const m = t.match(/Duration: (\d+):(\d+):([\d.]+)/);
  const dur = m ? (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]) : 0;
  const br = t.match(/bitrate: (\d+) kb\/s/);
  const audio = t.match(/Stream #\d+:\d+[^:]*: Audio: (\w+)[^\n]*/);
  const abr = audio && audio[0].match(/(\d+) kb\/s/);
  const tag = (k) => { const x = t.split(/\n\s*Stream #/)[0].match(new RegExp('^\\s{4}' + k + '\\s*:\\s?(.*)$', 'mi')); return x ? x[1].trim() : ''; };
  return {
    dur, codec: audio ? audio[1] : '', kbps: abr ? +abr[1] : br ? +br[1] : 0,
    title: tag('title'), artist: tag('artist') || tag('album_artist'), album: tag('album'),
    cover: /Video: (mjpeg|png|bmp)/i.test(t), ok: !!dur,
  };
}

// ---------- sound fingerprint ----------
const SR = 5512, N = 1024, HOP = 512, BANDS = 17;
const edges = (() => { const e = []; for (let i = 0; i <= BANDS; i++) e.push(Math.round(300 * Math.pow(2000 / 300, i / BANDS) / (SR / N))); return e; })();
const win = (() => { const w = new Float64Array(N); for (let i = 0; i < N; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N); return w; })();
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) {
    const a = -2 * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k], vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci, vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}
/** 16-bit codes, one per ~93 ms, from how loudness moves between pitch bands over time. */
async function fingerprint(ff, file, dur) {
  const from = dur > 90 ? Math.min(30, dur * 0.15) : 0;
  const r = await ffrun(ff, ['-hide_banner', '-loglevel', 'error', '-ss', String(from), '-t', '45', '-i', file, '-vn', '-ac', '1', '-ar', String(SR), '-f', 's16le', '-'], true);
  if (!r.out || r.out.length < N * 4) return null;
  const s = new Int16Array(r.out.buffer, r.out.byteOffset, Math.floor(r.out.length / 2));
  const frames = Math.floor((s.length - N) / HOP);
  const E = [];
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < N; i++) { re[i] = s[f * HOP + i] * win[i]; im[i] = 0; }
    fft(re, im);
    const e = new Float64Array(BANDS);
    for (let b = 0; b < BANDS; b++) { let sum = 1e-9; for (let k = edges[b]; k < Math.max(edges[b] + 1, edges[b + 1]); k++) sum += re[k] * re[k] + im[k] * im[k]; e[b] = Math.log(sum); }
    E.push(e);
  }
  if (E.length < 120) return null;
  let loud = 0; for (const e of E) { let m = 0; for (const v of e) m += v; loud += m / BANDS; }
  if (loud / E.length < 0) return null;   // all but silent: no use for matching
  // shape of the sound only: remove overall volume per moment, then even out each band
  const F = new Float32Array(E.length * BANDS);
  for (let f = 0; f < E.length; f++) { let m = 0; for (let b = 0; b < BANDS; b++) m += E[f][b]; m /= BANDS; for (let b = 0; b < BANDS; b++) F[f * BANDS + b] = E[f][b] - m; }
  for (let b = 0; b < BANDS; b++) {
    let m = 0, v = 0; for (let f = 0; f < E.length; f++) m += F[f * BANDS + b]; m /= E.length;
    for (let f = 0; f < E.length; f++) { const x = F[f * BANDS + b] - m; F[f * BANDS + b] = x; v += x * x; }
    const sd = Math.sqrt(v / E.length) || 1; for (let f = 0; f < E.length; f++) F[f * BANDS + b] /= sd;
  }
  return F;
}
/** 0 = the same sound, around 1 = unrelated (1 minus correlation at the best alignment). */
function corrAt(a, b, off) {
  const na = a.length / BANDS, nb = b.length / BANDS;
  const s0 = Math.max(0, -off), s1 = Math.min(na, nb - off);
  if (s1 - s0 < 150) return -1;
  let sum = 0;
  for (let i = s0 * BANDS, j = (s0 + off) * BANDS, e = s1 * BANDS; i < e; i++, j++) sum += a[i] * b[j];
  return sum / ((s1 - s0) * BANDS);
}
function fpDistance(a, b) {
  if (!a || !b) return 1;
  let best = -1, at = 0;
  for (let off = -40; off <= 40; off += 4) { const c = corrAt(a, b, off); if (c > best) { best = c; at = off; } }
  if (best < 0.15) return 1 - best;   // clearly different songs: no need to look closer
  for (let off = at - 3; off <= at + 3; off++) { const c = corrAt(a, b, off); if (c > best) best = c; }
  return 1 - best;
}

// ---------- names ----------
const JUNK = /\b(official|music|video|audio|lyrics?|lyric video|visuali[sz]er|hd|hq|4k|explicit|clean|dirty|radio edit|full song|prod\.?.*|\d{3}\s?kbps|mp3|m4a|wav)\b/gi;
function normName(s) {
  return String(s || '').toLowerCase()
    .replace(/\.[a-z0-9]{2,4}$/, '')
    .replace(/[([{](?:[^)\]}]*?)(official|video|audio|lyrics?|visuali[sz]er|hd|hq|kbps|copy|\d+)[^)\]}]*[)\]}]/g, ' ')
    .replace(/\s*-\s*copy(\s*\(\d+\))?$/, ' ').replace(/\(\d+\)\s*$/, ' ')
    .replace(/^\d{1,3}\s*[-._)]\s*/, '')
    .replace(JUNK, ' ').replace(/\b(feat|ft)\.?\b.*$/, ' ')
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}
function songKey(f, info) {
  const t = info.title && info.artist ? info.artist + ' - ' + info.title : path.basename(f);
  return normName(t);
}

function quality(s) {
  const lossless = /flac|pcm|alac|wav/i.test(s.codec) ? 2000 : 0;
  const copyName = /(\(\d+\)|copy|- copy)\.[^.]+$/i.test(s.name) ? -30 : 0;
  return lossless + Math.min(s.kbps, 400) + (s.cover ? 8 : 0) + (s.title ? 5 : 0) + copyName + Math.min(s.dur, 900) / 100;
}

async function md5(file) {
  return new Promise((resolve) => {
    const h = crypto.createHash('md5'); const r = fs.createReadStream(file);
    r.on('data', (d) => h.update(d)); r.on('end', () => resolve(h.digest('hex'))); r.on('error', () => resolve(null));
  });
}

/** Scan songs and return groups of duplicates. onProgress(done, total, stage). */
async function scan(ff, paths, onProgress, isCancelled) {
  const files = collect(paths);
  const songs = [];
  let done = 0;
  const work = files.slice();
  const worker = async () => {
    while (work.length && !(isCancelled && isCancelled())) {
      const f = work.shift();
      const info = await readInfo(ff, f);
      let size = 0; try { size = fs.statSync(f).size; } catch (e) {}
      if (info.ok) {
        const fp = await fingerprint(ff, f, info.dur);
        songs.push({ file: f, name: path.basename(f), folder: path.dirname(f), size, ...info, key: songKey(f, info), fp });
      }
      onProgress && onProgress(++done, files.length, 'Listening');
      if (done % 20 === 0) await new Promise((r) => setImmediate(r));
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  if (isCancelled && isCancelled()) return { cancelled: true };

  // identical files: same size, then same contents
  const bySize = new Map();
  songs.forEach((s, i) => { const l = bySize.get(s.size) || []; l.push(i); bySize.set(s.size, l); });
  for (const l of bySize.values()) if (l.length > 1) for (const i of l) songs[i].hash = await md5(songs[i].file);

  // group with union-find
  const parent = songs.map((_, i) => i), why = songs.map(() => '');
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const join = (a, b, w) => { const ra = find(a), rb = find(b); if (ra !== rb) { parent[rb] = ra; why[ra] = why[ra] || w; } };
  const order = songs.map((_, i) => i).sort((a, b) => songs[a].dur - songs[b].dur);
  for (let x = 0; x < order.length; x++) {
    if (isCancelled && isCancelled()) return { cancelled: true };
    if (onProgress && x % 25 === 0) onProgress(x, order.length, 'Comparing');
    const a = songs[order[x]];
    for (let y = x + 1; y < order.length; y++) {
      const b = songs[order[y]];
      const dd = b.dur - a.dur;
      if (dd > 6) break;
      if (a.hash && a.hash === b.hash) { join(order[x], order[y], 'Identical files'); continue; }
      const d = fpDistance(a.fp, b.fp);
      if (d < 0.55 && dd <= 5) { join(order[x], order[y], 'Same recording'); continue; }
      if (a.key && a.key.length >= 4 && a.key === b.key && dd <= 3 && (d < 0.68 || !a.fp || !b.fp)) join(order[x], order[y], 'Same song name and length');
    }
  }
  const groups = new Map();
  songs.forEach((s, i) => { const r = find(i); const g = groups.get(r) || { why: why[r], items: [] }; g.items.push(s); groups.set(r, g); });
  const dups = [...groups.values()].filter((g) => g.items.length > 1).map((g) => {
    g.items.forEach((s) => { s.score = quality(s); delete s.fp; });
    g.items.sort((a, b) => b.score - a.score);
    g.keep = g.items[0].file;
    g.items.forEach((s) => { delete s.score; delete s.hash; delete s.key; });
    return g;
  });
  const all = songs.map((x) => ({ file: x.file, artist: x.artist }));
  return { scanned: songs.length, found: files.length, groups: dups, all };
}

/** Put songs into Artist folders under base (moves them). */
function arrange(songs, base) {
  const safe = (s) => String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim().slice(0, 80);
  let moved = 0;
  for (const s of songs) {
    let artist = s.artist;
    if (!artist) { const m = path.basename(s.file).replace(/^\d{1,3}\s*[-._)]\s*/, '').match(/^(.+?)\s+[-–—]\s+.+\.[^.]+$/); artist = m ? m[1] : 'Unknown Artist'; }
    const dir = path.join(base, safe(artist.split(/\s*(?:,|&| x | feat\.? | ft\.? )\s*/i)[0]) || 'Unknown Artist');
    try {
      fs.mkdirSync(dir, { recursive: true });
      let to = path.join(dir, path.basename(s.file));
      if (path.resolve(to) === path.resolve(s.file)) continue;
      if (fs.existsSync(to)) { const e = path.extname(to), b = to.slice(0, -e.length); let i = 2; while (fs.existsSync(`${b} (${i})${e}`)) i++; to = `${b} (${i})${e}`; }
      try { fs.renameSync(s.file, to); } catch (e) { fs.copyFileSync(s.file, to); fs.unlinkSync(s.file); }
      moved++;
    } catch (e) {}
  }
  return moved;
}

module.exports = { scan, collect, arrange, readInfo, fingerprint, fpDistance, normName };
