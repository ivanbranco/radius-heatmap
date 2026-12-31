import * as maplibregl from './maplibre/maplibre-gl.mjs';
import {
  BAND, EARTH, MAX_CIRCLES, RAD, bearing, bounds, centroid, decodeCircles, destination, distance, encodeCircles,
  formatRadius, geoUri, isBandStart, isCircle, maxOverlap, outerRadius, parseRadius, pickPoint, ringOf, snapBand,
  snapRadius, unitFor,
} from './geo.js';
import { CircleLayer, heatColor } from './layer.js';

const $ = id => document.getElementById(id);
const sheet = $('sheet'), dock = $('dock'), menu = $('menu'), radiusInput = $('radius');
const unitButtons = [...document.querySelectorAll('[data-unit]')];
const kindButtons = [...document.querySelectorAll('[data-band]')];
const marginButtons = [...document.querySelectorAll('[data-margin]')];

// ---------------------------------------------------------------- dati salvati sul telefono

function load(key, fallback) {
  try { return JSON.parse(localStorage.getItem(`radius-heatmap.${key}`)) ?? fallback; } catch { return fallback; }
}
function save(key, value) {
  try { localStorage.setItem(`radius-heatmap.${key}`, JSON.stringify(value)); } catch {
    toast('Il browser non permette di salvare: alla chiusura i cerchi andranno persi.');
  }
}

const circles = load('circles', []).filter(isCircle).slice(0, MAX_CIRCLES);
const prefs = { heat: true, unit: 'm', radius: 500, band: false, margin: 10, tipSeen: false, ...load('prefs', {}) };

// Il cerchio aperto nel pannello: { circle, isNew, source, unit, band, typed }.
// `band` vale solo in km: vedi isBand.
// Con il GPS `circle` resta null finché non arriva la prima posizione.
let editing = null;

const rings = list => list.map(c => ringOf(c, prefs.margin));
const saveCircles = () => save('circles', circles.filter(c => !(editing?.isNew && c === editing.circle)));

function setCircles(list) {
  circles.splice(0, circles.length, ...list.slice(0, MAX_CIRCLES));
  saveCircles();
  refresh();
}

// ---------------------------------------------------------------- mappa

const layer = new CircleLayer();
const map = new maplibregl.Map({
  container: 'map',
  style: 'https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json', // Voyager di CARTO
  center: [12.5, 42.3], // Italia, solo al primo avvio
  zoom: 4.8,
  ...load('view', {}),
  maxZoom: 20,
  maxPitch: 0,
  dragRotate: false,
  touchPitch: false,
  attributionControl: false,
  locale: {
    'Map.Title': 'Mappa',
    'GeolocateControl.FindMyLocation': 'Segui la mia posizione',
    'GeolocateControl.LocationNotAvailable': 'Posizione non disponibile',
  },
});
map.touchZoomRotate.disableRotation();
map.keyboard.disableRotation();
map.addControl(new maplibregl.AttributionControl({ compact: false }), 'bottom-left'); // crediti obbligatori

// La mia posizione, aggiornata mentre ci si muove. Il primo tocco la segue, il secondo la spegne;
// se si sposta la mappa il punto resta e un altro tocco torna a seguirlo.
const follow = new maplibregl.GeolocateControl({
  positionOptions: { enableHighAccuracy: true, timeout: 20_000 },
  fitBoundsOptions: { maxZoom: 16 },
  trackUserLocation: true,
});
map.addControl(follow, 'top-right');
follow.on('error', error => {
  if (error.code === error.PERMISSION_DENIED) toast('Posizione non consentita. Attivala nelle autorizzazioni e riapri l’app.');
});

