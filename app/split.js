// WAVEGRAB track splitter: finds the tracks in a long mix or album and saves each one as its own file.
// Where tracks come from, in order: chapters from the site (YouTube etc.), chapters inside the file,
// a tracklist with times in the description, and (if turned on) silent gaps between songs.
const { spawn } = require('child_process');
const fs = require('fs'), path = require('path');

function ffrun(ff, args) {
  return new Promise((resolve) => {
    const p = spawn(ff, args, { windowsHide: true });
    let err = '';
    p.stderr.on('data', (b) => { err += b.toString(); if (err.length > 4e6) err = err.slice(-2e6); });
    p.stdout.on('data', () => {});
    p.on('close', (code) => resolve({ code, err }));
    p.on('error', (e) => resolve({ code: -1, err: String(e.message || e) }));
  });
}

const toSec = (t) => t.split(':').reduce((a, x) => a * 60 + parseFloat(x), 0);

/** Read duration, chapters and description/comment tags from a media file. */
async function probe(ff, file) {
  const r = await ffrun(ff, ['-hide_banner', '-i', file]);
  const t = r.err;
  const m = t.match(/Duration: (\d+):(\d+):([\d.]+)/);
  const duration = m ? (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]) : 0;
  const chapters = [];
  const re = /Chapter #\d+[:.]\d+: start ([\d.]+), end ([\d.]+)\s*\n(?:\s*Metadata:\s*\n\s*title\s*:\s*(.*)\n)?/g;
  let c;
  while ((c = re.exec(t))) chapters.push({ start_time: +c[1], end_time: +c[2], title: (c[3] || '').trim() });
  // first metadata block (the file's own), multi-line values continue with "  : "
  const head = t.split(/\n\s*(Chapter|Stream) #/)[0];
  const desc = [];
  let key = null;
  head.split('\n').forEach((l) => {
    const kv = l.match(/^\s{4}(\w+)\s*:\s?(.*)$/);
    const cont = l.match(/^\s{4,}\s*:\s?(.*)$/);
    if (kv) { key = kv[1].toLowerCase(); if (/^(description|comment|synopsis|purl)$/.test(key)) desc.push(kv[2]); }
    else if (cont && key && /^(description|comment|synopsis)$/.test(key)) desc.push(cont[1]);
  });
  return { duration, chapters, description: desc.join('\n') };
}

/** Tracklist with times in a description, e.g. "00:00 Artist - Title", "1. [03:15] Song", "Song (1:02:10)". */
function parseTracklist(text, duration) {
  if (!text) return null;
  const T = '((?:\\d{1,2}:)?\\d{1,2}:\\d{2})';
  const front = new RegExp(`^\\s*(?:\\d{1,3}[.)]\\s*|[-•*·]\\s*)?[\\[(]?${T}[\\])]?\\s*(?:[-–—:|.)>]\\s*)?(.+?)\\s*$`);
  const back = new RegExp(`^\\s*(?:\\d{1,3}[.)]\\s*|[-•*·]\\s*)?(.+?)\\s*[-–—|@]?\\s*[\\[(]?${T}[\\])]?\\s*$`);
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/​/g, '').trim();
    if (!line || line.length > 200) continue;
    let m = line.match(front), t, title;
    if (m) { t = m[1]; title = m[2]; }
    else if ((m = line.match(back))) { t = m[2]; title = m[1]; }
    else continue;
    const s = toSec(t);
    if (!isFinite(s)) continue;
    out.push({ start: s, title: cleanTitle(title) });
  }
  // keep the longest run of times that only go forward
  if (out.length < 3) return null;
  const run = [out[0]];
  for (let i = 1; i < out.length; i++) if (out[i].start > run[run.length - 1].start) run.push(out[i]);
  if (run.length < 3) return null;
  if (duration && run[run.length - 1].start >= duration - 5) run.pop();
  if (run.length < 2) return null;
  if (duration && run[0].start > Math.max(120, duration * 0.25)) return null;   // doesn't look like this file's tracklist
  return run;
}

function cleanTitle(t) {
  return String(t || '').replace(/^[\s\-–—:|.)>]+/, '').replace(/[\s\-–—:|]+$/, '').replace(/\s{2,}/g, ' ').trim();
}

