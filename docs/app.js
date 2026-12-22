'use strict';

// London-Busguide: two bus tours with one audio clip per place. No framework, no network at runtime
// beyond this folder. Views are rendered from data/places.json and data/tours.json by hash route.

const SIDE_LABELS = { links: 'links schauen', rechts: 'rechts schauen', voraus: 'voraus', zufuss: 'zu Fuß' };
const FLIP = { links: 'rechts', rechts: 'links' };

const state = {
  places: [],
  byId: {},
  tours: [],
  meta: { version: '', mediaBytes: 0 },
  map: { water: [], parks: [], labels: [], tours: {} }, // data/map.json, drawn by the Karte tab
  list: [],      // place ids of the list on screen, in order
  open: null,    // place id whose text is unfolded
  current: null, // place id loaded in the player
  heard: new Set(),
};

const MEDIA_CACHE = 'busguide-media-v1'; // the same name as in sw.js
// The offline box on the start page: leer, teilweise, fertig, fehler, voll or ohne; null until checked.
const offline = { state: null, saved: 0, total: 0, busy: false, full: false };
let worker = null; // promise of the active service worker; stays null where the browser has none

const HEARD_SHARE = 0.8; // a place counts as heard once this share of its clip has played
const SEEK_STEPS = 1000;

const view = document.getElementById('view');
const audio = document.getElementById('audio');
const player = document.getElementById('player');
const nowLabel = document.getElementById('now');
const seek = document.getElementById('seek');
const timeLabel = document.getElementById('time');
const playButton = document.getElementById('play');
const trouble = document.getElementById('trouble');
let scrubbing = false;

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child);
  }
  return node;
}

function clock(seconds) {
  if (!isFinite(seconds)) return '0:00';
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}

// All apps of this GitHub Pages account share one origin and with it one localStorage,
// so every key of this app carries its prefix.
const KEY = 'busguide:';

function store(key, fallback) {
  try {
    const raw = localStorage.getItem(KEY + key);
    return raw === null ? fallback : raw;
  } catch (e) {
    return fallback; // storage can be blocked in private mode
  }
}

function keep(key, value) {
  try { localStorage.setItem(KEY + key, value); } catch (e) { /* not fatal */ }
}

function direction(tourId) {
  return store('dir:' + tourId, 'hin') === 'rueck' ? 'rueck' : 'hin';
}

// The items of a tour in travel order. On the way back the list is reversed, left and right swap,
// and notes use their return wording. The welcome clip at the top stays where it is.
function orderedItems(tour, dir) {
  if (dir !== 'rueck') return tour.items.map(item => ({ ...item }));
  const isIntro = item => 'place' in item && state.byId[item.place].intro;
  const firstStop = tour.items.findIndex(item => !isIntro(item));
  const welcome = tour.items.slice(0, firstStop < 0 ? tour.items.length : firstStop);
  const stops = tour.items.slice(welcome.length).reverse();
  return [...welcome, ...stops].map(item => ('place' in item
    ? { place: item.place, side: FLIP[item.side] || item.side }
    : { note: item.noteBack || item.note }));
}

function wayText(tour, dir) {
  const [from, to] = dir === 'rueck' ? [tour.to, tour.from] : [tour.from, tour.to];
  return `${from} bis ${to}, etwa ${tour.minutes} Minuten`;
}

function paragraphs(place) {
  const blocks = place.text.split(/\n\s*\n/).map(block => block.trim()).filter(Boolean);
  // The first line is the spoken title; the row already shows it.
  if (blocks.length && blocks[0].replace(/[.!]$/, '') === place.title) blocks.shift();
  return blocks;
}

function placeRow(place, side) {
  const open = state.open === place.id;
  const detail = el('div', { class: 'detail', hidden: !open },
    place.image && el('img', { class: 'photo', src: place.image, alt: '', loading: 'lazy' }),
    paragraphs(place).map(block => el('p', { text: block })),
    place.credit && el('p', { class: 'credit', text: `Foto: ${place.credit.author}, ${place.credit.license}` }));
  const head = el('button', { class: 'rowhead', type: 'button', 'aria-expanded': String(open), onclick: () => tapPlace(place.id) },
    place.thumb ? el('img', { class: 'thumb', src: place.thumb, alt: '' }) : el('span', { class: 'thumb' }),
    el('span', { class: 'what' },
      el('span', { class: 'title', text: place.title }),
      side && el('span', { class: 'side', text: SIDE_LABELS[side] })),
    el('span', { class: 'info' },
      el('span', { class: 'state', text: state.heard.has(place.id) ? 'gehört' : '' }),
      el('span', { class: 'dur', text: place.audio ? clock(place.seconds) : 'Aufnahme folgt' })));
  const classes = [!place.audio && 'pending', state.current === place.id && 'current', state.heard.has(place.id) && 'heard'];
  return el('li', { 'data-place': place.id, class: classes.filter(Boolean).join(' ') }, head, detail);
}