// Sopra strade ed edifici ma sotto le scritte, così i nomi restano leggibili sopra i colori.
// Voyager ha una scritta anche in mezzo alle strade: conta la prima dopo l'ultimo livello disegnato.
function addLayer() {
  if (map.getLayer(layer.id)) return;
  const { layers } = map.getStyle();
  map.addLayer(layer, layers[layers.findLastIndex(l => l.type !== 'symbol') + 1]?.id);
}
// Voyager scrive le città in inglese: meglio i nomi italiani o, se mancano, quelli locali.
function useItalianNames() {
  for (const { id, layout } of map.getStyle().layers) {
    const text = JSON.stringify(layout?.['text-field'] ?? '');
    if (text.includes('"name:en"')) map.setLayoutProperty(id, 'text-field', JSON.parse(text.replaceAll('"name:en"', '"name:it"')));
  }
}
map.on('style.load', () => { useItalianNames(); addLayer(); });
// Android può togliere la scheda grafica alle app in secondo piano: al ritorno il livello va rimesso.
map.on('webglcontextrestored', () => { if (map.isStyleLoaded()) addLayer(); });
map.on('moveend', () => save('view', { center: map.getCenter().toArray(), zoom: map.getZoom() }));

function fit(list, bottom = 0) {
  map.fitBounds(bounds(rings(list)), {
    padding: { top: 72, left: 36, right: 36, bottom: bottom + 36 }, maxZoom: 19, duration: 600,
  });
}

// Porta il cerchio aperto dentro lo spazio libero sopra il pannello, solo se serve.
// Ai lati servono 32 px: più vicino al bordo Android scambia il trascinamento per il gesto "indietro".
function fitEditing() {
  const c = editing?.circle;
  if (!c) return;
  const [w, s, e, n] = bounds(rings([c])), a = map.project([w, n]), b = map.project([e, s]);
  const { clientWidth, clientHeight } = map.getContainer();
  const fits = a.x > 32 && a.y > 4 && b.x < clientWidth - 32 && b.y < clientHeight - sheet.offsetHeight - 16;
  if (!fits || b.x - a.x < 110) fit([c], sheet.offsetHeight);
}
let fitTimer;
const fitSoon = (delay = 300) => { clearTimeout(fitTimer); fitTimer = setTimeout(fitEditing, delay); };
map.on('resize', () => fitSoon()); // la tastiera che si apre o si chiude cambia lo spazio

// ---------------------------------------------------------------- disegno

function refresh() {
  layer.rings = rings(circles);
  layer.max = maxOverlap(layer.rings);
  layer.selected = circles.indexOf(editing?.circle);
  layer.heat = prefs.heat;
  map.triggerRepaint();

  sheet.hidden = !editing;
  dock.hidden = !!editing;
  dock.classList.toggle('empty', !circles.length);
  $('hint').hidden = !!editing || circles.length > 0;
  $('view').classList.toggle('outline', !prefs.heat);
  $('view').ariaLabel = prefs.heat ? 'Mostra solo i contorni' : 'Mostra i colori';
  drawLegend();
}

function drawLegend() {
  const el = $('legend'), max = layer.max;
  el.hidden = !prefs.heat || max < 2;
  if (el.hidden || el.dataset.max === String(max)) return;
  el.dataset.max = max;
  const swatch = background => Object.assign(document.createElement('i'), { style: `background: ${background}` });
  if (max <= 6) {
    el.replaceChildren(...Array.from({ length: max }, (_, i) => [swatch(heatColor(i + 1, max)), String(i + 1)]).flat());
  } else {
    const bar = swatch(`linear-gradient(to right, ${Array.from({ length: 9 }, (_, i) => heatColor(i + 1, 9))})`);
    bar.className = 'bar';
    el.replaceChildren('1', bar, String(max));
  }
  el.append(' cerchi');
}

// ---------------------------------------------------------------- maniglie del cerchio aperto

function handle(name, label) {
  const element = Object.assign(document.createElement('div'), { className: `handle ${name}`, ariaLabel: label });
  return new maplibregl.Marker({ element, draggable: true });
}
const centerHandle = handle('center', 'Centro: trascina per spostare il cerchio');
const edgeHandle = handle('edge', 'Bordo: trascina per cambiare il raggio');
let edgeAngle = Math.PI / 2;

