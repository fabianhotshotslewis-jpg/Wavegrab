// WAVEGRAB genre filter: works out a song's genre and checks it against what the user asked for.
// Sources: the site's own details (SoundCloud genre, tags), then free music catalogues
// (Deezer, then iTunes) looked up by artist and title. Results are remembered on disk.
const fs = require('fs');

let cacheFile = null, cache = {}, dirty = false;
function initCache(file) { cacheFile = file; try { cache = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { cache = {}; } }
function saveCache() { if (!dirty || !cacheFile) return; dirty = false; try { fs.writeFileSync(cacheFile, JSON.stringify(cache)); } catch (e) {} }
setInterval(saveCache, 5000).unref();

/** "reggae, dancehall" -> ['reggae','dancehall'] */
function terms(text) { return String(text || '').toLowerCase().split(/[,;/|]+| or /).map((t) => t.trim()).filter((t) => t.length >= 2); }

// Words that belong to a genre family, so "reggae" also finds "roots reggae" or "lovers rock".
const FAMILY = {
  reggae: ['reggae', 'roots', 'lovers rock', 'rocksteady', 'ska', 'dub', 'ragga'],
  dancehall: ['dancehall', 'ragga', 'bashment'],
  soca: ['soca', 'calypso'],
  gospel: ['gospel', 'christian', 'worship', 'praise', 'religious', 'inspirational'],
  'hip hop': ['hip hop', 'hip-hop', 'rap', 'trap', 'drill'],
  'hip-hop': ['hip hop', 'hip-hop', 'rap', 'trap', 'drill'],
  rap: ['hip hop', 'hip-hop', 'rap', 'trap', 'drill'],
  'r&b': ['r&b', 'rnb', 'r & b', 'soul', 'rhythm and blues'],
  rnb: ['r&b', 'rnb', 'r & b', 'soul'],
  afrobeats: ['afrobeat', 'afro', 'amapiano', 'afropop', 'african'],
  amapiano: ['amapiano'],
  pop: ['pop'],
  jazz: ['jazz'],
  country: ['country'],
  rock: ['rock', 'metal', 'alternative', 'indie'],
  latin: ['latin', 'reggaeton', 'salsa', 'bachata', 'cumbia'],
  reggaeton: ['reggaeton', 'dembow'],
  house: ['house', 'dance', 'electronic', 'edm'],
  dance: ['dance', 'electronic', 'edm', 'house'],
};
function words(term) { return FAMILY[term] || [term]; }

/** Does this text (a genre name, or tags) fit any of the wanted terms? */
function fits(text, wanted) {
  const t = String(text || '').toLowerCase();
  if (!t) return false;
  return wanted.some((w) => words(w).some((x) => new RegExp('(^|[^a-z])' + x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^a-z]|$)').test(t)));
}

async function getJson(url, ms) {
  const c = new AbortController(); const t = setTimeout(() => c.abort(), ms || 8000);
  try { const r = await fetch(url, { signal: c.signal, headers: { 'User-Agent': 'WAVEGRAB/1.3' } }); if (!r.ok) return null; return await r.json(); }
  catch (e) { return null; } finally { clearTimeout(t); }
}

function cleanQuery(s) {
  return String(s || '').replace(/\.[a-z0-9]{2,4}$/i, '')
    .replace(/[([{][^)\]}]*(official|video|audio|lyric|visuali[sz]er|hd|hq|explicit|clean|dirty|prod|remaster|kbps|\d{4})[^)\]}]*[)\]}]/gi, ' ')
    .replace(/\b(official|music video|lyrics?|audio|hd|hq|explicit|clean|dirty)\b/gi, ' ')
    .replace(/^\d{1,3}\s*[-._)]\s*/, '').replace(/[_]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

let lastDeezer = 0;
async function deezerGenre(q) {
  const wait = 120 - (Date.now() - lastDeezer); if (wait > 0) await new Promise((r) => setTimeout(r, wait)); lastDeezer = Date.now();
  const s = await getJson('https://api.deezer.com/search?limit=3&q=' + encodeURIComponent(q));
  const hit = s && Array.isArray(s.data) && s.data[0];
  if (!hit || !hit.album || !hit.album.id) return null;
  const key = 'dzalbum:' + hit.album.id;
  if (cache[key] !== undefined) return cache[key];
  const a = await getJson('https://api.deezer.com/album/' + hit.album.id);
  const g = a && a.genres && Array.isArray(a.genres.data) ? a.genres.data.map((x) => x.name).join(', ') : '';
  cache[key] = g || null; dirty = true;
  return g || null;
}
let lastItunes = 0;
async function itunesGenre(q) {
  const wait = 3100 - (Date.now() - lastItunes); if (wait > 0) await new Promise((r) => setTimeout(r, wait)); lastItunes = Date.now();   // about 20 a minute allowed
  const s = await getJson('https://itunes.apple.com/search?entity=song&limit=3&term=' + encodeURIComponent(q));
  const hit = s && Array.isArray(s.results) && s.results[0];
  return hit && hit.primaryGenreName ? hit.primaryGenreName : null;
}

/** Genre for a song, or null if it can't be found. hint: { genre, tags, artist } from the site. */
async function lookup(title, hint) {
  hint = hint || {};
  const own = [hint.genre, (hint.genres || []).join(', '), (hint.tags || []).join(', ')].filter(Boolean).join(', ');
  if (own) return { genre: own, from: 'site' };
  let q = cleanQuery(title);
  if (hint.artist && !q.toLowerCase().includes(String(hint.artist).toLowerCase())) q = hint.artist + ' ' + q;
  if (q.length < 3) return null;
  const key = 'q:' + q.toLowerCase();
  if (cache[key] !== undefined) return cache[key] ? { genre: cache[key], from: 'catalogue' } : null;
  let g = await deezerGenre(q);
  if (!g) g = await itunesGenre(q);
  cache[key] = g || null; dirty = true;
  return g ? { genre: g, from: 'catalogue' } : null;
}

/** true = keep, false = skip. unknown: 'keep' or 'skip' when the genre can't be found. */
async function check(title, hint, wanted, unknown) {
  if (!wanted.length) return { keep: true };
  // a title or tag that names the genre counts straight away ("Reggae Mix 2024", "#dancehall")
  if (fits([title, hint && hint.title].filter(Boolean).join(' '), wanted)) return { keep: true, genre: 'named in title' };
  const g = await lookup(title, hint);
  if (!g) return { keep: unknown !== 'skip', genre: null };
  return { keep: fits(g.genre, wanted), genre: g.genre };
}

module.exports = { initCache, saveCache, terms, fits, lookup, check, cleanQuery };