// Unfolds the text of a place and, if it has a recording, plays it.
function tapPlace(id) {
  state.open = id;
  for (const row of view.querySelectorAll('#stops > li[data-place]')) {
    const isOpen = row.dataset.place === id;
    row.querySelector('.detail').hidden = !isOpen;
    row.querySelector('.rowhead').setAttribute('aria-expanded', String(isOpen));
  }
  select(id, true);
}

// Syncs the "current" and "heard" marks of the rows on screen with the state.
function markRows() {
  for (const row of view.querySelectorAll('#stops > li[data-place]')) {
    const id = row.dataset.place;
    row.classList.toggle('current', id === state.current);
    row.classList.toggle('heard', state.heard.has(id));
    row.querySelector('.state').textContent = state.heard.has(id) ? 'gehört' : '';
  }
  for (const spot of view.querySelectorAll('g.spot[data-place]')) {
    spot.classList.toggle('current', spot.dataset.place === state.current);
    spot.classList.toggle('heard', state.heard.has(spot.dataset.place));
  }
}

function clipLength() {
  if (isFinite(audio.duration) && audio.duration > 0) return audio.duration;
  const place = state.byId[state.current];
  return place && place.seconds ? place.seconds : 0;
}

function showTime() {
  const length = clipLength();
  timeLabel.textContent = clock(audio.currentTime) + ' / ' + clock(length);
  if (!scrubbing) seek.value = length ? Math.round(audio.currentTime / length * SEEK_STEPS) : 0;
}

function announce(place) {
  if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
  const artwork = [];
  if (place.image) artwork.push({ src: new URL(place.image, location.href).href, type: 'image/jpeg' });
  if (place.thumb) artwork.push({ src: new URL(place.thumb, location.href).href, sizes: '192x192', type: 'image/jpeg' });
  navigator.mediaSession.metadata = new MediaMetadata({ title: place.title, artist: 'London-Busguide', artwork });
}

// Loads a place into the player. Places without a recording are ignored.
function select(placeId, autoplay) {
  const place = state.byId[placeId];
  if (!place || !place.audio) return;
  if (state.current !== placeId) {
    state.current = placeId;
    trouble.hidden = true;
    audio.src = place.audio;
    nowLabel.textContent = place.title;
    player.hidden = false;
    document.body.classList.add('has-player');
    showTime();
    markRows();
    announce(place);
  }
  if (autoplay) audio.play().catch(() => { /* interrupted by the next tap or blocked: the button shows it */ });
}

// The next place with a recording in the list on screen. At the end of the list nothing happens.
function nextPlace() {
  const next = state.list.slice(state.list.indexOf(state.current) + 1).find(id => state.byId[id].audio);
  if (!next) return;
  tapPlace(next);
  const row = view.querySelector(`#stops > li[data-place="${next}"]`);
  if (row) row.scrollIntoView({ block: 'nearest' });
}

function markHeard(placeId) {
  if (!placeId || state.heard.has(placeId)) return;
  state.heard.add(placeId);
  keep('heard', JSON.stringify([...state.heard]));
  markRows();
}

function back10() {
  audio.currentTime = Math.max(0, audio.currentTime - 10);
}

