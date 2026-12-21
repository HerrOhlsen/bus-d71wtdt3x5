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
  list: [],      // place ids of the list on screen, in order
  open: null,    // place id whose text is unfolded
  current: null, // place id loaded in the player
  heard: new Set(),
};

const MEDIA_CACHE = 'media-v1'; // the same name as in sw.js
// The offline box on the start page: leer, teilweise, fertig, fehler or ohne; null until checked.
const offline = { state: null, saved: 0, total: 0, busy: false };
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

function store(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : raw;
  } catch (e) {
    return fallback; // storage can be blocked in private mode
  }
}

function keep(key, value) {
  try { localStorage.setItem(key, value); } catch (e) { /* not fatal */ }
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
    }
  }
  return failed === 0;
}

async function startSaving() {
  if (offline.busy) return;
  offline.busy = true;
  offline.state = 'teilweise';
  renderOffline();
  let complete = false;
  try {
    complete = await saveAll();
  } catch (e) {
    complete = false;
  }
  offline.busy = false;
  if (!complete) {
    offline.state = 'fehler';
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
    ohne: 'Dieser Browser kann nicht offline speichern.',
  };
  const labels = { leer: 'Jetzt speichern', teilweise: 'Weiter speichern', fehler: 'Nochmal versuchen' };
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
      el('a', { href: '#/bildnachweise', text: 'Bildnachweise' })));
  refreshOffline();
}

function renderTour(id) {
  const tour = state.tours.find(t => t.id === id);
  if (!tour) return renderStart();
  const dir = direction(id);
  const items = orderedItems(tour, dir);
  state.list = items.filter(item => 'place' in item).map(item => item.place);
  view.replaceChildren(
    el('header', { id: 'tourhead' },
      backLink(),
      el('span', { class: 'badge', text: tour.badge }),
      el('p', { class: 'way', text: wayText(tour, dir) }),
      el('button', { id: 'turn', type: 'button', text: 'Richtung wechseln', onclick: () => {
        keep('dir:' + id, dir === 'rueck' ? 'hin' : 'rueck');
        renderTour(id);
      } })),
    el('ol', { id: 'stops' }, items.map(item => ('place' in item
      ? placeRow(state.byId[item.place], item.side)
      : el('li', { class: 'note', text: item.note })))));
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
        el('a', { href: place.credit.url, rel: 'noopener', text: 'Wikimedia Commons' }))))));
}

function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('/');
  if (parts[0] === 'tour' && parts[1]) renderTour(parts[1]);
  else if (parts[0] === 'alle') renderAll();
  else if (parts[0] === 'bildnachweise') renderCredits();
  else renderStart();
  window.scrollTo(0, 0);
}

async function init() {
  const [places, tours, meta] = await Promise.all(
    ['data/places.json', 'data/tours.json', 'data/meta.json'].map(url => fetch(url).then(r => r.json())));
  state.places = places;
  state.byId = Object.fromEntries(places.map(place => [place.id, place]));
  state.tours = tours;
  state.meta = meta;
  setupPlayer();
  setupWorker();
  window.addEventListener('hashchange', route);
  route();
}

init();
