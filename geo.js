// Calcoli sui cerchi: solo numeri, niente mappa né interfaccia.
// Un cerchio è { lat, lng, r } con r in metri. Con `band: true` non è un raggio esatto
// ma un intervallo di un km: da r (km interi) a r + 1 km.
// Sulla mappa ogni cerchio diventa un anello { lat, lng, inner, outer }: vedi ringOf.

export const EARTH = 6371008.8; // raggio medio terrestre, in metri
export const MIN_RADIUS = 1;
export const MAX_RADIUS = 5_000_000;
export const BAND = 1000; // ampiezza di un intervallo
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

// Il bordo esterno senza margine: la fine dell'intervallo, oppure il raggio esatto.
export const outerRadius = ({ r, band }) => (band ? r + BAND : r);

// La zona da colorare: l'intervallo o il raggio esatto, allargati di `margin` metri per lato.
// Se il raggio non supera il margine il buco sparisce e resta un cerchio pieno.
export const ringOf = (c, margin) => ({
  lat: c.lat, lng: c.lng, inner: Math.max(0, c.r - margin), outer: outerRadius(c) + margin,
});

// Riquadro [ovest, sud, est, nord] che contiene tutti gli anelli dati.
export function bounds(rings) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const c of rings) {
    const d = c.outer / EARTH, lat = c.lat * RAD;
    // Se il cerchio contiene un polo, abbraccia tutte le longitudini.
    const half = Math.abs(lat) + d < Math.PI / 2 ? Math.asin(Math.sin(d) / Math.cos(lat)) / RAD : 180;
    box[0] = Math.min(box[0], c.lng - half);
    box[1] = Math.min(box[1], Math.max(-85, c.lat - d / RAD));
    box[2] = Math.max(box[2], c.lng + half);
    box[3] = Math.max(box[3], Math.min(85, c.lat + d / RAD));
  }
  return box;
}

// Quanti anelli si sovrappongono nella zona più coperta.
// Quella zona è sempre delimitata da archi di bordi (esterni o interni) di anelli che la
// contengono: basta quindi percorrere ogni bordo e contare quanti altri anelli ne coprono
// ogni tratto. Si cammina 1 mm dentro l'anello, così i bordi che coincidono non si confondono.
export function maxOverlap(rings) {
  let best = 0;
  const enter = new Float64Array(rings.length * 2), exit = new Float64Array(rings.length * 2);
  for (const a of rings) {
    const others = rings.filter(b => b !== a).map(b => ({ b, d: distance(a, b) / EARTH, to: bearing(a, b) }));
    for (const path of a.inner > 0 ? [a.outer - 0.001, a.inner + 0.001] : [a.outer - 0.001]) {
      const ra = path / EARTH;
      let count = 1; // a stesso, più gli anelli che coprono il punto di partenza del giro
      let arcs = 0;
      for (const { b, d, to } of others) {
        // Un anello è il disco esterno (+1) meno il disco interno (-1).
        for (const sign of b.inner > 0 ? [1, -1] : [1]) {
          const rb = (sign > 0 ? b.outer : b.inner) / EARTH;
          if (d >= ra + rb) continue; // lontani
          if (d + ra <= rb) { count += sign; continue; } // il giro è tutto dentro il disco
          if (d + rb <= ra) continue; // il disco è tutto dentro il giro e non lo tocca
          const q = (2 * (hav(ra) + hav(d) - hav(rb)) - 4 * hav(ra) * hav(d)) / (Math.sin(ra) * Math.sin(d));
          const half = Math.acos(Math.max(-1, Math.min(1, q)));
          const start = (((to - half) % TAU) + TAU) % TAU;
          let end = start + 2 * half;
          if (end > TAU) { count += sign; end -= TAU; }
          // Entrare nel buco vuol dire uscire dall'anello, e viceversa.
          enter[arcs] = sign > 0 ? start : end;
          exit[arcs] = sign > 0 ? end : start;
          arcs++;
        }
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

// Gli intervalli partono da un km intero: 1–2 km, 2–3 km…
export const isBandStart = r => r >= BAND && r <= MAX_RADIUS - BAND && r % BAND === 0;
export const snapBand = r => Math.max(BAND, Math.min(MAX_RADIUS - BAND, Math.floor(r / BAND) * BAND));

export const isCircle = c => [c?.lat, c?.lng, c?.r].every(Number.isFinite)
  && Math.abs(c.lat) <= 85 && Math.abs(c.lng) <= 180 && c.r >= MIN_RADIUS && c.r <= MAX_RADIUS
  && (!c.band || isBandStart(c.r));

// Testo da mettere dopo il # nel link: lat_lng_raggio~lat_lng_raggio… Gli intervalli hanno in più "_km".
export const encodeCircles = circles => circles
  .map(c => [c.lat.toFixed(6), c.lng.toFixed(6), Number(c.r.toFixed(1)), ...(c.band ? ['km'] : [])].join('_')).join('~');

export const decodeCircles = text => text.split('~')
  .map(part => {
    const [lat, lng, r] = part.split('_').map(parseFloat);
    return { lat, lng, r, ...(part.endsWith('_km') && { band: true }) };
  })
  .filter(isCircle).slice(0, MAX_CIRCLES);