function setupPlayer() {
  try {
    const saved = JSON.parse(store('heard', '[]'));
    if (Array.isArray(saved)) state.heard = new Set(saved);
  } catch (e) { /* unreadable list: start empty */ }

  // The button only ever mirrors what the audio element reports, so a pause from outside
  // (phone call, headphones pulled, lock screen) shows up as well.
  audio.addEventListener('play', () => { playButton.textContent = 'Pause'; });
  audio.addEventListener('pause', () => { playButton.textContent = 'Abspielen'; });
  audio.addEventListener('ended', () => { playButton.textContent = 'Abspielen'; });
  audio.addEventListener('playing', () => { trouble.hidden = true; });
  // A clip that was never saved cannot load without a network: say so instead of staying silent.
  audio.addEventListener('error', () => {
    playButton.textContent = 'Abspielen';
    trouble.textContent = 'Diese Aufnahme ist nicht gespeichert. Ohne Internet lässt sie sich nicht abspielen.';
    trouble.hidden = false;
  });
  for (const type of ['timeupdate', 'seeked', 'loadedmetadata', 'durationchange']) audio.addEventListener(type, showTime);
  audio.addEventListener('timeupdate', () => {
    const length = clipLength();
    if (length && audio.currentTime / length >= HEARD_SHARE) markHeard(state.current);
  });

  playButton.addEventListener('click', () => {
    if (audio.paused) audio.play().catch(() => {});
    else audio.pause();
  });
  document.getElementById('back10').addEventListener('click', back10);
  document.getElementById('next').addEventListener('click', nextPlace);
  seek.addEventListener('pointerdown', () => { scrubbing = true; });
  for (const type of ['pointerup', 'pointercancel', 'change']) seek.addEventListener(type, () => { scrubbing = false; });
  seek.addEventListener('input', () => {
    const length = clipLength();
    if (length) audio.currentTime = Number(seek.value) / SEEK_STEPS * length;
  });

  if ('mediaSession' in navigator) {
    const actions = { play: () => audio.play().catch(() => {}), pause: () => audio.pause(), seekbackward: back10, nexttrack: nextPlace };
    for (const [action, handler] of Object.entries(actions)) {
      try { navigator.mediaSession.setActionHandler(action, handler); } catch (e) { /* action unknown to this browser */ }
    }
  }
}

// Every clip, photo and thumbnail the app can show, as full addresses. Places without a recording add nothing.
function mediaUrls() {
  return state.places.flatMap(place => [place.audio, place.image, place.thumb])
    .filter(Boolean).map(ref => new URL(ref, document.baseURI).href);
}

async function savedUrls() {
  const cache = await caches.open(MEDIA_CACHE);
  return new Set((await cache.keys()).map(request => request.url));
}

async function savedCount() {
  const saved = await savedUrls();
  return mediaUrls().filter(url => saved.has(url)).length;
}

// Loads what is missing and drops what no place refers to any more (a re-recorded clip has a new address).
// One failed file does not stop the others. Resolves to true when everything is saved.
async function saveAll() {
  await worker; // the app shell must be in place before "works without internet" is true
  const cache = await caches.open(MEDIA_CACHE);
  const wanted = mediaUrls();
  const saved = await savedUrls();
  await Promise.all([...saved].filter(url => !wanted.includes(url)).map(url => cache.delete(url)));
  let failed = 0;
  for (const url of wanted.filter(url => !saved.has(url))) {
    try {
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      await cache.put(url, response);
      offline.saved += 1;
      renderOffline();
    } catch (e) {
      failed += 1;
      if (e && e.name === 'QuotaExceededError') { // the device is full: more attempts cannot help
        offline.full = true;
        break;
      }
    }
  }
  return failed === 0;
}

async function startSaving() {
  if (offline.busy) return;
  offline.busy = true;
  offline.state = 'teilweise';
  offline.full = false;
  renderOffline();
  let complete = false;
  try {
    complete = await saveAll();
  } catch (e) {
    complete = false;
  }
  offline.busy = false;
  if (!complete) {
    offline.state = offline.full ? 'voll' : 'fehler';
    renderOffline();
    return;
  }
  await refreshOffline();
  // Ask the browser not to clear the saved files when storage runs short.
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}

// Looks into the cache and shows the result in the offline box.
async function refreshOffline() {
  if (offline.busy) return renderOffline();
  if (!window.caches || !worker) {
    offline.state = 'ohne';
    return renderOffline();
  }
  try {
    offline.total = mediaUrls().length;
    offline.saved = await savedCount();
    offline.state = offline.saved >= offline.total ? 'fertig' : offline.saved ? 'teilweise' : 'leer';
  } catch (e) {
    offline.state = 'ohne'; // private mode: the cache exists but may not be opened
  }
  renderOffline();
}

function renderOffline() {
  const section = document.getElementById('offline');
  if (!section || !offline.state) return;
  const megabytes = Math.max(1, Math.round(state.meta.mediaBytes / 1e6));
  const texts = {
    leer: `Noch nicht auf diesem Handy gespeichert. Bitte einmal im WLAN speichern (etwa ${megabytes} MB).`,
    teilweise: `${offline.saved} von ${offline.total} gespeichert.`,
    fertig: 'Alles gespeichert. Die App läuft jetzt ohne Internet.',
    fehler: 'Das Speichern ist abgebrochen. Ist das WLAN weg?',
    voll: 'Das Speichern ist abgebrochen. Der Speicher des Handys ist voll.',
    ohne: 'Dieser Browser kann nicht offline speichern.',
  };
  const labels = { leer: 'Jetzt speichern', teilweise: 'Weiter speichern', fehler: 'Nochmal versuchen', voll: 'Nochmal versuchen' };
  section.dataset.state = offline.state;
  section.hidden = false;
  const parts = [el('p', { text: texts[offline.state] })];
  if (offline.busy) {
    parts.push(el('progress', { max: offline.total, value: offline.saved }));
  } else if (labels[offline.state]) {
    parts.push(el('button', { id: 'save', class: 'act', type: 'button', text: labels[offline.state], onclick: startSaving }));
  }
  section.replaceChildren(...parts);
}