// Coordinate sempre valide, anche toccando una copia ripetuta del mondo o oltre i poli della mappa.
function onMap(lngLat) {
  const { lat, lng } = lngLat.wrap();
  return { lat: Math.max(-85, Math.min(85, lat)), lng };
}

function placeHandles() {
  const c = editing.circle;
  centerHandle.setLngLat(c);
  edgeHandle.setLngLat(destination(c, outerRadius(c), edgeAngle));
  if (!centerHandle.getElement().isConnected) {
    centerHandle.addTo(map);
    edgeHandle.addTo(map); // aggiunta dopo: resta sopra quando il cerchio è piccolo
  }
}

centerHandle.on('dragstart', () => {
  stopGps(); // da qui in poi il centro lo decide il dito
  Object.assign(editing, { source: 'map', position: undefined });
  showStatus();
});
centerHandle.on('drag', () => {
  Object.assign(editing.circle, onMap(centerHandle.getLngLat()));
  placeHandles();
  refresh();
});
edgeHandle.on('drag', () => {
  const c = editing.circle, p = edgeHandle.getLngLat();
  edgeAngle = bearing(c, p);
  if (c.band) {
    c.r = snapBand(distance(c, p) - BAND / 2); // il bordo esterno va al km intero più vicino
  } else {
    c.r = snapRadius(distance(c, p));
    editing.band = false; // passando da m a km un raggio esatto resta esatto
    if (c.r >= 10_000) editing.unit = 'km';
    if (c.r < 100) editing.unit = 'm';
  }
  editing.typed = false;
  showRadius(c.r);
  placeHandles();
  refresh();
});
for (const h of [centerHandle, edgeHandle]) h.on('dragend', () => { saveCircles(); fitSoon(); });

// ---------------------------------------------------------------- pannello

function openSheet(circle, { isNew, source, position }) {
  editing = {
    circle, isNew, source, position, typed: false,
    unit: isNew ? prefs.unit : unitFor(circle.r), band: isNew ? prefs.band : !!circle.band,
  };
  clearTimeout(tapTimer);
  $('toast').hidden = true; // un avviso ancora visibile coprirebbe il pannello
  if (isNew && circle) circles.push(circle);
  $('discard').textContent = isNew ? 'Annulla' : 'Elimina';
  $('discard').classList.toggle('danger', !isNew);
  $('confirm').textContent = isNew ? 'Crea cerchio' : 'Fatto';
  if (circle) placeHandles();
  refresh();
  showRadius(circle?.r ?? prefs.radius);
  fitEditing();
  if (isNew) { radiusInput.focus(); radiusInput.select(); }

  // Il gesto "indietro" di Android chiude il pannello invece di uscire dall'app.
  if (window.CloseWatcher) {
    const watcher = editing.watcher = new CloseWatcher();
    watcher.onclose = () => { if (editing?.watcher === watcher) closeSheet(!editing.isNew); };
  }
}

function closeSheet(keep) {
  const { circle, isNew, unit, band, watcher } = editing;
  stopGps();
  editing = null;
  watcher?.destroy();
  centerHandle.remove();
  edgeHandle.remove();
  radiusInput.blur();
  if (circle && !keep) circles.splice(circles.indexOf(circle), 1);
  if (keep && isNew) {
    Object.assign(prefs, { radius: circle.r, unit });
    if (unit === 'km') prefs.band = band;
    if (!prefs.tipSeen) toast('Tocca il centro di un cerchio per modificarlo, un’area colorata per aprirla in un’altra app.');
    prefs.tipSeen = true;
    save('prefs', prefs);
    navigator.storage?.persist?.(); // chiede a Chrome di non cancellare i dati se manca spazio
  }
  saveCircles();
  refresh();
}

const isBand = () => editing.unit === 'km' && editing.band;

function showRadius(r) {
  radiusInput.value = formatRadius(isBand() ? snapBand(r) : r, editing.unit);
  readRadius();
}

