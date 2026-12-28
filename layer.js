// Livello della mappa che disegna i cerchi con la scheda grafica.
// Per ogni pixel conta quanti cerchi lo coprono e sceglie il colore in base al massimo.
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
uniform vec4 u_circles[${MAX_CIRCLES}]; // centro x, y in px; sen²(r/2)·cosh y0; raggio in px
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
    float d = (sqrt((sx * sx + sy * sy) / (c.z * ch)) - 1.) * c.w; // px dal bordo, negativi dentro
    count += clamp(.5 - d * u_ratio, 0., 1.);
    if (i == u_selected) {
      picked = stroke(d, 3.);
    } else {
      float away = length(p - c.xy);
      line = max(line, stroke(d, width));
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
  circles = [];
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
    const { map, circles, locations: u } = this;
    if (!circles.length) return;
    // La mappa è sempre orientata a nord e piatta: bastano una scala e un'origine.
    const k = 2 * Math.PI / (512 * 2 ** map.getZoom()); // radianti per px
    const center = map.getCenter();
    const top = Math.asinh(Math.tan(center.lat * RAD)) + map.project(center).y * k;
    circles.forEach((c, i) => {
      const { x, y } = map.project([c.lng, c.lat]);
      const cosh = 1 / Math.cos(c.lat * RAD), a = c.r / EARTH;
      this.#data.set([x, y, Math.sin(a / 2) ** 2 * cosh, a * cosh / k], i * 4);
    });

    gl.useProgram(this.program);
    gl.uniform1f(u.height, gl.drawingBufferHeight);
    gl.uniform1f(u.ratio, gl.drawingBufferHeight / map.getContainer().clientHeight);
    gl.uniform1f(u.k, k);
    gl.uniform1f(u.top, top);
    gl.uniform1f(u.max, this.max);
    gl.uniform1i(u.count, circles.length);
    gl.uniform1i(u.selected, this.selected);
    gl.uniform1i(u.heat, this.heat);
    gl.uniform4fv(u.circles, this.#data.subarray(0, circles.length * 4));
    gl.uniform4fv(u.ramp, RAMP.flatMap(s => [...s.rgb.map(v => v / 255), s.alpha]));
    gl.disable(gl.DEPTH_TEST);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