function setupWorker() {
  if (!navigator.serviceWorker) return;
  const updating = Boolean(navigator.serviceWorker.controller);
  worker = navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready);
  worker.catch(() => {}); // saveAll reports the failure when it matters
  // A newly published version has taken over. Show it at once, but never cut off a clip or a download.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (updating && audio.paused && !offline.busy) location.reload();
  });
}

// ---------- Map and position ----------

const METRES_PER_DEGREE = 111320;
const SVG_NS = 'http://www.w3.org/2000/svg';
const FAR_AWAY = 3000;      // metres to the nearest place beyond which the position is not drawn
const SCALE_BARS = [10, 20, 50, 100, 200, 500, 1000, 2000];
// The position watch of the map on screen. paint redraws that map after every change;
// follow is on until the user moves the map by hand.
const geo = { watch: null, fix: null, note: '', follow: true, paint: null };

function svg(tag, attrs, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter(Boolean));
  return node;
}

// East and north of origin in metres. Flat, which is exact enough over a few kilometres.
function offset(point, origin) {
  return [(point[1] - origin[1]) * Math.cos(origin[0] * Math.PI / 180) * METRES_PER_DEGREE,
    (point[0] - origin[0]) * METRES_PER_DEGREE];
}

function metresBetween(a, b) {
  return Math.hypot(...offset(b, a));
}

function niceDistance(metres) {
  if (metres < 1000) return Math.round(metres / 5) * 5 + ' m';
  if (metres < 20000) return (metres / 1000).toFixed(1).replace('.', ',') + ' km';
  return Math.round(metres / 1000) + ' km';
}

// Decides where each place name goes: right, left, above or below its dot, wherever it covers the least
// of the other dots and of the names placed before it. dots are positions in map units, unit is one pixel.
function placeNames(dots, names, unit, minX, maxX) {
  const size = 14 * unit;
  const gap = 15 * unit;
  const taken = dots.map(([x, y]) => ({ x0: x - 11 * unit, x1: x + 11 * unit, y0: y - 11 * unit, y1: y + 11 * unit }));
  const shared = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0))
    * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  const middle = (minX + maxX) / 2;
  return dots.map(([x, y], i) => {
    const wide = names[i].length * size * 0.58;
    const beside = [
      { anchor: 'start', dx: gap, dy: size * 0.36, box: { x0: x + gap, x1: x + gap + wide, y0: y - size * 0.6, y1: y + size * 0.6 } },
      { anchor: 'end', dx: -gap, dy: size * 0.36, box: { x0: x - gap - wide, x1: x - gap, y0: y - size * 0.6, y1: y + size * 0.6 } },
    ];
    const over = { dy: -gap, y0: y - gap - size, y1: y - gap + size * 0.25 };
    const under = { dy: gap + size * 0.8, y0: y + gap - size * 0.1, y1: y + gap + size };
    const rows = [over, under].flatMap(row => [
      { anchor: 'middle', dx: 0, x0: x - wide / 2, x1: x + wide / 2 },
      { anchor: 'start', dx: -gap / 2, x0: x - gap / 2, x1: x - gap / 2 + wide },
      { anchor: 'end', dx: gap / 2, x0: x + gap / 2 - wide, x1: x + gap / 2 },
    ].map(col => ({ anchor: col.anchor, dx: col.dx, dy: row.dy, box: { x0: col.x0, x1: col.x1, y0: row.y0, y1: row.y1 } })));
    const options = [...(x < middle ? beside : beside.reverse()), ...rows]; // first choice: the roomier side
    let best = null;
    for (const option of options) {
      // Worst is a name cut off at the edge, then a covered dot, then a covered name.
      const outside = Math.max(0, minX - option.box.x0) + Math.max(0, option.box.x1 - maxX);
      option.cost = outside * size * 6 + taken.reduce((sum, box, n) =>
        sum + (n === i ? 0 : shared(option.box, box) * (n < dots.length ? 3 : 1)), 0);
      if (!best || option.cost < best.cost) best = option;
    }
    taken.push(best.box);
    return best;
  });
}