// Applica al cerchio il numero scritto nel campo, se è valido.
function readRadius() {
  let r = parseRadius(radiusInput.value, editing.unit);
  if (isBand() && !isBandStart(r)) r = null;
  editing.invalid = r === null;
  radiusInput.ariaInvalid = editing.invalid;
  $('confirm').disabled = editing.invalid || !editing.circle;
  showUnits(r);
  showStatus();
  return r;
}

function showUnits(r) {
  const km = x => formatRadius(x, 'km');
  for (const b of unitButtons) b.ariaPressed = b.dataset.unit === editing.unit;
  for (const b of kindButtons) b.ariaPressed = !!b.dataset.band === isBand();
  $('kind').hidden = editing.unit !== 'km';
  $('radius-label').textContent = isBand() ? 'Da' : 'Raggio';
  $('exact').textContent = `Esatto ±${prefs.margin} m`;
  $('band').textContent = isBand() && r !== null ? `${km(r)}–${km(r + BAND)} km ±${prefs.margin} m` : 'Intervallo di 1 km';
}

function applyTypedRadius() {
  const r = readRadius();
  if (r === null || !editing.circle) return;
  Object.assign(editing.circle, { r, band: isBand() || undefined });
  placeHandles();
  saveCircles();
  refresh();
  fitSoon(800); // mentre si scrive "1000" non inseguire i cerchi da 1, 10 e 100 metri
}

function showStatus() {
  const { source, isNew, circle, invalid, accuracy, position: [index, total] = [] } = editing;
  const around = accuracy >= 1000 ? `${formatRadius(Math.round(accuracy / 100) * 100, 'km')} km` : `${Math.round(accuracy)} m`;
  $('status').classList.toggle('error', !!invalid);
  $('status').textContent = invalid && isBand() ? 'Per un intervallo scrivi km interi, da 1 a 4999'
    : invalid ? 'Scrivi un raggio tra 1 m e 5000 km'
    : total > 1 ? `Cerchio ${index} di ${total} in questo punto: tocca ancora il centro per il successivo.`
    : !isNew ? 'Modifica il cerchio'
    : source === 'map' ? 'Punto scelto sulla mappa'
    : !circle ? 'Cerco la tua posizione…'
    : accuracy > 500 ? `Posizione approssimativa, ±${around}. Per quella esatta controlla le autorizzazioni.`
    : `La tua posizione, precisione ±${around}`;
}

radiusInput.oninput = () => { editing.typed = true; applyTypedRadius(); };

for (const b of unitButtons) {
  b.onmousedown = e => e.preventDefault(); // la tastiera resta aperta
  b.onclick = () => {
    const r = parseRadius(radiusInput.value, editing.unit);
    editing.unit = b.dataset.unit;
    // Numero appena scritto: "2" e poi "km" vuol dire 2 km. Numero già presente: si converte.
    if (!editing.typed && r !== null) showRadius(r);
    applyTypedRadius();
    if (document.activeElement === radiusInput && !editing.typed) radiusInput.select();
  };
}

for (const b of kindButtons) {
  b.onmousedown = e => e.preventDefault();
  b.onclick = () => {
    if (!!b.dataset.band === editing.band) return;
    const r = parseRadius(radiusInput.value, editing.unit) ?? editing.circle?.r ?? prefs.radius;
    editing.band = !!b.dataset.band;
    editing.typed = false;
    showRadius(r); // un raggio di 1,5 km diventa l'intervallo 1–2 km
    applyTypedRadius();
    if (document.activeElement === radiusInput) radiusInput.select();
  };
}

sheet.onsubmit = e => { e.preventDefault(); if (!$('confirm').disabled) closeSheet(true); };

$('discard').onclick = () => {
  const { circle, isNew } = editing, index = circles.indexOf(circle);
  closeSheet(false);
  if (!isNew) toast('Cerchio eliminato', 'Annulla', () => setCircles(circles.toSpliced(index, 0, circle)));
};

