// Livello della mappa che disegna gli anelli con la scheda grafica.
// Per ogni pixel conta quanti anelli lo coprono e sceglie il colore in base al massimo.
import { EARTH, MAX_CIRCLES, RAD } from './geo.js';

// Scala dei colori: da un solo cerchio (verde) alla zona più sovrapposta (nero), passando dal rosso.
const RAMP = [
  { rgb: [18, 160, 72], alpha: 0.42 },
  { rgb: [250, 178, 0], alpha: 0.56 },
  { rgb: [222, 28, 36], alpha: 0.62 },
  { rgb: [112, 8, 18], alpha: 0.72 },
  { rgb: [0, 0, 0], alpha: 0.8 },
];

// Colore CSS di una zona coperta da `count` cerchi quando il massimo è `max`: serve alla legenda.
export function heatColor(count, max) {
  const x = max > 1 ? (count - 1) / (max - 1) * (RAMP.length - 1) : 0;
  const i = Math.min(Math.floor(x), RAMP.length - 2);
  const mix = (a, b) => a + (b - a) * (x - i);
  const from = RAMP[i], to = RAMP[i + 1];
  return `rgba(${from.rgb.map((v, k) => Math.round(mix(v, to.rgb[k])))}, ${mix(from.alpha, to.alpha)})`;
}

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2. - 1., 0., 1.);
}`;

// Le distanze sono calcolate sulla sfera, scritte nelle coordinate della mappa (Mercatore):
//   sen²(d/2) = (senh²(Δy/2) + sen²(Δx/2)) / (cosh y · cosh y0)
// così un cerchio di 5000 km è corretto quanto uno di 5 m. Per numeri piccoli seno e seno
// iperbolico usano la serie, perché le funzioni della GPU lì perdono precisione.
const FRAGMENT = `#version 300 es
precision highp float;
uniform float u_height, u_ratio, u_k, u_top, u_max;
uniform int u_count, u_selected;
uniform bool u_heat;
uniform vec4 u_circles[${MAX_CIRCLES}]; // centro x, y in px; sen(r/2)·√cosh y0 del bordo esterno e interno
uniform vec4 u_ramp[${RAMP.length}];
out vec4 color;

const vec3 INK = vec3(.08, .1, .12);
const vec3 BLUE = vec3(.04, .36, 1.);

float sinhs(float x) { return abs(x) < .3 ? x * (1. + x * x / 6. * (1. + x * x / 20.)) : sinh(x); }
float sins(float x) { return abs(x) < .3 ? x * (1. - x * x / 6. * (1. - x * x / 20.)) : sin(x); }

vec4 heat(float t) {
  float x = clamp(t, 0., 1.) * ${RAMP.length - 1}.;
  int i = int(min(x, ${RAMP.length - 2}.));
  return mix(u_ramp[i], u_ramp[i + 1], x - float(i));
}

void paint(vec3 rgb, float alpha) { color = vec4(rgb * alpha, alpha) + color * (1. - alpha); }
float stroke(float d, float width) { return clamp((width * .5 - abs(d)) * u_ratio + .5, 0., 1.); }
float disc(float d, float radius) { return clamp((radius - d) * u_ratio + .5, 0., 1.); }

void main() {
  vec2 p = vec2(gl_FragCoord.x, u_height - gl_FragCoord.y) / u_ratio;
  float ch = cosh(u_top - p.y * u_k);
  float width = u_heat ? 1. : 2.;
  float count = 0., line = 0., picked = 0., ring = 0., dot_ = 0.;
  for (int i = 0; i < u_count; i++) {
    vec4 c = u_circles[i];
    vec2 h = (p - c.xy) * u_k * .5;
    float sx = sins(h.x), sy = sinhs(h.y);
    float s = sqrt((sx * sx + sy * sy) / ch), c0 = cosh(u_top - c.y * u_k);
    float px = 2. * ch / (u_k * sqrt(max(c0 - s * s, .01 * c0))); // da differenze di s a px sullo schermo
    float outer = (s - c.z) * px, inner = (s - c.w) * px; // px dai due bordi, negativi verso il centro
    count += disc(outer, 0.) - disc(inner, 0.);
    float wide = smoothstep(6., 14., inner - outer); // 0 = anello sottile sullo schermo
    if (i == u_selected) {
      float w = mix(1.5, 3., wide);
      picked = max(stroke(outer, w), stroke(inner, w));
    } else {
      float away = length(p - c.xy);
      // Sopra i colori i due bordi coprirebbero un anello sottile: restano solo se è largo,
      // o se è così sottile che senza bordo non si vedrebbe.
      float edge = u_heat ? max(wide, 1. - smoothstep(1., 3., inner - outer)) : 1.;
      line = max(line, edge * max(stroke(outer, width), stroke(inner, width)));
      ring = max(ring, disc(away, 6.));
      dot_ = max(dot_, disc(away, 4.));
    }
  }
  color = vec4(0.);
  if (u_heat) {
    vec4 h = heat(u_max > 1. ? (count - 1.) / (u_max - 1.) : 0.);
    paint(h.rgb, h.a * min(count, 1.));
  }
  paint(INK, line * (u_heat ? .55 : .9));
  paint(vec3(1.), ring);
  paint(INK, dot_);
  paint(BLUE, picked);
}`;

export class CircleLayer {
  id = 'cerchi';
  type = 'custom';
  renderingMode = '2d';
  rings = [];
  max = 0;
  selected = -1;
  heat = true;
  #data = new Float32Array(MAX_CIRCLES * 4);

  onAdd(map, gl) {
    this.map = map;
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    this.program = program;
    this.locations = Object.fromEntries(
      ['height', 'ratio', 'k', 'top', 'max', 'count', 'selected', 'heat', 'circles', 'ramp']
        .map(name => [name, gl.getUniformLocation(program, `u_${name}`)]),
    );
  }

  render(gl) {
    const { map, rings, locations: u } = this;
    if (!rings.length) return;
    // La mappa è sempre orientata a nord e piatta: bastano una scala e un'origine.
    const k = 2 * Math.PI / (512 * 2 ** map.getZoom()); // radianti per px
    const center = map.getCenter();
    const top = Math.asinh(Math.tan(center.lat * RAD)) + map.project(center).y * k;
    rings.forEach((c, i) => {
      const { x, y } = map.project([c.lng, c.lat]);
      const scale = Math.sqrt(1 / Math.cos(c.lat * RAD)), edge = r => Math.sin(r / EARTH / 2) * scale;
      this.#data.set([x, y, edge(c.outer), c.inner > 0 ? edge(c.inner) : -1], i * 4);
    });

    gl.useProgram(this.program);
    gl.uniform1f(u.height, gl.drawingBufferHeight);
    gl.uniform1f(u.ratio, gl.drawingBufferHeight / map.getContainer().clientHeight);
    gl.uniform1f(u.k, k);
    gl.uniform1f(u.top, top);
    gl.uniform1f(u.max, this.max);
    gl.uniform1i(u.count, rings.length);
    gl.uniform1i(u.selected, this.selected);
    gl.uniform1i(u.heat, this.heat);
    gl.uniform4fv(u.circles, this.#data.subarray(0, rings.length * 4));
    gl.uniform4fv(u.ramp, RAMP.flatMap(s => [...s.rgb.map(v => v / 255), s.alpha]));
    gl.disable(gl.DEPTH_TEST);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
