// The Dice die in real 3D, with the graphics chip: a glossy black die with rounded edges and white dots,
// that you can turn with the pointer, and that opens. The lid lifts and two sides swing out on hinges,
// and inside is a machine: nine geared plates turning on a shaft, one for each layer of DiceOS.
//
// The same die as die3d.js draws as pixel art (the same sides: 1 on the left, 2 on top, 3 on the right
// when it rests), drawn here smooth and live. Used by the DiceOS page on the website, and by
// "This Dice" in Settings on DiceOS.
//
//   const die = DiceGL.create(canvas, { transparent: true });
//   die.set({ open: 1, expand: 0.5 });  // open: 0 closed, 1 open; expand: the plates spread apart
//   die.set({ active: 3, zoom: 1.2 });    // light up one plate (-1: none); bigger or smaller
//   die.plate(i)                          // where plate i is: { y, r } (in the die's units)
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
  // sector you can see into. Inside is the machine: nine geared plates on a shaft, one for each layer of
  // DiceOS (the computer at the bottom, Dice Cloud on top), turning, between brass pillars and bridges.
  const FRAG = `precision highp float;
uniform vec2 uRes; uniform mat3 uM; uniform float uOpen; uniform float uExpand; uniform float uT; uniform float uDist; uniform float uFov;
uniform float uActive; uniform float uPaper; uniform vec2 uShift;
const float CUT = .86;
float sdRB(vec3 p, vec3 b, float r){ vec3 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.) - r; }
float sdCyl(vec3 p, float r, float h){ vec2 d = abs(vec2(length(p.xz), p.y)) - vec2(r, h); return min(max(d.x, d.y), 0.) + length(max(d, 0.)); }
float box2(vec2 p, vec2 b){ vec2 d = abs(p) - b; return length(max(d, 0.)) + min(max(d.x, d.y), 0.); }
vec2 r2(vec2 v, float a){ float c = cos(a), s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }
// how far open: the lid first, then the two front sides
float lidA(){ return 1.95 * smoothstep(0., .55, uOpen); }
float doorA(){ return 1.6 * smoothstep(.15, 1., uOpen); }
// where a point on each moving piece was before it moved
vec3 inLid(vec3 p){ vec2 q = r2(p.yz - vec2(.9), -lidA()) + vec2(.9); return vec3(p.x, q.x, q.y); }
vec3 inDoorX(vec3 p){ vec2 q = r2(p.zx - vec2(.9), doorA()) + vec2(.9); return vec3(q.y, p.y, q.x); }
vec3 inDoorZ(vec3 p){ vec2 q = r2(p.zx + vec2(.9), -doorA()) - vec2(.9); return vec3(q.y, p.y, q.x); }
float hollow(vec3 p){ return max(sdRB(p, vec3(1.), .3), -sdRB(p, vec3(.87), .2)); }
// the part of the walls whose outside faces n (split along the die's diagonals)
float wedge(vec3 p, vec2 n){ vec2 t = vec2(-n.y, n.x); float a = dot(p.xz, n), b = dot(p.xz, t); return max(b - a, -b - a) * .7071; }
vec2 shell(vec3 p){
  float g = .005;
  float band = max(p.y - CUT, -CUT - p.y);
  float back = min(wedge(p, vec2(0., 1.)), wedge(p, vec2(-1., 0.)));
  vec2 res = vec2(max(hollow(p), min(p.y + CUT + g, max(band, back) + g)), 1.);
  vec3 q = inDoorX(p);
  float d = max(hollow(q), max(max(q.y - CUT, -CUT - q.y), wedge(q, vec2(1., 0.))) + g);
  if (d < res.x) res = vec2(d, 2.);
  q = inDoorZ(p);
  d = max(hollow(q), max(max(q.y - CUT, -CUT - q.y), wedge(q, vec2(0., -1.))) + g);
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
// a gear: radius R, N teeth, half as thick as h, turned by a (q from its middle)
float gear(vec3 q, float R, float N, float h, float a){
  q.zx = r2(q.zx, a);
  float rr = length(q.xz), an = atan(q.z, q.x), sec = 6.2831853 / N;
  float a2 = mod(an + .5 * sec, sec) - .5 * sec;
  float tooth = max(box2(vec2(rr * cos(a2) - R - .008, rr * sin(a2)), vec2(.011, .25 * sec * R)), abs(q.y) - h * .8);
  return min(max(sdCyl(q, R, h), .03 - rr), tooth);
}
// the machine: nine plates, geared round the edge, with windows cut in them
float spacing(){ return mix(.152, .33, uExpand); }
float plateR(float i){ return .64 + .07 * sin(i * 2.3 + .4); }
float plateTurn(float i){ return uT * (mod(i, 2.) < .5 ? 1. : -1.) * (.22 + .05 * i); }
vec2 plate(vec3 p, float i){
  vec3 q = p - vec3(0., (i - 4.) * spacing(), 0.);
  float R = plateR(i);
  q.zx = r2(q.zx, plateTurn(i));
  float rr = length(q.xz), an = atan(q.z, q.x);
  float d = sdCyl(q, R, .02);
  float N = floor(R * 70.), sec = 6.2831853 / N;
  float a2 = mod(an + .5 * sec, sec) - .5 * sec;
  d = min(d, max(box2(vec2(rr * cos(a2) - R - .012, rr * sin(a2)), vec2(.016, .27 * sec * R)), abs(q.y) - .016));
  float hs = 6.2831853 / 5.;
  float ha = mod(an + .5 * hs, hs) - .5 * hs;
  d = max(d, -(box2(vec2(rr * cos(ha) - R * .56, rr * sin(ha)), vec2(R * .17, R * .15)) - .03));
  d = min(d, sdCyl(q, .075, .04));
  // little chips between the windows
  float ca = mod(an + hs, hs) - .5 * hs;
  float chip = sdRB(vec3(rr * cos(ca) - R * .64, q.y - .032, rr * sin(ca)), vec3(.05, .013, .04), .006);
  d = min(d, chip);
  // and on top, a brass gear train: a sun gear round the shaft, and three planets round it
  vec3 g = q - vec3(0., .034, 0.);
  float gears = gear(g, .125, 14., .011, plateTurn(i) * .6);
  float s3 = 6.2831853 / 3.;
  float pa = mod(an + .5 * s3, s3) - .5 * s3;
  gears = min(gears, gear(vec3(rr * cos(pa) - .245, g.y, rr * sin(pa)), .082, 10., .011, -plateTurn(i) * 2.4 - uT * 1.1));
  return gears < d ? vec2(gears, 5.) : vec2(d, 10. + i);
}
vec2 machine(vec3 p){
  float sp = spacing(), top = 4. * sp + .07, rr = length(p.xz);
  float bound = max(rr - .84, abs(p.y) - top - .05);
  if (bound > .04) return vec2(bound, 0.);
  float k = clamp(floor(p.y / sp + 4.), 0., 7.);
  vec2 a = plate(p, k), b = plate(p, k + 1.);
  vec2 res = a.x < b.x ? a : b;
  if (sp - .05 < res.x) res = vec2(sp - .05, 0.);
  float shaft = sdCyl(p, .045, top + .03);
  if (shaft < res.x) res = vec2(shaft, 4.);
  float s3 = 6.2831853 / 3.;
  float a3 = mod(atan(p.z, p.x) + .5 * s3 + .45, s3) - .5 * s3;
  float pillar = max(length(vec2(rr * cos(a3) - .79, rr * sin(a3))) - .022, abs(p.y) - top - .02);
  float bridge = max(box2(vec2(rr * cos(a3) - .42, rr * sin(a3)), vec2(.37, .024)), abs(abs(p.y) - top) - .017);
  float brass = min(pillar, bridge);
  if (brass < res.x) res = vec2(brass, 5.);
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
  float bound = 1.8 + uOpen * 1.35 + uExpand * .4;
  float bb = dot(ro, rd), cc = dot(ro, ro) - bound * bound, h = bb * bb - cc;
  if (h < 0.) { gl_FragColor = vec4(0.); return; }
  float t = max(0., -bb - sqrt(h)), tEnd = -bb + sqrt(h);
  vec3 p; vec2 hit = vec2(1e5, 0.); bool found = false;
  float pix = uFov * 2. / uRes.y, edge = 1e5;
  for (int i = 0; i < 120; i++) {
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
  } else if (id < 4.5) {
    col = E * vec3(.92, .93, .95) * .85 + sp;                       // chrome: the shaft and the pins
  } else if (id < 5.5) {
    vec3 brass = vec3(.74, .52, .2);
    col = brass * (.06 + .22 * dif) + brass * brass * E * 1.25 + vec3(1., .92, .75) * sp * .9;   // polished brass: pillars, bridges, the gear trains
  } else {
    float i = id - 10.;
    vec3 q = p - vec3(0., (i - 4.) * spacing(), 0.);
    float rr = length(q.xz), R = plateR(i);
    float lit = 1. - step(.5, abs(i - uActive)) ;
    vec3 c = layerC(i);
    if (q.y > .021 && rr > R * .4 && rr < R * .85) {
      col = vec3(.03) * (.4 + .6 * dif) + F * E * .4 + sp * .4;   // a chip, with a light on it
      vec2 qq = r2(q.zx, plateTurn(i));
      float hs = 6.2831853 / 5., an = atan(qq.x, qq.y);
      float ca = mod(an + hs, hs) - .5 * hs;
      vec2 lc = vec2(rr * cos(ca) - R * .64 - .022, rr * sin(ca));
      float led = 1. - smoothstep(.009, .013, max(abs(lc.x), abs(lc.y)));
      col += c * led * (1.1 + .9 * sin(uT * 5. + i * 1.7));
    } else if (rr > R - .006) {
      col = c * (.35 + .65 * dif) * .85 + c * E * .3 + sp * .7;   // the rim, anodised in its layer's colour
      col += c * lit * .45;
    } else {
      float lathe = .88 + .12 * sin(rr * 420.);                     // machined rings
      vec3 al = vec3(.6, .61, .63) * lathe;
      col = al * (.16 + .45 * dif) + al * E * .3 + sp * .5;         // brushed aluminium
      col = mix(col, col * (.7 + .5 * c), .25 + .35 * lit);
    }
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
    // the machine's plates (as the shader has them): where plate i is, in the die's units
    die.plate = (i) => ({ y: (i - 4) * (0.152 + (0.33 - 0.152) * Math.max(0, Math.min(1, die.expand))), r: 0.64 + 0.07 * Math.sin(i * 2.3 + 0.4) });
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