function hasRoom() {
  if (circles.length < MAX_CIRCLES) return true;
  toast(`Hai raggiunto il massimo di ${MAX_CIRCLES} cerchi.`);
  return false;
}

// ---------------------------------------------------------------- posizione del telefono

let gpsWatch = null;

// Il raggio, o l'intervallo, dell'ultimo cerchio creato.
const lastRadius = () => ({ r: prefs.radius, band: (prefs.unit === 'km' && prefs.band) || undefined });

$('locate').onclick = () => {
  if (!hasRoom()) return;
  if (!window.isSecureContext || !navigator.geolocation) {
    toast('La posizione funziona solo aprendo la pagina in HTTPS.');
    return;
  }
  openSheet(null, { isNew: true, source: 'gps' });
  let best = null;
  const session = editing;
  gpsWatch = navigator.geolocation.watchPosition(({ coords }) => {
    if (editing !== session || session.source !== 'gps') return; // risposta arrivata dopo la chiusura
    const fix = { lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy, time: Date.now() };
    // Da fermi vince la misura più precisa; se la migliore è vecchia probabilmente ci si è spostati.
    if (best && fix.accuracy > best.accuracy && fix.time - best.time < 8000) return;
    const first = !best;
    best = fix;
    editing.accuracy = fix.accuracy;
    if (first) {
      editing.circle = { lat: fix.lat, lng: fix.lng, ...lastRadius() };
      const r = readRadius();
      if (r !== null) Object.assign(editing.circle, { r, band: isBand() || undefined });
      circles.push(editing.circle);
    } else {
      Object.assign(editing.circle, { lat: fix.lat, lng: fix.lng });
    }
    placeHandles();
    readRadius();
    refresh();
    if (first) fitEditing();
  }, error => {
    if (best || editing !== session) return; // la posizione c'è già: un errore successivo non cambia nulla
    closeSheet(false);
    toast(error.code === error.PERMISSION_DENIED
      ? 'Posizione non consentita. Attivala nelle autorizzazioni, oppure tocca un punto sulla mappa.'
      : 'Posizione non trovata. Controlla che la geolocalizzazione sia attiva e riprova.');
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 });
};

function stopGps() {
  if (gpsWatch !== null) navigator.geolocation.clearWatch(gpsWatch);
  gpsWatch = null;
}

// ---------------------------------------------------------------- tocchi sulla mappa

let keyboardClosedAt = -Infinity, lastTapAt = -Infinity, tapTimer;
radiusInput.onblur = () => { keyboardClosedAt = performance.now(); };

map.on('click', ({ point, lngLat, originalEvent }) => {
  const now = performance.now(), doubleTap = now - lastTapAt < 350;
  lastTapAt = now;
  if (doubleTap || now - keyboardClosedAt < 400) return; // zoom, oppure tocco per chiudere la tastiera
  if (editing?.isNew || originalEvent.target.closest('.edge')) return;

  // Più cerchi possono avere lo stesso centro: ogni tocco passa al successivo.
  const open = editing?.circle;
  const away = c => point.dist(map.project(c));
  const near = circles.filter(c => away(c) < 24).reverse(); // dal più recente
  const nearest = near.reduce((a, b) => (away(b) < away(a) ? b : a), near[0]);
  const next = near.includes(open) ? near[(near.indexOf(open) + 1) % near.length] : nearest;
  if (open && next === open) return;
  if (open) closeSheet(true);
  if (next) { openSheet(next, { isNew: false, position: [near.indexOf(next) + 1, near.length] }); return; }
  if (open) return;
  // Con i colori accesi un'area colorata si apre in un'altra app; con i soli contorni si crea un cerchio.
  const at = onMap(lngLat), pixel = 2 * Math.PI * EARTH * Math.cos(at.lat * RAD) / (512 * 2 ** map.getZoom());
  const area = prefs.heat ? pickPoint(layer.rings, at, 10 * pixel) : null;
  if (!area && !hasRoom()) return;
  // Breve attesa per distinguere il tocco singolo dal doppio tocco che ingrandisce.
  tapTimer = setTimeout(() => {
    if (area) { openArea(area); return; }
    openSheet({ ...onMap(lngLat), ...lastRadius() }, { isNew: true, source: 'map' });
  }, 280);
});

