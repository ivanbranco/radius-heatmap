// Calcoli sui cerchi: solo numeri, niente mappa né interfaccia.
// Un cerchio è { lat, lng, r } con r in metri.

export const EARTH = 6371008.8; // raggio medio terrestre, in metri
export const MIN_RADIUS = 1;
export const MAX_RADIUS = 5_000_000;
export const MAX_CIRCLES = 200;
export const RAD = Math.PI / 180;

const TAU = 2 * Math.PI;
const hav = x => Math.sin(x / 2) ** 2;

export function distance(a, b) {
  const h = hav((b.lat - a.lat) * RAD)
    + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * hav((b.lng - a.lng) * RAD);
  return 2 * EARTH * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Direzione da a verso b, in radianti: 0 = nord, in senso orario.
export function bearing(a, b) {
  const la = a.lat * RAD, lb = b.lat * RAD, d = (b.lng - a.lng) * RAD;
  return Math.atan2(
    Math.sin(d) * Math.cos(lb),
    Math.cos(la) * Math.sin(lb) - Math.sin(la) * Math.cos(lb) * Math.cos(d),
  );
}

export function destination(from, meters, direction) {
  const d = meters / EARTH, la = from.lat * RAD;
  const lat = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(direction));
  const lng = from.lng * RAD + Math.atan2(
    Math.sin(direction) * Math.sin(d) * Math.cos(la),
    Math.cos(d) - Math.sin(la) * Math.sin(lat),
  );
  return { lat: lat / RAD, lng: lng / RAD };
}

// Riquadro [ovest, sud, est, nord] che contiene tutti i cerchi dati.
export function bounds(circles) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const c of circles) {
    const d = c.r / EARTH, lat = c.lat * RAD;
    // Se il cerchio contiene un polo, abbraccia tutte le longitudini.
    const half = Math.abs(lat) + d < Math.PI / 2 ? Math.asin(Math.sin(d) / Math.cos(lat)) / RAD : 180;
    box[0] = Math.min(box[0], c.lng - half);
    box[1] = Math.min(box[1], Math.max(-85, c.lat - d / RAD));
    box[2] = Math.max(box[2], c.lng + half);
    box[3] = Math.max(box[3], Math.min(85, c.lat + d / RAD));
  }
  return box;
}

// Quanti cerchi si sovrappongono nella zona più coperta.
// Quella zona è sempre delimitata da archi di cerchi che la contengono: basta quindi
// percorrere ogni circonferenza e contare quanti altri cerchi ne coprono ogni tratto.
export function maxOverlap(circles) {
  let best = 0;
  const enter = new Float64Array(circles.length), exit = new Float64Array(circles.length);
  for (const a of circles) {
    const ra = a.r / EARTH;
    let count = 1; // a stesso, più i cerchi che coprono il punto di partenza del giro
    let arcs = 0;
    for (const b of circles) {
      if (b === a) continue;
      const rb = b.r / EARTH, d = distance(a, b) / EARTH;
      if (d >= ra + rb) continue; // lontani
      if (d + ra <= rb) { count++; continue; } // a è tutto dentro b
      if (d + rb <= ra) continue; // b è tutto dentro a e non ne tocca il bordo
      const q = (2 * (hav(ra) + hav(d) - hav(rb)) - 4 * hav(ra) * hav(d)) / (Math.sin(ra) * Math.sin(d));
      const half = Math.acos(Math.max(-1, Math.min(1, q)));
      const start = (((bearing(a, b) - half) % TAU) + TAU) % TAU;
      const end = start + 2 * half;
      if (end > TAU) count++;
      enter[arcs] = start;
      exit[arcs] = end > TAU ? end - TAU : end;
      arcs++;
    }
    best = Math.max(best, count);
    const exits = exit.subarray(0, arcs).sort();
    let gone = 0;
    for (const angle of enter.subarray(0, arcs).sort()) {
      // A parità di angolo prima si esce e poi si entra: due archi che si toccano non si sommano.
      while (exits[gone] <= angle) { count--; gone++; }
      best = Math.max(best, ++count);
    }
  }
  return best;
}

// Legge "500", "1,5" o "1.5". In metri "1.500" vale millecinquecento.
// Restituisce i metri, oppure null se il testo non è un raggio valido.
export function parseRadius(text, unit) {
  let s = text.replace(/\s/g, '');
  if (unit === 'm' && /^\d{1,3}([.,]\d{3})+$/.test(s)) s = s.replace(/[.,]/g, '');
  s = s.replace(',', '.');
  if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const r = Number(s) * (unit === 'km' ? 1000 : 1);
  return r >= MIN_RADIUS && r <= MAX_RADIUS ? r : null;
}

const formats = {
  m: new Intl.NumberFormat('it-IT', { maximumFractionDigits: 1, useGrouping: false }),
  km: new Intl.NumberFormat('it-IT', { maximumFractionDigits: 3, useGrouping: false }),
};
export const formatRadius = (r, unit) => formats[unit].format(unit === 'km' ? r / 1000 : r);
export const unitFor = r => (r >= 1000 ? 'km' : 'm');

// Trascinando il bordo il raggio scatta su valori leggibili (tre cifre significative).
export function snapRadius(r) {
  const step = Math.max(1, 10 ** (Math.floor(Math.log10(r)) - 2));
  return Math.max(MIN_RADIUS, Math.min(MAX_RADIUS, Math.round(r / step) * step));
}

export const isCircle = c => [c?.lat, c?.lng, c?.r].every(Number.isFinite)
  && Math.abs(c.lat) <= 85 && Math.abs(c.lng) <= 180 && c.r >= MIN_RADIUS && c.r <= MAX_RADIUS;

// Testo da mettere dopo il # nel link: lat_lng_raggio~lat_lng_raggio…
export const encodeCircles = circles => circles
  .map(c => [c.lat.toFixed(6), c.lng.toFixed(6), Number(c.r.toFixed(1))].join('_')).join('~');

export const decodeCircles = text => text.split('~')
  .map(part => { const [lat, lng, r] = part.split('_').map(parseFloat); return { lat, lng, r }; })
  .filter(isCircle).slice(0, MAX_CIRCLES);