// Draws a map to scale. Inside the SVG one unit is one metre on the ground, in every direction.
// heading is the compass bearing that points up; frame lists the points that must be in the picture.
function drawMap({ heading, frame, margin, minSpan, lines, spots, fix, onTap }) {
  const origin = frame[0];
  const turn = heading * Math.PI / 180;
  const project = point => {
    const [east, north] = offset(point, origin);
    return [east * Math.cos(turn) - north * Math.sin(turn), -(east * Math.sin(turn) + north * Math.cos(turn))];
  };
  const corners = frame.map(project);
  let [minX, maxX] = [Math.min(...corners.map(c => c[0])) - margin, Math.max(...corners.map(c => c[0])) + margin];
  let [minY, maxY] = [Math.min(...corners.map(c => c[1])) - margin, Math.max(...corners.map(c => c[1])) + margin];
  const grow = Math.max(0, minSpan - (maxX - minX)) / 2;
  const growY = Math.max(0, minSpan - (maxY - minY)) / 2;
  [minX, maxX, minY, maxY] = [minX - grow, maxX + grow, minY - growY, maxY + growY];
  const width = view.clientWidth;
  const unit = (maxX - minX) / width;           // metres per CSS pixel
  const px = n => (n * unit).toFixed(2);
  const path = line => line.map(point => project(point).map(v => v.toFixed(1)).join(',')).join(' ');
  const at = point => { const [x, y] = project(point); return `translate(${x.toFixed(1)} ${y.toFixed(1)})`; };
  const names = placeNames(spots.map(spot => project(spot.at)), spots.map(spot => spot.label), unit, minX, maxX);

  const picture = svg('svg', { viewBox: `${minX} ${minY} ${maxX - minX} ${maxY - minY}`, width,
    height: Math.round((maxY - minY) / unit), role: 'img', 'aria-label': 'Karte der Strecke' },
  state.map.parks.map(ring => svg('polygon', { class: 'park', points: path(ring) })),
  state.map.water.map(ring => svg('polygon', { class: 'water', points: path(ring) })),
  // A park that is a place of this tour already carries its name at the dot.
  state.map.labels.filter(label => !spots.some(spot => spot.label === label.text)).map(label => svg('text', { class: 'label', transform: at(label.at), 'font-size': px(13), text: label.text })),
  lines.walk.map(line => svg('polyline', { class: 'walk', points: path(line), 'stroke-width': px(3), 'stroke-dasharray': `${px(5)} ${px(6)}` })),
  lines.bus.map(line => svg('polyline', { class: 'bus', points: path(line), 'stroke-width': px(5) })),
  spots.map((spot, i) => {
    return svg('g', { class: 'spot ' + (spot.cls || ''), 'data-place': spot.id, transform: at(spot.at),
      tabindex: onTap ? 0 : null, role: onTap ? 'button' : null, 'aria-label': spot.title,
      onclick: onTap && (() => onTap(spot.id)),
      onkeydown: onTap && (event => { if (event.key === 'Enter') onTap(spot.id); }) },
    svg('rect', { class: 'hit', x: px(-22), y: px(-22), width: px(44), height: px(44) }),
    svg('circle', { r: px(8), 'stroke-width': px(3) }),
    svg('text', { x: names[i].dx.toFixed(2), y: names[i].dy.toFixed(2), 'text-anchor': names[i].anchor,
      'font-size': px(14), 'stroke-width': px(4), text: spot.label }));
  }),
  fix && svg('g', { id: 'me', transform: at(fix.at) },
    svg('circle', { class: 'ring', r: fix.accuracy.toFixed(1), 'stroke-width': px(1) }),
    svg('circle', { class: 'dot', r: px(7), 'stroke-width': px(2.5) })));
  return { picture, unit, widthMetres: maxX - minX };
}

