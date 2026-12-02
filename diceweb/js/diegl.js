// The Dice die in real 3D, with the graphics chip: a glossy black die with rounded edges and white dots,
// that you can turn with the pointer, and that comes apart. Its six sides lift off, and inside is the
// core, lit in the colours of everything DiceOS is made of.
//
// The same die as die3d.js draws as pixel art (the same sides: 1 on the left, 2 on top, 3 on the right
// when it rests), drawn here smooth and live. Used by the DiceOS page on the website, and by
// "This Dice" in Settings on DiceOS.
//
//   const die = DiceGL.create(canvas, { transparent: true });
//   die.set({ explode: 0.4, zoom: 1.2 }); // 0 closed, 1 wide open; bigger or smaller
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
  // Ray marching: each pixel follows its ray until it meets the die (a box with rounded edges), its six
  // sides (when it's apart) or the core, then lights what it met.
  const FRAG = `precision highp float;
uniform vec2 uRes; uniform mat3 uM; uniform float uE; uniform float uT; uniform float uDist; uniform vec2 uShift; uniform float uCore; uniform float uFov;
const float R = 0.3;
float sdRB(vec3 p, vec3 b, float r){ vec3 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.) - r; }
float gap(){ return uE * 1.35; }
float coreSize(){ return mix(1., .46, smoothstep(0., .3, uE)); }
// one side of the die, lifted off: n is its direction
float slab(vec3 p, vec3 n){
  vec3 c = n * (1. - .09 + gap());
  vec3 q = p - c;
  vec3 b = mix(vec3(.72), vec3(.09), abs(n));
  return sdRB(q, b, .07);
}
vec2 map(vec3 p){
  float s = coreSize();
  float d = sdRB(p, vec3(s), R * s);
  float id = 1.;
  if (uE > .001) {
    float best = 1e5;
    for (int i = 0; i < 6; i++) {
      vec3 n = i == 0 ? vec3(1,0,0) : i == 1 ? vec3(-1,0,0) : i == 2 ? vec3(0,1,0) : i == 3 ? vec3(0,-1,0) : i == 4 ? vec3(0,0,1) : vec3(0,0,-1);
      best = min(best, slab(p, n));
    }
    if (best < d) { d = best; id = 2.; }
  }
  return vec2(d, id);
}
vec3 normalAt(vec3 p){
  vec2 e = vec2(.0015, 0.);
  return normalize(vec3(map(p + e.xyy).x - map(p - e.xyy).x, map(p + e.yxy).x - map(p - e.yxy).x, map(p + e.yyx).x - map(p - e.yyx).x));
}
// the dots: which side (opposite sides add up to 7), and where on it
float pipAt(vec2 uv, int n){
  float r = .2, m = 1e5;
  vec2 a = vec2(-.5, -.5) * 1.08, b = vec2(.5, .5) * 1.08, c = vec2(-.5, .5) * 1.08, d = vec2(.5, -.5) * 1.08, o = vec2(0.), l = vec2(-.5, 0.) * 1.08, rr = vec2(.5, 0.) * 1.08;
  if (n == 1 || n == 3 || n == 5) m = min(m, length(uv - o));
  if (n >= 2) { m = min(m, length(uv - a)); m = min(m, length(uv - b)); }
  if (n >= 4) { m = min(m, length(uv - c)); m = min(m, length(uv - d)); }
  if (n == 6) { m = min(m, length(uv - l)); m = min(m, length(uv - rr)); }
  if (n == 3) { m = min(min(length(uv - c), length(uv - d)), length(uv - o)); }
  return 1. - smoothstep(r - .012, r + .006, m);
}
float pips(vec3 p, vec3 nl, float id){
  vec3 a = abs(p);
  int face; vec2 uv; float along;
  if (a.x >= a.y && a.x >= a.z) { face = p.x > 0. ? 1 : 6; uv = p.yz; along = nl.x * sign(p.x); }
  else if (a.y >= a.z) { face = p.y > 0. ? 2 : 5; uv = p.xz; along = nl.y * sign(p.y); }
  else { face = p.z > 0. ? 4 : 3; uv = p.xy; along = nl.z * sign(p.z); }
  if (id < 1.5 && coreSize() < .99) return 0.;
  if (along < .9 || max(abs(uv.x), abs(uv.y)) > .78) return 0.;
  return pipAt(uv, face);
}
// the colours of DiceOS, in bands up the core: your computer at the bottom, Dice Cloud on top
vec3 band(float y){
  float k = clamp(y * .5 + .5, 0., .999) * 9.;
  int i = int(k);
  vec3 c = vec3(.94, .42, .12);
  if (i == 1) c = vec3(.9, .33, .29); if (i == 2) c = vec3(.96, .77, .19); if (i == 3) c = vec3(.56, .82, .42); if (i == 4) c = vec3(.17, .77, .70);
  if (i == 5) c = vec3(.23, .61, .91); if (i == 6) c = vec3(.29, .48, .93); if (i == 7) c = vec3(.83, .61, .96); if (i == 8) c = vec3(1., .44, .48);
  float edge = smoothstep(.0, .12, fract(k)) * smoothstep(1., .88, fract(k));
  return c * (.35 + .65 * edge);
}
void main(){
  vec2 frag = gl_FragCoord.xy - uShift;
  vec2 uv = (frag - .5 * uRes) / uRes.y * 2.;
  vec3 ro = vec3(0., 0., uDist);
  vec3 rd = normalize(vec3(uv * uFov, -1.));
  // only rays that come near the die
  float bound = 1.8 + gap() * 1.05;
  float bb = dot(ro, rd), cc = dot(ro, ro) - bound * bound, h = bb * bb - cc;
  if (h < 0.) { gl_FragColor = vec4(0.); return; }
  float t = max(0., -bb - sqrt(h)), tEnd = -bb + sqrt(h);
  vec3 p; vec2 hit = vec2(1e5, 0.); bool found = false;
  float pix = uFov * 2. / uRes.y, edge = 1e5;  // (how close each ray came, in pixels: smooth edges)
  for (int i = 0; i < 90; i++) {
    p = uM * (ro + rd * t);
    hit = map(p);
    edge = min(edge, hit.x / (t * pix));
    if (hit.x < .0008 * t) { found = true; break; }
    t += hit.x * .9;
    if (t > tEnd) break;
  }
  if (!found) {
    float a = clamp(1. - edge, 0., 1.) * .9;
    gl_FragColor = vec4(vec3(.09, .09, .1) * a, a);
    return;
  }
  vec3 nl = normalAt(p);              // in the die's own space
  vec3 n = nl * uM;                   // and in the world (uM turns the world into the die's space)
  vec3 v = -rd;
  vec3 L = normalize(vec3(-.55, .75, .7)), H = normalize(L + v);
  float dif = max(dot(n, L), 0.), ndv = max(dot(n, v), 0.);
  float sp = pow(max(dot(n, H), 0.), 110.), sp2 = pow(max(dot(n, H), 0.), 14.);
  float fr = pow(1. - ndv, 4.);
  vec3 r = reflect(rd, n);
  // a soft studio light, reflected: a long box above and to the left, and a cool one behind on the right
  float box = smoothstep(.45, .9, r.y) * smoothstep(-.9, -.1, r.x) * smoothstep(.95, .3, r.x);
  float back = smoothstep(.55, .95, r.x) * smoothstep(-.4, .3, r.y) * .5;
  // a little shade in the creases
  float ao = 0.;
  for (int i = 1; i <= 4; i++) { float s = .06 * float(i); ao += (s - map(p + nl * s).x) / float(i); }
  ao = clamp(1. - ao * 1.6, .35, 1.);
  vec3 col;
  float pip = pips(p, nl, hit.y);
  if (hit.y < 1.5 && coreSize() < .99) {
    // the core: dark glass, lit from inside in DiceOS's colours
    vec3 inner = band(p.y / coreSize());
    float glow = uCore * (.55 + .45 * sin(uT * 1.7 + p.y * 3.));
    col = vec3(.02) + inner * glow * (.5 + .5 * ndv) + vec3(1.) * sp * .8 + vec3(.9, .95, 1.) * box * .25 + fr * inner * .6;
  } else {
    vec3 body = vec3(.0045, .0045, .006);
    col = body * (.4 + .6 * dif) + vec3(1.) * sp * .85 + vec3(1.) * sp2 * .02 + vec3(.85, .9, 1.) * box * .075 + vec3(.55, .7, 1.) * back * .08 + vec3(.6, .7, .9) * fr * .12;
    // the dots: white, a touch of shade inside the rim
    vec3 white = vec3(.93, .93, .95) * (.55 + .45 * dif) + vec3(1.) * sp * .4;
    col = mix(col, white, pip);
    // inside a side that lifted off, the colours of the core light it a little
    if (hit.y > 1.5) col += band(p.y * .5) * uCore * .06 * (1. - ndv);
  }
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
    ['uRes', 'uM', 'uE', 'uT', 'uDist', 'uShift', 'uCore', 'uFov'].forEach((n) => { U[n] = gl.getUniformLocation(prog, n); });

    const die = {
      q: REST.slice(), spin: [0, 0], explode: 0, core: 0, dist: opts.dist || 5.2, shift: [0, 0], zoom: 1, fov: 0.42,
      quality: Math.min(opts.maxDpr || 1.5, window.devicePixelRatio || 1), dragging: false, still: !!opts.still, idle: opts.idle !== false,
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
        if (avg > 0.028 && die.quality > 0.6) { die.quality = Math.max(0.6, die.quality * 0.8); frames = []; }
      }
      const k = die.quality, W = Math.max(1, Math.round(w * k)), H = Math.max(1, Math.round(h * k));
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
      gl.viewport(0, 0, W, H);
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      const c = Q.toCols(Q.mul(die.extra, die.q));
      // uM turns the world into the die's own space: the inverse of a pure turn is its transpose
      gl.uniformMatrix3fv(U.uM, false, new Float32Array([c[0][0], c[1][0], c[2][0], c[0][1], c[1][1], c[2][1], c[0][2], c[1][2], c[2][2]]));
      gl.uniform2f(U.uRes, W, H);
      gl.uniform1f(U.uE, die.explode);
      gl.uniform1f(U.uT, now / 1000);
      gl.uniform1f(U.uDist, die.dist);
      gl.uniform1f(U.uFov, die.fov / die.zoom);
      gl.uniform2f(U.uShift, die.shift[0] * k, -die.shift[1] * k);
      gl.uniform1f(U.uCore, die.core);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    return die;
  }

  root.DiceGL = { create, Q, REST };
})(typeof window !== 'undefined' ? window : globalThis);