/** Split points from silent gaps (albums, live sets with pauses). Not for blended DJ mixes. */
async function silenceTracks(ff, file, duration) {
  const r = await ffrun(ff, ['-hide_banner', '-nostats', '-i', file, '-vn', '-af', 'silencedetect=noise=-40dB:d=1.2', '-f', 'null', '-']);
  const gaps = [];
  let st = null;
  r.err.split('\n').forEach((l) => {
    let m;
    if ((m = l.match(/silence_start: (-?[\d.]+)/))) st = Math.max(0, +m[1]);
    else if ((m = l.match(/silence_end: ([\d.]+)/)) && st != null) { gaps.push((st + +m[1]) / 2); st = null; }
  });
  const pts = [0];
  for (const g of gaps) if (g - pts[pts.length - 1] >= 45 && (!duration || duration - g >= 45)) pts.push(g);
  if (pts.length < 2) return null;
  return pts.map((s, i) => ({ start: s, title: 'Track ' + (i + 1) }));
}

/** Work out the tracks for a file. meta: { chapters, description, title } from the site, when known. */
async function findTracks(ff, file, meta, mode) {
  const info = await probe(ff, file);
  const dur = info.duration;
  if (dur && dur < 240) return { tracks: null, info };   // short: a single song
  const fromCh = (chs) => (chs && chs.length >= 2 ? chs.map((c) => ({ start: +c.start_time || 0, title: cleanTitle(c.title) })) : null);
  let tracks = fromCh(meta && meta.chapters) || fromCh(info.chapters)
    || parseTracklist(meta && meta.description, dur) || parseTracklist(info.description, dur);
  let how = tracks ? 'tracklist' : null;
  if (!tracks && mode === 'gaps') { tracks = await silenceTracks(ff, file, dur); how = tracks ? 'gaps' : null; }
  if (!tracks) return { tracks: null, info };
  tracks = tracks.filter((t, i, a) => i === 0 || t.start > a[i - 1].start + 1);
  if (tracks[0].start > 20) tracks.unshift({ start: 0, title: 'Intro' });
  else tracks[0].start = 0;
  tracks.forEach((t, i) => { t.end = i + 1 < tracks.length ? tracks[i + 1].start : dur || 0; if (!t.title) t.title = 'Track ' + (i + 1); });
  tracks = tracks.filter((t) => !t.end || t.end - t.start >= 3);
  return tracks.length >= 2 ? { tracks, info, how } : { tracks: null, info };
}

const safe = (s) => String(s).replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim().slice(0, 120) || 'Track';

/** Cut the file into its tracks: "<folder>/<album>/01 - Title.ext". Returns the saved paths. */
async function splitFile(ff, file, tracks, opts, onProgress) {
  const ext = path.extname(file);
  const album = safe(opts.album || path.basename(file, ext));
  let dir = path.join(path.dirname(file), album);
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) { let i = 2; while (fs.existsSync(dir + ' (' + i + ')')) i++; dir = dir + ' (' + i + ')'; }
  fs.mkdirSync(dir, { recursive: true });
  const n = tracks.length, w = String(n).length < 2 ? 2 : String(n).length;
  const saved = [];
  const art = /\.(mp3|m4a)$/i.test(ext);
  for (let i = 0; i < n; i++) {
    const t = tracks[i];
    onProgress && onProgress(i + 1, n);
    let artist = opts.artist || '', title = t.title;
    const am = title.match(/^(.+?)\s+[-–—]\s+(.+)$/);
    if (am) { artist = am[1]; title = am[2]; }
    const out = path.join(dir, `${String(i + 1).padStart(w, '0')} - ${safe(t.title)}${ext}`);
    const build = (withArt) => {
      const args = ['-y', '-hide_banner', '-loglevel', 'error', '-ss', t.start.toFixed(3), '-i', file];
      if (t.end) args.push('-t', (t.end - t.start).toFixed(3));
      args.push('-map', '0:a:0');
      if (withArt) args.push('-map', '0:v?', '-disposition:v', 'attached_pic');
      args.push('-c', 'copy', '-map_metadata', '-1', '-metadata', 'title=' + title, '-metadata', 'album=' + (opts.album || album),
        '-metadata', 'track=' + (i + 1) + '/' + n);
      if (artist) args.push('-metadata', 'artist=' + artist);
      if (opts.albumArtist) args.push('-metadata', 'album_artist=' + opts.albumArtist);
      if (/\.mp3$/i.test(ext)) args.push('-id3v2_version', '3');
      args.push(out);
      return args;
    };
    let r = await ffrun(ff, build(art));
    if (r.code !== 0 && art) r = await ffrun(ff, build(false));   // cover art trouble: save the sound alone
    if (r.code === 0 && fs.existsSync(out)) saved.push(out);
  }
  return { dir, saved };
}

module.exports = { findTracks, splitFile, parseTracklist, probe };