function startLocating() {
  Object.assign(geo, { fix: null, follow: true, note: 'Standort wird gesucht …' });
  if (!navigator.geolocation) {
    geo.note = 'Dieses Gerät gibt keinen Standort her.';
    return;
  }
  geo.watch = navigator.geolocation.watchPosition(position => {
    geo.fix = { at: [position.coords.latitude, position.coords.longitude], accuracy: position.coords.accuracy };
    geo.note = '';
    if (geo.paint) geo.paint();
  }, error => {
    if (error.code === 1) {
      stopLocating();
      geo.note = 'Der Standort ist für diese Seite gesperrt. Erlaube ihn in den Einstellungen des Browsers und lade die Seite neu.';
    } else if (!geo.fix) {
      geo.note = 'Noch kein Standort gefunden. Am Fenster oder draußen klappt es besser.';
    }
    if (geo.paint) geo.paint();
  }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
}

function stopLocating() {
  if (geo.watch !== null) navigator.geolocation.clearWatch(geo.watch);
  Object.assign(geo, { watch: null, fix: null, note: '' });
}

// The parts every map page shares: the button, the status line, north arrow, scale bar and the picture.
function mapFrame(describe) {
  const parts = {
    locate: el('button', { id: 'locate', class: 'act', type: 'button', onclick: () => {
      if (geo.watch === null) startLocating(); else stopLocating();
      geo.paint();
    } }),
    tome: el('button', { id: 'tome', class: 'act', type: 'button', text: 'Zu mir', hidden: true, onclick: () => {
      geo.follow = true;
      geo.paint();
    } }),
    north: el('span', { id: 'north', title: 'Norden' }, el('span', { class: 'arrow', text: '↑' }), 'N'),
    scale: el('span', { id: 'scale' }),
    where: el('p', { id: 'where', 'aria-live': 'polite' }),
    map: el('div', { id: 'map' }),
  };
  parts.node = el('div', { id: 'mapbox' },
    el('div', { class: 'maptools' },
      el('div', { class: 'row' }, parts.locate, parts.tome, parts.north, parts.scale),
      parts.where),
    parts.map);
  // Fills the frame from a drawing; without one (nothing to show yet) the picture stays empty.
  parts.show = (drawing, heading, onMap) => {
    parts.locate.textContent = geo.watch === null ? 'Standort anzeigen' : 'Standort ausblenden';
    parts.where.textContent = describe();
    parts.north.dataset.heading = heading;
    parts.north.querySelector('.arrow').style.transform = `rotate(${-heading}deg)`;
    parts.north.hidden = parts.scale.hidden = !drawing;
    parts.tome.hidden = !(onMap && !geo.follow);
    parts.map.replaceChildren(...(drawing ? [drawing.picture] : []));
    if (drawing) {
      const metres = SCALE_BARS.filter(bar => bar <= drawing.widthMetres * 0.3).pop() || SCALE_BARS[0];
      parts.scale.dataset.metres = metres;
      parts.scale.style.width = (metres / drawing.unit).toFixed(2) + 'px';
      parts.scale.textContent = metres + ' m';
    }
    if (onMap && geo.follow) parts.map.querySelector('#me').scrollIntoView({ block: 'center' });
    markRows();
  };
  return parts;
}

// The compass bearing a tour mostly runs in, in quarter turns, so that streets stay upright on screen.
function tourHeading(tour, dir) {
  const lines = (state.map.tours[tour.id] || { bus: [] }).bus;
  let heading = 0;
  if (lines.length) {
    const [east, north] = offset(lines[lines.length - 1].slice(-1)[0], lines[0][0]);
    heading = (Math.round(Math.atan2(east, north) / (Math.PI / 2)) * 90 + 360) % 360;
  }
  return dir === 'rueck' ? (heading + 180) % 360 : heading;
}

// The Karte tab of a tour: the route to scale, travel direction up, so left on screen is left of the bus.
function tourMap(tour, dir, items) {
  const lines = state.map.tours[tour.id] || { bus: [], walk: [] };
  const places = items.filter(item => 'place' in item).map(item => state.byId[item.place])
    .filter(place => place.lat !== null && !place.intro);
  const spots = places.map(place => ({ id: place.id, at: [place.lat, place.lon], label: place.short, title: place.title,
    cls: place.audio ? '' : 'pending' }));
  const frame = [...lines.bus.flat(), ...lines.walk.flat(), ...spots.map(spot => spot.at)];
  const heading = tourHeading(tour, dir);
  const nearest = () => places.map(place => ({ place, metres: metresBetween(geo.fix.at, [place.lat, place.lon]) }))
    .sort((a, b) => a.metres - b.metres)[0];
  const parts = mapFrame(() => {
    if (geo.note || !geo.fix || !places.length) return geo.note;
    const { place, metres } = nearest();
    if (metres > FAR_AWAY) return `Du bist etwa ${niceDistance(metres)} von dieser Strecke entfernt. In London erscheint hier dein Standort.`;
    return `Am nächsten: ${place.title}, ${niceDistance(metres)}.`
      + (geo.fix.accuracy > 60 ? ` Der Standort ist gerade ungenau (etwa ${niceDistance(geo.fix.accuracy)}).` : '');
  });
  geo.paint = () => {
    if (!frame.length) return parts.show(null, heading, false);
    const onMap = Boolean(geo.fix && places.length && nearest().metres <= FAR_AWAY);
    parts.show(drawMap({ heading, frame, margin: 150, minSpan: 0, lines, spots, fix: onMap ? geo.fix : null,
      onTap: id => select(id, true) }), heading, onMap);
  };
  return parts;
}

// A page for trying the position at home: two points set on the spot, kept on this device only.
function renderProbe() {
  state.list = [];
  let points = [null, null];
  try { points = JSON.parse(store('probe', '[null,null]')); } catch (e) { /* start afresh */ }
  const exact = metres => Math.round(metres) + ' m';
  const parts = mapFrame(() => {
    if (geo.note || !geo.fix) return geo.note;
    return [`Genauigkeit etwa ${exact(geo.fix.accuracy)}`,
      ...points.map((point, i) => point && `Punkt ${i + 1}: ${exact(metresBetween(geo.fix.at, point))}`)]
      .filter(Boolean).join('. ') + '.';
  });
  const setters = [0, 1].map(i => el('button', { id: 'set' + (i + 1), class: 'act', type: 'button',
    text: `Punkt ${i + 1} hier setzen`, onclick: () => {
      points[i] = geo.fix.at;
      keep('probe', JSON.stringify(points));
      geo.paint();
    } }));
  geo.paint = () => {
    for (const button of setters) button.disabled = !geo.fix;
    const spots = points.map((point, i) => point && { id: String(i + 1), at: point, label: 'Punkt ' + (i + 1), title: 'Punkt ' + (i + 1) })
      .filter(Boolean);
    const frame = [...spots.map(spot => spot.at), ...(geo.fix ? [geo.fix.at] : [])];
    if (!frame.length) return parts.show(null, 0, false);
    const span = Math.max(...frame.map(point => metresBetween(frame[0], point)));
    parts.show(drawMap({ heading: 0, frame, margin: Math.max(15, span * 0.25), minSpan: 40,
      lines: { bus: [], walk: [] }, spots, fix: geo.fix }), 0, false); // small enough to stay put: no following
  };
  view.replaceChildren(
    el('div', { class: 'page' },
      backLink(),
      el('h1', { text: 'Standort ausprobieren' }),
      el('p', { text: 'Hier prüfst du zu Hause, ob die Karte deinen Standort findet. Tippe draußen auf „Standort anzeigen“ und setze Punkt 1. Geh ein Stück weiter und setze Punkt 2. Die Karte zeigt beide Punkte und dich im richtigen Maßstab, Norden ist oben.' }),
      el('p', { class: 'quiet', text: 'Die Punkte bleiben nur auf diesem Gerät.' }),
      el('div', { class: 'probe' }, setters,
        el('button', { id: 'clear', class: 'act', type: 'button', text: 'Punkte löschen', onclick: () => {
          points = [null, null];
          keep('probe', JSON.stringify(points));
          geo.paint();
        } }))),
    parts.node);
  geo.paint();
}

function backLink() {
  return el('a', { class: 'back', href: '#/', text: 'Zur Übersicht' });
}

function renderStart() {
  state.list = [];
  view.replaceChildren(
    el('header', { class: 'top' },
      el('h1', { text: 'London vom Bus aus' }),
      el('p', { text: 'Such dir eine Fahrt aus. Wenn draußen etwas auftaucht, tippst du es an.' })),
    el('ul', { class: 'blinds' },
      state.tours.map(tour => el('li', {},
        el('a', { href: '#/tour/' + tour.id, 'data-tour': tour.id },
          el('span', { class: 'badge', text: tour.badge }),
          el('span', { class: 'name', text: tour.title }),
          el('span', { class: 'way', text: wayText(tour, 'hin') })))),
      el('li', {},
        el('a', { href: '#/alle', 'data-view': 'alle' },
          el('span', { class: 'name', text: 'Alle Orte' }),
          el('span', { class: 'way', text: 'Zum freien Auswählen, auch zu Fuß' })))),
    el('section', { id: 'offline', 'aria-live': 'polite', hidden: true }),
    el('footer', { class: 'foot' },
      el('span', { text: 'Stimmen KI-generiert.' }),
      el('a', { href: '#/bildnachweise', text: 'Bildnachweise' }),
      el('a', { href: '#/probe', text: 'Standort ausprobieren' })));
  refreshOffline();
}

function renderTour(id, tab) {
  const tour = state.tours.find(t => t.id === id);
  if (!tour) return renderStart();
  const dir = direction(id);
  const items = orderedItems(tour, dir);
  state.list = items.filter(item => 'place' in item).map(item => item.place);
  const map = tab === 'karte' ? tourMap(tour, dir, items) : null;
  const tabLink = (name, text, href) => el('a', { href, 'data-tab': name, text, 'aria-current': (name === 'karte') === Boolean(map) ? 'page' : null });
  view.replaceChildren(
    el('header', { id: 'tourhead' },
      backLink(),
      el('span', { class: 'badge', text: tour.badge }),
      el('p', { class: 'way', text: wayText(tour, dir) }),
      el('button', { id: 'turn', type: 'button', text: 'Richtung wechseln', onclick: () => {
        keep('dir:' + id, dir === 'rueck' ? 'hin' : 'rueck');
        renderTour(id, tab);
      } })),
    el('nav', { id: 'tabs', 'aria-label': 'Ansicht' },
      tabLink('liste', 'Liste', '#/tour/' + id),
      tabLink('karte', 'Karte', '#/tour/' + id + '/karte')),
    map ? map.node : el('ol', { id: 'stops' }, items.map(item => ('place' in item
      ? placeRow(state.byId[item.place], item.side)
      : el('li', { class: 'note', text: item.note })))));
  if (!map) return;
  geo.paint();
  // Travel runs up the screen, so the way in is at the lower end: start there unless the position leads.
  const first = view.querySelector('g.spot');
  if (first && !view.querySelector('#me')) first.scrollIntoView({ block: 'center' });
}

function renderAll() {
  const places = state.places.filter(place => !place.intro)
    .sort((a, b) => a.title.localeCompare(b.title, 'de'));
  state.list = places.map(place => place.id);
  view.replaceChildren(
    el('header', { id: 'tourhead' },
      backLink(),
      el('span', { class: 'badge', text: 'Alle Orte' }),
      el('p', { class: 'way', text: 'Von A bis Z, zum freien Auswählen' })),
    el('ol', { id: 'stops' }, places.map(place => placeRow(place, null))));
}

function renderCredits() {
  state.list = [];
  const withPhoto = state.places.filter(place => place.credit);
  view.replaceChildren(
    el('div', { class: 'page' },
      backLink(),
      el('h1', { text: 'Bildnachweise' }),
      el('ul', { id: 'credits' }, withPhoto.map(place => el('li', {},
        el('strong', { text: place.title }),
        `${place.credit.author}, ${place.credit.license}, `,
        el('a', { href: place.credit.url, rel: 'noopener', text: 'Wikimedia Commons' })))),
      el('p', { class: 'quiet' }, 'Karte: © OpenStreetMap-Mitwirkende, ',
        el('a', { href: 'https://www.openstreetmap.org/copyright', rel: 'noopener', text: 'Lizenz ODbL' }),
        '. Buslinien: Powered by TfL Open Data. Contains OS data © Crown copyright and database rights 2016 and Geomni UK Map data © and database rights 2019.')));
}

function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('/');
  stopLocating(); // the position is only watched while its map is on screen
  geo.paint = null;
  window.scrollTo(0, 0);
  if (parts[0] === 'tour' && parts[1]) renderTour(parts[1], parts[2]);
  else if (parts[0] === 'alle') renderAll();
  else if (parts[0] === 'bildnachweise') renderCredits();
  else if (parts[0] === 'probe') renderProbe();
  else renderStart();
}

async function init() {
  const [places, tours, meta, map] = await Promise.all(
    ['data/places.json', 'data/tours.json', 'data/meta.json', 'data/map.json'].map(url => fetch(url).then(r => r.json())));
  state.map = map;
  state.places = places;
  state.byId = Object.fromEntries(places.map(place => [place.id, place]));
  state.tours = tours;
  state.meta = meta;
  setupPlayer();
  setupWorker();
  window.addEventListener('hashchange', route);
  // A map that follows the position lets go as soon as the user moves it by hand.
  for (const type of ['wheel', 'touchmove']) {
    window.addEventListener(type, event => {
      if (event.target instanceof Element && event.target.closest('#player')) return; // the slider is not the map
      if (geo.watch !== null && geo.follow) { geo.follow = false; if (geo.paint) geo.paint(); }
    }, { passive: true });
  }
  window.addEventListener('resize', () => { if (geo.paint) geo.paint(); });
  route();
}

init();