// Android propone le app di mappe installate. Se non se ne apre nessuna restano le coordinate da copiare.
function openArea(point) {
  const center = centroid(layer.rings, point);
  const text = `${center.lat.toFixed(6)}, ${center.lng.toFixed(6)}`;
  toast(`Centro dell’area: ${text}`,'Copia', () => {
    navigator.clipboard?.writeText(text).catch(() => toast('Copia non riuscita.'));
  });
  location.href = geoUri(center);
}

for (const type of ['mousedown', 'touchstart', 'movestart']) map.on(type, () => clearTimeout(tapTimer));

// ---------------------------------------------------------------- colori / contorni e menu

$('view').onclick = () => {
  prefs.heat = !prefs.heat;
  save('prefs', prefs);
  refresh();
};

function showMargin() {
  for (const b of marginButtons) b.ariaPressed = Number(b.dataset.margin) === prefs.margin;
}
for (const b of marginButtons) {
  b.onclick = () => { // il menu resta aperto, per provare i margini guardando la mappa
    prefs.margin = Number(b.dataset.margin);
    save('prefs', prefs);
    showMargin();
    refresh();
  };
}
showMargin();

$('show-all').onclick = () => { menu.hidePopover(); fit(circles, dock.offsetHeight); };

$('clear').onclick = () => {
  menu.hidePopover();
  const before = [...circles];
  setCircles([]);
  toast(before.length === 1 ? 'Cerchio eliminato' : `${before.length} cerchi eliminati`, 'Annulla', () => setCircles(before));
};

$('share').onclick = async () => {
  menu.hidePopover();
  const url = `${location.origin}${location.pathname}#${encodeCircles(circles)}`;
  try {
    if (navigator.share) await navigator.share({ title: 'Radius Heatmap', url });
    else { await navigator.clipboard.writeText(url); toast('Link copiato'); }
  } catch (error) {
    if (error.name !== 'AbortError') toast('Condivisione non riuscita.');
  }
};

// ---------------------------------------------------------------- link ricevuti

const plural = n => (n === 1 ? '1 cerchio' : `${n} cerchi`);

function openLink() {
  if (location.hash.length < 2) return;
  const incoming = decodeCircles(location.hash.slice(1));
  history.replaceState(null, '', location.pathname);
  if (!incoming.length) { toast('Il link non contiene cerchi validi.'); return; }
  if (editing) closeSheet(!editing.isNew);

  const before = [...circles];
  const accept = list => {
    setCircles(list);
    fit(incoming, dock.offsetHeight);
    if (before.length) toast(`${plural(incoming.length)} dal link`, 'Annulla', () => setCircles(before));
  };
  if (!before.length) { accept(incoming); return; }

  const dialog = $('import');
  $('import-text').textContent = `Il link contiene ${plural(incoming.length)}. Sulla tua mappa ce ne sono già ${before.length}.`;
  dialog.returnValue = '';
  dialog.onclose = () => {
    if (dialog.returnValue === 'add') accept([...before, ...incoming]);
    if (dialog.returnValue === 'replace') accept(incoming);
  };
  if (!dialog.open) dialog.showModal();
}
window.addEventListener('hashchange', openLink);

// ---------------------------------------------------------------- avvisi

let toastTimer;
function toast(text, action = '', onAction) {
  const el = $('toast');
  $('toast-text').textContent = text;
  $('toast-action').textContent = action;
  $('toast-action').hidden = !action;
  $('toast-action').onclick = () => { el.hidden = true; onAction(); };
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, action ? 8000 : 6000);
}

refresh();
openLink();

// Avvio senza rete e aggiornamenti: vedi sw.js.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js');
  map.once('load', () => navigator.serviceWorker.controller?.postMessage('aggiorna'));
}
