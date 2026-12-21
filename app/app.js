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
};

const view = document.getElementById('view');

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
// and notes use their return wording.
function orderedItems(tour, dir) {
  if (dir !== 'rueck') return tour.items.map(item => ({ ...item }));
  return tour.items.slice().reverse().map(item => ('place' in item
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
      el('span', { class: 'state' }),
      el('span', { class: 'dur', text: place.audio ? clock(place.seconds) : 'Aufnahme folgt' })));
  return el('li', { 'data-place': place.id, class: place.audio ? '' : 'pending' }, head, detail);
}

function tapPlace(id) {
  state.open = id;
  for (const row of view.querySelectorAll('#stops > li[data-place]')) {
    const isOpen = row.dataset.place === id;
    row.querySelector('.detail').hidden = !isOpen;
    row.querySelector('.rowhead').setAttribute('aria-expanded', String(isOpen));
  }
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
    el('footer', { class: 'foot' },
      el('span', { text: 'Stimmen KI-generiert.' }),
      el('a', { href: '#/bildnachweise', text: 'Bildnachweise' })));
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
  window.addEventListener('hashchange', route);
  route();
}

init();
