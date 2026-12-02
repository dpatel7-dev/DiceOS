// The Dice die in real 3D, with the graphics chip: a glossy black die with rounded edges and white dots,
// that you can turn with the pointer, and that opens. The lid lifts and two sides swing out on hinges,
// and inside is everything DiceOS is made of, as the things themselves, wired up to its helper.
//
// The same die as die3d.js draws as pixel art (the same sides: 1 on the left, 2 on top, 3 on the right
// when it rests), drawn here smooth and live. Used by the DiceOS page on the website, and by
// "This Dice" in Settings on DiceOS.
//
//   const die = DiceGL.create(canvas, { transparent: true });
//   die.set({ open: 1, expand: 0.5 });  // open: 0 closed, 1 open; expand: what's inside rises up into a tower
//   die.set({ active: 3, zoom: 1.2 });    // light up one part (-1: none); bigger or smaller
//   die.part(i, side)                     // where layer i of DiceOS is, inside (in the die's units)
//   die.drag(dx, dy); die.release();    // turning it by hand (it keeps spinning, slowing down)
//   die.frame(now);                     // draw (call from requestAnimationFrame)
// DiceGL.create returns null when there's no WebGL (the caller shows something else).
(function (root) {
  'use strict';

  // ---- turns, as quaternions [x, y, z, w] ---------------------------------------------------------------
  const Q = {
    mul: (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
      a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]],
    axis: (ax, angle) => { const l = Math.hypot(ax[0], ax[1], ax[2]) || 1, s = Math.sin(angle / 2); return [ax[0] / l * s, ax[1] / l * s, ax[2] / l * s, Math.cos(angle / 2)]; },
    norm: (q) => { const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1; return q.map((v) => v / l); },
    slerp(a, b, t) {
      let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
      if (d < 0) { b = b.map((v) => -v); d = -d; }
      if (d > 0.9995) return Q.norm(a.map((v, i) => v + (b[i] - v) * t));
      const th = Math.acos(d), s = Math.sin(th);
      return a.map((v, i) => (v * Math.sin((1 - t) * th) + b[i] * Math.sin(t * th)) / s);
    },
    // columns: where the die's x, y and z point in the world
    toCols(q) {
      const [x, y, z, w] = q;
      return [[1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w)],
        [2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w)],
        [2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)]];
    },
    fromCols(c) {
      const m00 = c[0][0], m11 = c[1][1], m22 = c[2][2], tr = m00 + m11 + m22;
      let q;
      if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; q = [(c[1][2] - c[2][1]) / s, (c[2][0] - c[0][2]) / s, (c[0][1] - c[1][0]) / s, 0.25 * s]; }
      else if (m00 > m11 && m00 > m22) { const s = Math.sqrt(1 + m00 - m11 - m22) * 2; q = [0.25 * s, (c[1][0] + c[0][1]) / s, (c[2][0] + c[0][2]) / s, (c[1][2] - c[2][1]) / s]; }
      else if (m11 > m22) { const s = Math.sqrt(1 + m11 - m00 - m22) * 2; q = [(c[1][0] + c[0][1]) / s, 0.25 * s, (c[2][1] + c[1][2]) / s, (c[2][0] - c[0][2]) / s]; }
      else { const s = Math.sqrt(1 + m22 - m00 - m11) * 2; q = [(c[2][0] + c[0][2]) / s, (c[2][1] + c[1][2]) / s, 0.25 * s, (c[0][1] - c[1][0]) / s]; }
      return Q.norm(q);
    },
  };
  // the resting pose: the logo's view (from 30 degrees up, a corner at you): 1 on the left, 2 on top, 3 on the right
  const REST = (function () {
    const c = Math.SQRT1_2, s = 0.5, k = Math.sqrt(3) / 2;
    const left = [-c, -s * c, k * c], top = [0, k, s];
    const z = [left[1] * top[2] - left[2] * top[1], left[2] * top[0] - left[0] * top[2], left[0] * top[1] - left[1] * top[0]];
    return Q.fromCols([left, top, z]);
  })();

  const VERT = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';
  // Ray marching: each pixel follows its ray until it meets something, then lights what it met.
  // Closed, it's one box with rounded edges. Opening, it's a cabinet: the lid lifts on a hinge along its
  // back edge, and the two front sides swing out on hinges at their back edges, so the die opens into a
  // sector you can see into. Inside is everything DiceOS is made of (see machine() below).
  const FRAG = `precision highp float;
uniform vec2 uRes; uniform mat3 uM; uniform float uOpen; uniform float uExpand; uniform float uT; uniform float uDist; uniform float uFov;
uniform float uActive; uniform float uPaper; uniform vec2 uShift;
const float CUT = .86;
float sdRB(vec3 p, vec3 b, float r){ vec3 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.) - r; }
float sdCyl(vec3 p, float r, float h){ vec2 d = abs(vec2(length(p.xz), p.y)) - vec2(r, h); return min(max(d.x, d.y), 0.) + length(max(d, 0.)); }
float box2(vec2 p, vec2 b){ vec2 d = abs(p) - b; return length(max(d, 0.)) + min(max(d.x, d.y), 0.); }
vec2 r2(vec2 v, float a){ float c = cos(a), s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }
// how far open: the lid first, then the two front sides
float lidA(){ return 1.95 * smoothstep(0., .55, uOpen) + .95 * uExpand; }   // (spread out, it lies back flat)
float doorA(){ return 1.6 * smoothstep(.15, 1., uOpen); }
// where a point on each moving piece was before it moved
vec3 inLid(vec3 p){ vec2 q = r2(p.yz - vec2(.9), -lidA()) + vec2(.9); return vec3(p.x, q.x, q.y); }
vec3 inDoorX(vec3 p){ vec2 q = r2(p.zx - vec2(.9), doorA()) + vec2(.9); return vec3(q.y, p.y, q.x); }
vec3 inDoorZ(vec3 p){ vec2 q = r2(p.zx + vec2(.9), -doorA()) - vec2(.9); return vec3(q.y, p.y, q.x); }
float hollow(vec3 p){ return max(sdRB(p, vec3(1.), .3), -sdRB(p, vec3(.87), .2)); }
// (a side on its own has no floor or ceiling inside it, or rays would skim a floor that isn't there)
float walls(vec3 p){ return max(sdRB(p, vec3(1.), .3), -sdRB(p, vec3(.87, 3., .87), .2)); }
// the part of the walls whose outside faces n (split along the die's diagonals)
float wedge(vec3 p, vec2 n){ vec2 t = vec2(-n.y, n.x); float a = dot(p.xz, n), b = dot(p.xz, t); return max(b - a, -b - a) * .7071; }
vec2 shell(vec3 p){
  float g = .005;
  float band = max(p.y - CUT, -CUT - p.y);
  float back = min(wedge(p, vec2(0., 1.)), wedge(p, vec2(-1., 0.)));
  vec2 res = vec2(max(hollow(p), min(p.y + CUT + g, max(band, back) + g)), 1.);
  vec3 q = inDoorX(p);
  float d = max(walls(q), max(max(q.y - CUT, -CUT - q.y), wedge(q, vec2(1., 0.))) + g);
  if (d < res.x) res = vec2(d, 2.);
  q = inDoorZ(p);
  d = max(walls(q), max(max(q.y - CUT, -CUT - q.y), wedge(q, vec2(0., -1.))) + g);
  if (d < res.x) res = vec2(d, 3.);
  q = inLid(p);
  d = max(hollow(q), CUT - q.y + g);
  if (d < res.x) res = vec2(d, 7.);
  // the hinges' pins
  float pin = max(min(length(p.xz - vec2(.9)), length(p.xz + vec2(.9))) - .034, abs(p.y) - .72);
  pin = min(pin, max(length(p.yz - vec2(.9)) - .03, abs(p.x) - .62));
  if (pin < res.x) res = vec2(pin, 4.);
  return res;
}
// ---- inside: everything DiceOS is made of, as the things themselves ----
// At the bottom, the computer (a little circuit board). Up the middle, diced, DiceOS's helper: a column
// with a cable out to each of the rest, which wind round it on the way up: Linux (an engine block with
// fins), the screen, DiceWeb (windows), Shield, Deuce (an orb in two rings), DiceLink (a laptop, and its
// signal) and Dice Cloud on top. Opened up further, they spread out round the column.
const vec3 FR = vec3(.7071, 0., -.7071), RT = vec3(-.7071, 0., -.7071);   // towards you, and to your right
float sdCap(vec3 p, vec3 a, vec3 b, float r){ vec3 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0., 1.); return length(pa - ba * h) - r; }
float sdTorus(vec3 p, float R, float r){ return length(vec2(length(p.xz) - R, p.y)) - r; }
float smin(float a, float b, float k){ float h = clamp(.5 + .5 * (b - a) / k, 0., 1.); return mix(b, a, h) - k * h * (1. - h); }
float itemScale(){ return mix(1., 2., uExpand); }
float baseY(){ return -.74; }
vec3 itemPos(float k){
  // (opened further, they rise right up out of the box into a tower, still round the column)
  float th = radians(-25. + k * 51.43 - 12. * uExpand), r = mix(.5, .72, uExpand);
  return vec3(cos(th) * r, mix(-.5 + k * .18, 1. + k * .36, uExpand), sin(th) * r);
}
// which layer of DiceOS each thing round the column is (the computer is 0, diced 2)
float itemLayer(float k){ return k < .5 ? 1. : k + 2.; }
float shield2(vec2 q){
  float ves = max(length(q - vec2(-.1, .02)) - .21, length(q - vec2(.1, .02)) - .21);
  return min(max(ves, q.y - .1), box2(q - vec2(0., .05), vec2(.105, .055)));
}
// one of the things, in its own space (x: to your right, y: up, z: towards you), about .2 across
vec2 item(vec3 q, float k){
  if (k < .5) {        // Linux: the engine, with cooling fins
    float d = sdRB(q, vec3(.13, .055, .1), .02);
    vec3 f = q - vec3(0., .085, 0.); f.x = mod(f.x + .0175, .035) - .0175;
    d = min(d, max(box2(f.xy, vec2(.006, .035)), max(abs(q.x) - .12, abs(q.z) - .085)));
    return vec2(d, 41.);
  }
  if (k < 1.5) {       // the screen, on a little stand
    float d = sdRB(q, vec3(.17, .105, .012), .012);
    vec2 st = vec2(min(sdCap(q, vec3(0., -.1, -.01), vec3(0., -.15, -.03), .012), sdRB(q - vec3(0., -.16, -.03), vec3(.06, .006, .04), .004)), 42.);
    vec2 face = vec2(max(sdRB(q - vec3(0., 0., .004), vec3(.155, .09, .01), .008), -q.z + .006), 52.);
    vec2 r = vec2(d, 42.);
    if (face.x < r.x + .002 && q.z > .004) r = face;
    return st.x < r.x ? st : r;
  }
  if (k < 2.5) {       // DiceWeb: three windows, one in front of the other
    vec2 r = vec2(1e5, 43.);
    for (int i = 0; i < 3; i++) {
      float f = float(i) - 1.;
      float d = sdRB(q - vec3(f * .045, -f * .035, f * .03), vec3(.11, .075, .005), .006);
      if (d < r.x) r = vec2(d, 43. + .1 * float(i));
    }
    return r;
  }
  if (k < 3.5) {       // Shield
    float d = max(shield2(q.xy), abs(q.z) - .022) - .006;
    return vec2(d, 44.);
  }
  if (k < 4.5) {       // Deuce: an orb, and two rings round it, turning
    float d = length(q) - .075;
    vec3 a = q; a.xy = r2(a.xy, .6); a.xz = r2(a.xz, uT * .9);
    vec3 b = q; b.yz = r2(b.yz, 1.1); b.xy = r2(b.xy, -uT * .7);
    float rings = min(sdTorus(a, .125, .006), sdTorus(b, .108, .006));
    return rings < d ? vec2(rings, 55.) : vec2(d, 45.);
  }
  if (k < 5.5) {       // DiceLink: a laptop, and its signal going out
    vec3 lb = q - vec3(0., -.06, .02);
    float base = sdRB(lb, vec3(.105, .006, .07), .004);
    vec3 ls = q - vec3(0., -.054, -.05); ls.yz = r2(ls.yz, -.25);
    float scr = sdRB(ls - vec3(0., .065, 0.), vec3(.105, .065, .004), .004);
    vec2 r = base < scr ? vec2(base, 46.) : vec2(scr, ls.z > .002 ? 56. : 46.);
    float w = fract(uT * .5);
    for (int i = 0; i < 3; i++) {
      float rad = .05 + .045 * (float(i) + w);
      vec3 sq = q - vec3(0., .1, -.03);
      float arc = max(length(vec2(length(sq.xy) - rad, sq.z)) - .006, -sq.y + .01);
      arc = max(arc, abs(sq.x) - rad * .8);
      if (arc < r.x) r = vec2(arc, 66.);
    }
    return r;
  }
  // Dice Cloud
  float d = length(q - vec3(-.08, 0., 0.)) - .062;
  d = smin(d, length(q - vec3(0., .035, 0.)) - .082, .04);
  d = smin(d, length(q - vec3(.085, -.005, 0.)) - .06, .04);
  d = smin(d, length(q - vec3(.01, -.02, .03)) - .07, .04);
  d = max(d, -q.y - .05);
  return vec2(d, 47.);
}
// the computer at the bottom: a little circuit board, with chips, pins and ports
vec2 baseBoard(vec3 p){
  float pcb = sdRB(p, vec3(.68, .02, .68), .03);
  vec2 r = vec2(pcb, 60.);
  float chips = sdRB(p - vec3(.32, .04, .16), vec3(.13, .02, .13), .01);
  chips = min(chips, sdRB(p - vec3(.3, .035, -.22), vec3(.11, .015, .08), .008));
  chips = min(chips, sdRB(p - vec3(-.28, .035, .3), vec3(.09, .015, .09), .008));
  if (chips < r.x) r = vec2(chips, 61.);
  vec3 g = p - vec3(-.2, .07, -.58); g.x = mod(g.x + .025, .05) - .025;   // a row of pins
  float pins = max(max(box2(g.xz, vec2(.009)), abs(g.y) - .05), abs(p.x + .2) - .4);
  float hdr = sdRB(p - vec3(-.2, .035, -.58), vec3(.41, .015, .03), .004);
  if (hdr < r.x) r = vec2(hdr, 61.);
  if (pins < r.x) r = vec2(pins, 63.);
  float ports = sdRB(p - vec3(.58, .1, .38), vec3(.13, .08, .1), .01);
  ports = min(ports, sdRB(p - vec3(.58, .1, .08), vec3(.13, .08, .1), .01));
  ports = min(ports, sdRB(p - vec3(-.4, .05, .62), vec3(.06, .03, .06), .008));
  if (ports < r.x) r = vec2(ports, 62.);
  return r;
}
vec2 machine(vec3 p){
  float rr = length(p.xz), top = mix(.66, 3.4, uExpand), bot = baseY();
  float bound = max(rr - mix(.86, 1.2, uExpand), max(p.y - top - .3, bot - .08 - p.y));
  if (bound > .04) return vec2(bound, 0.);
  vec2 res = baseBoard(p - vec3(0., bot, 0.));
  // diced: the column up the middle, with a collar and a light at each floor
  float col = sdCyl(p - vec3(0., (top + bot) * .5, 0.), .045, (top - bot) * .5);
  if (col < res.x) res = vec2(col, 64.);
  float s = itemScale();
  for (int i = 0; i < 7; i++) {
    float k = float(i);
    vec3 c = itemPos(k), q = p - c;
    float collar = sdCyl(p - vec3(0., c.y, 0.), .07, .014);
    if (collar < res.x) res = vec2(collar, 65.);
    // its cable, from the column out to it
    vec3 dir = normalize(vec3(c.x, 0., c.z));
    float cab = sdCap(p, vec3(0., c.y, 0.) + dir * .06, c - dir * .1 * s, .011);
    if (cab < res.x) res = vec2(cab, 70. + k);
    float bs = length(q) - .24 * s;
    if (bs > .04) { if (bs < res.x) res = vec2(bs, 0.); continue; }
    vec3 lq = vec3(dot(q, RT), q.y, dot(q, FR)) / s;
    vec2 o = item(lq, k);
    o.x *= s;
    if (o.x < res.x) res = o;
  }
  return res;
}
vec2 map(vec3 p){
  if (uOpen < .001) return vec2(sdRB(p, vec3(1.), .3), 1.);
  vec2 res = shell(p), m = machine(p);
  return m.x < res.x ? m : res;
}
vec3 normalAt(vec3 p){
  const vec2 k = vec2(1., -1.);
  float e = .0012;
  return normalize(k.xyy * map(p + k.xyy * e).x + k.yyx * map(p + k.yyx * e).x + k.yxy * map(p + k.yxy * e).x + k.xxx * map(p + k.xxx * e).x);
}
// the dots: which side (opposite sides add up to 7), and where on it
float pipAt(vec2 uv, int n){
  float r = .2, m = 1e5;
  vec2 a = vec2(-.54, -.54), b = vec2(.54, .54), c = vec2(-.54, .54), d = vec2(.54, -.54), o = vec2(0.), l = vec2(-.54, 0.), rr = vec2(.54, 0.);
  if (n == 1 || n == 5) m = min(m, length(uv - o));
  if (n == 2 || n == 4 || n == 5 || n == 6) { m = min(m, length(uv - a)); m = min(m, length(uv - b)); }
  if (n == 4 || n == 5 || n == 6) { m = min(m, length(uv - c)); m = min(m, length(uv - d)); }
  if (n == 6) { m = min(m, length(uv - l)); m = min(m, length(uv - rr)); }
  if (n == 3) m = min(min(length(uv - c), length(uv - d)), length(uv - o));
  return 1. - smoothstep(r - .01, r + .004, m);
}
float pips(vec3 q){
  vec3 a = abs(q);
  int face; vec2 uv; float out_;
  if (a.x >= a.y && a.x >= a.z) { face = q.x > 0. ? 1 : 6; uv = q.yz; out_ = a.x; }
  else if (a.y >= a.z) { face = q.y > 0. ? 2 : 5; uv = q.xz; out_ = a.y; }
  else { face = q.z > 0. ? 4 : 3; uv = q.xy; out_ = a.z; }
  if (out_ < .985 || max(abs(uv.x), abs(uv.y)) > .78) return 0.;
  return pipAt(uv, face);
}
// the colour of each layer, from the computer up
vec3 layerC(float i){
  vec3 c = vec3(.94, .42, .12);
  if (i > .5) c = vec3(.9, .33, .29); if (i > 1.5) c = vec3(.96, .74, .14); if (i > 2.5) c = vec3(.45, .76, .3); if (i > 3.5) c = vec3(.1, .7, .64);
  if (i > 4.5) c = vec3(.18, .55, .88); if (i > 5.5) c = vec3(.27, .42, .9); if (i > 6.5) c = vec3(.68, .45, .9); if (i > 7.5) c = vec3(.96, .38, .45);
  return c;
}
float lit(float layer){ return 1. - step(.5, abs(layer - uActive)); }
// a bright studio round it: paper all round, a big soft light above, a strip on the right
vec3 env(vec3 r){
  vec3 lo = mix(vec3(.03, .03, .04), vec3(.42, .41, .39), uPaper), hi = mix(vec3(.16, .17, .2), vec3(.98, .975, .96), uPaper);
  vec3 c = mix(lo, hi, smoothstep(-.6, .7, r.y));
  float box = smoothstep(.45, .85, r.y) * smoothstep(1.05, .3, abs(r.x + .2));
  float side = smoothstep(.55, .95, r.x) * smoothstep(-.35, .45, r.y);
  return c + vec3(1.) * (box * .9 + side * .5);
}
float shadow(vec3 ro, vec3 rd){
  float res = 1., t = .02;
  for (int i = 0; i < 22; i++) {
    float h = map(ro + rd * t).x;
    res = min(res, 9. * h / t);
    t += clamp(h, .01, .12);
    if (res < .02 || t > 2.5) break;
  }
  return clamp(res, 0., 1.);
}
void main(){
  vec2 frag = gl_FragCoord.xy - uShift;
  vec2 uv = (frag - .5 * uRes) / uRes.y * 2.;
  vec3 ro = vec3(0., 0., uDist);
  vec3 rd = normalize(vec3(uv * uFov, -1.));
  float bound = 1.8 + uOpen * 1.35 + uExpand * 1.25;
  float bb = dot(ro, rd), cc = dot(ro, ro) - bound * bound, h = bb * bb - cc;
  if (h < 0.) { gl_FragColor = vec4(0.); return; }
  float t = max(0., -bb - sqrt(h)), tEnd = -bb + sqrt(h);
  vec3 p; vec2 hit = vec2(1e5, 0.); bool found = false;
  float pix = uFov * 2. / uRes.y, edge = 1e5;
  for (int i = 0; i < 200; i++) {
    p = uM * (ro + rd * t);
    hit = map(p);
    edge = min(edge, hit.x / (t * pix));
    if (hit.x < .0005 * t) { found = true; break; }
    t += hit.x * .92;
    if (t > tEnd) break;
  }
  if (!found) {
    float a = clamp(1. - edge, 0., 1.) * .85;
    gl_FragColor = vec4(vec3(.05) * a, a);
    return;
  }
  vec3 nl = normalAt(p);
  vec3 n = nl * uM, v = -rd;
  vec3 L = normalize(vec3(-.5, .85, .55)), H = normalize(L + v);
  vec3 Ld = L * uM;                          // the light, in the die's own space (for shadows)
  float dif = max(dot(n, L), 0.), ndv = max(dot(n, v), 0.);
  float sp = pow(max(dot(n, H), 0.), 120.);
  float F = .04 + .96 * pow(1. - ndv, 5.);
  vec3 r = reflect(rd, n), E = env(r);
  float ao = 0.;
  for (int i = 1; i <= 5; i++) { float s = .035 * float(i); ao += (s - map(p + nl * s).x) / float(i); }
  ao = clamp(1. - ao * 1.8, .25, 1.);
  float id = hit.y;
  vec3 col;
  if (id < 3.5 || (id > 6.5 && id < 7.5)) {
    // the die's shell: glossy black outside, with the dots; graphite inside, ribbed
    vec3 q = id > 6.5 ? inLid(p) : id > 2.5 ? inDoorZ(p) : id > 1.5 ? inDoorX(p) : p;
    bool outside = uOpen < .001 || abs(sdRB(q, vec3(1.), .3)) < .006;
    if (outside) {
      float Fb = .012 + .988 * pow(1. - ndv, 5.);                  // (glossy black: a mirror only at a glance)
      col = vec3(.004, .004, .005) * (.3 + .7 * dif) + Fb * E * .9 + vec3(1.) * sp * .9;
      float pip = pips(q);
      col = mix(col, vec3(.92, .92, .93) * (.6 + .4 * dif) + E * .06 + sp * .3, pip);
    } else {
      vec3 aq = abs(q);
      vec2 w = aq.x > aq.y && aq.x > aq.z ? q.yz : aq.y > aq.z ? q.xz : q.xy;
      float rib = smoothstep(.43, .5, abs(fract(w.x * 9.) - .5)) + smoothstep(.43, .5, abs(fract(w.y * 9.) - .5));
      col = vec3(.075, .077, .085) * (.45 + .55 * dif) * (1. - .35 * min(rib, 1.)) + F * E * .25 + sp * .25;
    }
  } else if (id < 4.5 || (id > 63.5 && id < 64.5) || (id > 54.5 && id < 55.5)) {
    col = E * vec3(.92, .93, .95) * .85 + sp;                       // chrome: the hinges' pins, diced's column, Deuce's rings
    if (id > 63.5 && id < 64.5) col *= 1. + .5 * lit(2.);
  } else if (id > 69.5) {
    // a cable, with light running along it, out from diced to the thing it serves
    float k = id - 70.;
    vec3 c = itemPos(k), dir = normalize(vec3(c.x, 0., c.z));
    float t = dot(p - vec3(0., c.y, 0.), dir) / max(.01, length(c.xz));
    vec3 lc = layerC(itemLayer(k));
    col = vec3(.03) * (.4 + .6 * dif) + F * E * .3 + sp * .3;
    col += lc * smoothstep(.75, 1., fract(t * 2.5 - uT * 1.2)) * (1.2 + 1.5 * lit(itemLayer(k)));
  } else if (id > 64.5 && id < 65.5) {
    vec3 y = layerC(2.);                                               // diced's collars, in its colour
    col = y * (.3 + .6 * dif) + y * E * .3 + sp * .7 + y * .4 * lit(2.);
  } else if (id > 59.5 && id < 63.5) {
    // the computer at the bottom: a little circuit board
    vec3 q = p - vec3(0., baseY(), 0.);
    if (id < 60.5) {
      vec3 g = vec3(.04, .3, .17);
      float tr = smoothstep(.006, .002, abs(fract(q.z * 14. + step(.0, q.x) * .5) - .5) / 14.) * step(abs(q.x), .6) * step(.03, abs(q.x - .1));
      float silk = smoothstep(.004, .0, abs(max(abs(q.x - .32), abs(q.z - .16)) - .16));
      g = mix(g, vec3(.12, .45, .26), tr * .6);
      g = mix(g, vec3(.9), silk);
      col = g * (.35 + .65 * dif) + F * E * .25 + sp * .4;
    } else if (id < 61.5) col = vec3(.035) * (.4 + .6 * dif) + F * E * .3 + sp * .4;
    else if (id < 62.5) col = vec3(.75, .76, .78) * (.25 + .4 * dif) + vec3(.7) * E * .4 + sp * .8;
    else col = vec3(.85, .64, .26) * (.2 + .3 * dif) + vec3(.85, .64, .26) * E * .6 + sp * .9;
    col += layerC(0.) * .25 * lit(0.);
  } else {
    // one of the things round the column
    float k = id < 49.5 ? floor(id - 41. + .001) : id < 59.5 ? floor(id - 51. + .001) : 5.;
    if (id > 65.5) k = 5.;
    float L0 = itemLayer(k);
    vec3 lc = layerC(L0);
    vec3 c = itemPos(k), q0 = p - c;
    float sc = itemScale();
    vec3 q = vec3(dot(q0, RT), q0.y, dot(q0, FR)) / sc;
    if (id < 41.5) {                     // Linux: dark anodised metal, a line of its colour along the front
      col = vec3(.09, .09, .1) * (.35 + .65 * dif) + F * E * .45 + sp * .7;
      col = mix(col, lc * (.6 + .4 * dif), smoothstep(.006, .002, abs(q.y + .01)) * step(.09, q.z));
    } else if (id < 42.5) {
      col = vec3(.02) * (.4 + .6 * dif) + F * E * .6 + sp * .8;     // the screen's frame
    } else if (id < 43.9) {              // DiceWeb's windows: white, with a coloured bar along the top
      float wi = floor((id - 43.) * 10. + .5);
      vec3 wc = wi < .5 ? vec3(.95, .44, .48) : wi < 1.5 ? vec3(.18, .55, .88) : vec3(.1, .7, .64);
      float f = wi - 1.;
      vec3 wq = q - vec3(f * .045, -f * .035, f * .03);
      col = vec3(.96) * (.5 + .5 * dif) + E * .08 + sp * .4;
      col = mix(col, wc * (.6 + .4 * dif), step(.05, wq.y));
      col = mix(col, vec3(.86, .87, .9), step(abs(wq.y + .005), .006) * step(abs(wq.x), .08) * step(.0, wq.z));
    } else if (id < 44.5) {              // Shield: enamel blue, a lighter middle, a white tick
      float inner = shield2(q.xy * 1.35);
      col = lc * (.3 + .6 * dif) + lc * E * .25 + sp * .8;
      col = mix(col, mix(lc, vec3(1.), .35) * (.4 + .6 * dif), step(inner, 0.) * step(.0, q.z));
      vec2 t = q.xy - vec2(-.01, .0);
      float tick = min(sdCap(vec3(t, 0.), vec3(-.04, .005, 0.), vec3(-.01, -.025, 0.), .011), sdCap(vec3(t, 0.), vec3(-.01, -.025, 0.), vec3(.045, .04, 0.), .011));
      col = mix(col, vec3(1.), step(tick, 0.) * step(.0, q.z));
    } else if (id < 45.5) {              // Deuce's orb: glass, lit from inside
      float glow = pow(1. - ndv, 2.);
      col = mix(lc * .25, lc * 1.2 + .25, glow) + F * E * .5 + sp;
      col += lc * (.3 + .3 * sin(uT * 3.)) * (.6 + lit(L0));
    } else if (id < 46.5) {
      col = vec3(.72, .73, .76) * (.25 + .45 * dif) + vec3(.7) * E * .35 + sp * .7;   // the laptop: aluminium
    } else if (id < 47.5) {              // Dice Cloud: soft white, a little of its colour underneath
      col = mix(vec3(1.), lc, .18 * smoothstep(.05, -.06, q.y)) * (.62 + .38 * dif) + E * .05;
    } else if (id > 51.5 && id < 52.5) { // the screen, on: a little DiceOS desktop
      vec2 u = q.xy / vec2(.155, .09);
      vec3 d = mix(vec3(.45, .66, 1.), vec3(.8, .89, 1.), (1. - u.y) * .5);
      d = mix(d, vec3(.35, .68, .33), step(u.y, -.25 + .08 * sin(u.x * 4.)));
      d = mix(d, vec3(1.), step(.8, u.y) * .7);
      float dock = step(abs(u.y + .8), .09) * step(abs(u.x), .45);
      vec3 dc = layerC(floor((u.x + .45) / .9 * 6.) + 2.);
      d = mix(d, mix(vec3(1.), dc, step(.3, abs(fract((u.x + .45) / .15) - .5) * -2. + 1.)), dock);
      d = mix(d, vec3(.97), step(abs(u.x + .15), .38) * step(abs(u.y - .2), .32));
      col = d * .95 + F * E * .4 + sp * .5;
    } else if (id > 55.5 && id < 56.5) {
      col = mix(vec3(.18, .12, .3), lc, .55) + F * E * .4 + sp * .5;   // the laptop's screen
    } else {
      col = lc * 1.4 + .15;                                         // DiceLink's signal, going out
    }
    col += lc * .3 * lit(L0);
  }
  if (uOpen > .001 && id > 1.5) col *= .55 + .45 * shadow(p + nl * .01, Ld);
  else if (uOpen > .001) col *= .75 + .25 * shadow(p + nl * .01, Ld);
  col *= ao;
  col = pow(col, vec3(1. / 2.2));
  gl_FragColor = vec4(col, 1.);
}`;

  function create(canvas, opts) {
    opts = opts || {};
    let gl = null;
    try { gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'high-performance' }); } catch (e) { gl = null; }
    if (!gl) return null;
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const prog = gl.createProgram();
    try { gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG)); } catch (e) { if (opts.onError) opts.onError(e); return null; }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'a');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const U = {};
    ['uRes', 'uM', 'uOpen', 'uExpand', 'uT', 'uDist', 'uShift', 'uFov', 'uActive', 'uPaper'].forEach((n) => { U[n] = gl.getUniformLocation(prog, n); });

    const die = {
      q: REST.slice(), spin: [0, 0], open: 0, expand: 0, active: -1, gears: 1, gearT: 0, paper: opts.paper === false ? 0 : 1,
      dist: opts.dist || 5.2, shift: [0, 0], zoom: 1, fov: 0.42,
      // sharp: as many dots as the screen has (up to 2 for each CSS pixel), unless it can't keep up
      quality: Math.min(opts.maxDpr || 2, window.devicePixelRatio || 1), dragging: false, still: !!opts.still, idle: opts.idle !== false,
      extra: [0, 0, 0, 1], slow: 0, lost: false,
    };
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); die.lost = true; });
    let last = 0, frames = [];
    die.set = (o) => Object.assign(die, o);
    // turning it by hand: drag across to turn it round, up and down to tip it
    die.drag = function (dx, dy) {
      const a = Math.hypot(dx, dy);
      if (!a) return;
      const k = 0.0105;
      const turn = Q.axis([dy, dx, 0], a * k);
      die.q = Q.norm(Q.mul(turn, die.q));
      die.spin = [dx * k, dy * k];
      die.dragging = true;
    };
    die.release = () => { die.dragging = false; };
    // where the part of DiceOS for layer i is (0: the computer, 2: diced, the rest round diced's column),
    // in the die's units; side: a direction (in the die's space) to take the point on its edge towards
    die.part = function (i, side) {
      const e = Math.max(0, Math.min(1, die.expand)), lerp = (a, b) => a + (b - a) * e;
      const sd = side || [0, 0, 0], sc = lerp(1, 2);
      if (i === 0) return [sd[0] * 0.62, -0.74, sd[2] * 0.62];
      if (i === 2) return [sd[0] * 0.05, lerp(-0.25, 0.75), sd[2] * 0.05];
      const k = i === 1 ? 0 : i - 2, th = (-25 + k * 51.43 - 12 * e) * Math.PI / 180, r = lerp(0.5, 0.72);
      return [Math.cos(th) * r + sd[0] * 0.17 * sc, lerp(-0.5 + k * 0.18, 1 + k * 0.36), Math.sin(th) * r + sd[2] * 0.17 * sc];
    };
    // where the world's directions point, in the die's own space (for labels beside it)
    die.cols = () => Q.toCols(Q.mul(die.extra, die.q));
    die.rest = REST;
    // where a point on the die is on the screen (CSS pixels, from the canvas's top left)
    die.project = function (pt, inWorld) {
      const w = canvas.clientWidth, h = canvas.clientHeight;
      let x = pt[0], y = pt[1], z = pt[2];
      if (!inWorld) {
        const c = Q.toCols(Q.mul(die.extra, die.q));
        x = c[0][0] * pt[0] + c[1][0] * pt[1] + c[2][0] * pt[2]; y = c[0][1] * pt[0] + c[1][1] * pt[1] + c[2][1] * pt[2]; z = c[0][2] * pt[0] + c[1][2] * pt[1] + c[2][2] * pt[2];
      }
      const f = (h / 2) / ((die.dist - z) * die.fov / die.zoom);
      return [w / 2 + x * f + die.shift[0], h / 2 - y * f + die.shift[1]];
    };
    // how many CSS pixels one unit of the die is, at its middle (the die is 2 units across)
    die.unit = () => (canvas.clientHeight / 2) / (die.dist * die.fov / die.zoom);
    die.frame = function (now) {
      if (die.lost) return;
      const dt = Math.min(0.05, last ? (now - last) / 1000 : 0.016);
      last = now;
      // let go: it keeps turning, slowing down; then it drifts round by itself, slowly
      if (!die.dragging) {
        const sp = Math.hypot(die.spin[0], die.spin[1]);
        if (sp > 0.0004) {
          const turn = Q.axis([die.spin[1], die.spin[0], 0], sp);
          die.q = Q.norm(Q.mul(turn, die.q));
          const f = Math.pow(0.06, dt);
          die.spin = [die.spin[0] * f, die.spin[1] * f];
        } else if (die.idle && !die.still) {
          die.q = Q.norm(Q.mul(Q.axis([0.18, 1, 0.08], dt * 0.32), die.q));
        }
      }
      // size: sharp, unless the computer is falling behind (then a little softer, and smooth)
      const w = canvas.clientWidth, h = canvas.clientHeight;
      frames.push(dt); if (frames.length > 40) frames.shift();
      if (frames.length === 40) {
        const avg = frames.reduce((a, b) => a + b, 0) / 40;
        if (avg > 0.034 && die.quality > 1) { die.quality = Math.max(1, die.quality * 0.85); frames = []; }
      }
      const k = die.quality, W = Math.max(1, Math.round(w * k)), H = Math.max(1, Math.round(h * k));
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
      gl.viewport(0, 0, W, H);
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      const c = Q.toCols(Q.mul(die.extra, die.q));
      // uM turns the world into the die's own space: the inverse of a pure turn is its transpose
      gl.uniformMatrix3fv(U.uM, false, new Float32Array([c[0][0], c[1][0], c[2][0], c[0][1], c[1][1], c[2][1], c[0][2], c[1][2], c[2][2]]));
      gl.uniform2f(U.uRes, W, H);
      die.gearT += dt * die.gears * (die.open > 0.01 ? 1 : 0);
      gl.uniform1f(U.uOpen, Math.max(0, Math.min(1, die.open)));
      gl.uniform1f(U.uExpand, Math.max(0, Math.min(1, die.expand)));
      gl.uniform1f(U.uT, die.gearT);
      gl.uniform1f(U.uActive, die.active);
      gl.uniform1f(U.uPaper, die.paper);
      gl.uniform1f(U.uDist, die.dist);
      gl.uniform1f(U.uFov, die.fov / die.zoom);
      gl.uniform2f(U.uShift, die.shift[0] * k, -die.shift[1] * k);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    return die;
  }

  root.DiceGL = { create, Q, REST };
})(typeof window !== 'undefined' ? window : globalThis);
