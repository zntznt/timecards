// The foil, as one fragment shader. It paints a card's whole art panel: printed color,
// foil and etched texture. The medal, the emblem and every word stay HTML on top.
//
// How it works: `d` is how far, in slope, each point of the card is from throwing the lamp
// straight back at you. Tilting the card or moving it under the lamp slides `d` across it.
// Each foil is a different answer to "what does this surface do with d", and each texture
// is a relief that bends it.

export const VERTEX = `#version 300 es
void main() { vec2 p = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.); gl_Position = vec4(p, 0., 1.); }`;

export const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 uSize, uTilt, uLamp;
uniform vec3 uCat;
uniform int uFoil, uTex;
uniform float uSeed;
out vec4 color;
#define TAU 6.2831853

float h1(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
vec2 h2(vec2 p) { float n = h1(p); return vec2(n, h1(p + n + 7.1)); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(h1(i), h1(i + vec2(1, 0)), f.x), mix(h1(i + vec2(0, 1)), h1(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) { float a = .5, s = 0.; for (int i = 0; i < 4; i++) { s += a * noise(p); p = p * 2.03 + 17.; a *= .5; } return s; }
// light split by a grating: saturated, but never the flat hue wheel
vec3 rainbow(float t) { vec3 c = .5 + .5 * cos(TAU * (t + vec3(0., .33, .67))); return c * c * (3. - 2. * c); }
float glow(vec2 d, float tight) { return exp(-dot(d, d) * tight); }
// an antialiased line of half-width w at distance x
float line(float x, float w) { float a = fwidth(x) + .0005; return 1. - smoothstep(w - a, w + a, abs(x)); }

// ── the etching: xy = slope of the relief, z = how much of a raised line is here ──
vec3 etch(vec2 p) {
  if (uTex == 1) {                                   // waves: overlapping scales
    float s = 8.; vec2 q = p * s; vec3 best = vec3(0);
    for (int k = 2; k >= 0; k--) {                   // the lower rows lie over the upper ones
      float row = floor(q.y * 2.) + float(k), x = q.x + .5 * mod(row, 2.);
      vec2 c = vec2(fract(x) - .5, q.y - row * .5 - .5);
      float r = length(c);
      if (r < .5) best = vec3(c / max(r, .001) * sin(r * TAU * 3.) * .55, max(line(r - .47, .03), max(line(r - .31, .02), line(r - .15, .02))));
    }
    return best;
  }
  if (uTex == 2) {                                   // rays: folded like a paper fan
    vec2 q = p - vec2(0, .02); float a = atan(q.y, q.x) / TAU * 22., f = abs(fract(a) - .5) - .25;
    vec2 t = vec2(-q.y, q.x) / max(length(q), .001);
    return vec3(t * sign(f) * .42, line(f, .015));
  }
  if (uTex == 3) {                                   // pinstripe
    float x = dot(p, vec2(.42, .91)) * 30., f = fract(x) - .5;
    return vec3(vec2(.42, .91) * (f > 0. ? .5 : -.12), line(f, .07));
  }
  if (uTex == 4) {                                   // ichimatsu: squares stamped two ways
    vec2 q = p * 7.; float c = mod(floor(q.x) + floor(q.y), 2.); vec2 e = abs(fract(q) - .5) - .5;
    return vec3(c > .5 ? vec2(.34, .2) : vec2(-.3, -.24), .6 * line(max(e.x, e.y), .03));
  }
  if (uTex == 5) {                                   // lattice: a woven basket
    vec3 s = vec3(0);
    for (int i = 0; i < 3; i++) {
      float a = float(i) * TAU / 6. + .26; vec2 n = vec2(cos(a), sin(a)); float f = fract(dot(p, n) * 8.) - .5;
      float on = smoothstep(.17, .13, abs(f)); s += vec3(n * f * 4.2 * on, .55 * line(abs(f) - .15, .02));
    }
    return s;
  }
  if (uTex == 6) {                                   // dots: raised beads, set in a honeycomb
    vec2 q = p * vec2(11., 12.7); float row = floor(q.y); q.x += .5 * mod(row, 2.);
    vec2 c = fract(q) - .5; float r = length(c);
    return r < .3 ? vec3(c * 2.9, .8 * line(r - .28, .03)) : vec3(0);
  }
  // cosmos: a scatter of four-pointed stars
  vec3 s = vec3(0); vec2 q = p * 5.5, i = floor(q);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = i + vec2(x, y), r = h2(g + 3.); if (r.x < .35) continue;
    vec2 c = q - g - .2 - .6 * h2(g + 11.); float z = .16 + .3 * r.y;
    vec2 k = abs(c) / z; float star = 1. - smoothstep(.5, .62, sqrt(k.x) * .62 + sqrt(k.y) * .62);
    s += vec3(sign(c) * .5 * star, star);
  }
  return s;
}

// ── the foils ───────────────────────────────────────────────────
vec3 metal(float v, vec3 lo, vec3 mid, vec3 hi) { return v < .5 ? mix(lo, mid, v * 2.) : mix(mid, hi, v * 2. - 1.); }

// What a mirror sees: a room with a lit ceiling, a hard dark skirting line, and lamps at a
// few heights, so something is always sweeping across however the card is held.
float bump(float x, float at_, float w) { x = (x - at_) / w; return exp(-x * x); }
float room(float y) {
  float v = mix(.2, .56, smoothstep(-.05, .02, y)) + .16 * sin(y * 5.);
  v += .5 * bump(y, .1, .07) + .4 * bump(y, .55, .16) + .45 * bump(y, 1.15, .1) + .4 * bump(y, 1.7, .2);
  v += .34 * bump(y, -.38, .1) + .5 * bump(y, -.8, .14) + .4 * bump(y, -1.35, .08);
  return clamp(v - .3 * bump(y, .82, .1) - .22 * bump(y, -.08, .05), 0., 1.);
}

vec3 foil(vec2 p, vec2 d, vec3 e, vec2 lean) {
  vec3 ink = uCat * uCat;
  if (uFoil == 0) {                                  // HOLO: wide bands sliding over the card's color
    float t = dot(d, vec2(.75, .66)) * 1.15 + .1 * noise(p * 5. + uSeed);
    float grain = .88 + .12 * sin(dot(p, vec2(.94, -.34)) * 420.);
    vec3 c = rainbow(t) * grain;
    float lit = .5 + .75 * glow(d, 1.6);
    return ink * .3 + c * lit * .82 + vec3(1, .97, .92) * glow(d, 11.) * .55;
  }
  if (uFoil == 1 || uFoil == 2) {                    // GOLD and CHROME: brushed and mirrored
    bool gold = uFoil == 1;
    // the brushing runs across: long soft hairlines, which smear a reflection sideways
    float hair = noise(vec2(p.x * 7. + uSeed, p.y * 190.)) * .6 + noise(vec2(p.x * 19., p.y * 410. + uSeed)) * .4 - .5;
    float bow = (noise(p * 2.1 + uSeed) - .5) * (gold ? .5 : .75);
    float y = d.y * 1.35 + d.x * .8 + bow + hair * (gold ? .13 : .03);
    float v = room(y * (gold ? .9 : 1.25)) * (gold ? .86 : 1.) + hair * (gold ? .2 : .05);
    if (gold) return metal(clamp(v, 0., 1.), vec3(.3, .125, .012), vec3(.88, .5, .075), vec3(1., .9, .52)) + vec3(1, .86, .5) * glow(d, 8.) * .4;
    vec3 c = metal(v, vec3(.045, .055, .085), vec3(.42, .5, .6), vec3(.98, 1., 1.));
    return mix(c, c * (uCat * 1.5 + .35), .22) + vec3(glow(d, 13.) * .6);
  }
  if (uFoil == 3) {                                  // AURORA: curtains hanging at different depths
    vec3 c = vec3(.012, .03, .075) + ink * .1;
    for (int i = 0; i < 3; i++) {
      float z = float(i); vec2 q = p + lean * (.1 + z * .16);
      float fold = fbm(vec2(q.x * 3.2 + z * 9. + uSeed, q.y * .9 + z)) * 2.4 + q.x * 1.6 - d.x * (.7 + z * .35);
      float veil = pow(.5 + .5 * sin(fold * TAU * .62), 3.);
      float fine = .72 + .28 * sin((q.x + fold * .045) * 130. + z * 2.);
      float fall = smoothstep(.75, -.15, q.y + .22 * sin(fold * 3.)) * smoothstep(-.95, -.3, q.y);
      vec3 hue = mix(vec3(.05, 1., .56), i == 1 ? vec3(.12, .52, 1.) : vec3(.72, .22, 1.), clamp(.55 - q.y * 1.3 + z * .1, 0., 1.));
      c += hue * veil * fine * fall * (.85 - z * .14) * (.65 + .8 * glow(d, 1.2));
    }
    return c;
  }
  if (uFoil == 4) {                                  // CRACKED ICE: every shard lies at its own angle
    vec2 q = p * 5.2 + uSeed, i = floor(q), own = vec2(0); float a = 9., b = 9.; vec2 id = i;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec2 g = i + vec2(x, y); float r = length(g + .08 + .84 * h2(g) - q);
      if (r < a) { b = a; a = r; id = g; } else if (r < b) b = r;
    }
    own = (h2(id + 31.) - .5) * 1.7; vec2 s = d - own; float key = h1(id + 5.);
    float flash = glow(s, 5.5), edge = 1. - smoothstep(.02, .02 + fwidth(b - a) * 1.6 + .012, b - a);
    vec3 glass = mix(ink * .55 + vec3(.03, .06, .12), vec3(.32, .5, .68), .22 + .3 * key + .25 * s.y);
    return glass + rainbow(key + dot(s, vec2(.8, .5))) * (flash * 1.15 + .13) + vec3(.9, .97, 1.) * (edge * (.22 + .7 * glow(d, 2.)) + glow(s, 40.) * .8);
  }
  if (uFoil == 5) {                                  // GALAXY: gas and stars, each at its own depth
    vec2 q = p + lean * .3;
    float arm = fbm(q * 2.6 + uSeed), dust = fbm(q * 5. + 4. * arm + lean), band = exp(-pow((q.y + q.x * .7 + (arm - .5) * .9) * 2.2, 2.));
    vec3 c = vec3(.008, .006, .035) + band * dust * dust * mix(vec3(1.5, .25, 1.05), vec3(.2, .75, 1.9), smoothstep(.3, .72, arm + d.x * .22)) * 1.5;
    c += ink * band * .35 + vec3(1., .75, .55) * pow(band * dust, 4.) * 3.;
    for (int k = 0; k < 3; k++) {
      float z = float(k); vec2 s = (p + lean * (.12 + z * .2)) * (9. + z * 8.) + z * 13. + uSeed, g = floor(s), r = h2(g + z);
      vec2 f = s - g - .15 - .7 * r; float size = .035 + .1 * r.x * r.x, m = length(f);
      float wink = .25 + 1.6 * glow(d - (h2(g + 9.) - .5) * 1.5, 7.);
      float spikes = r.y > .72 ? max(0., 1. - abs(f.x) * 9. / wink) * line(f.y, .012) + max(0., 1. - abs(f.y) * 9. / wink) * line(f.x, .012) : 0.;
      c += (smoothstep(size, 0., m) + spikes * .8) * wink * mix(vec3(.65, .82, 1.), vec3(1., .88, .7), r.y);
    }
    return c;
  }
  // REFRACTOR: concentric grooves, like a disc. Light leaves in beams that swing with the tilt.
  float r = length(p) + .001; vec2 out_ = p / r, along = vec2(-out_.y, out_.x);
  vec2 s = d + out_ * .5 * r;                        // the panel dishes slightly
  float len = length(s) + .02, miss = dot(s, along) / len, beam = exp(-miss * miss * 7.) + .4 * exp(-pow(abs(miss) - .8, 2.) * 40.);
  float groove = .8 + .2 * sin(r * 520.);
  vec3 c = rainbow(dot(s, out_) * 1.7 + r * 1.3) * beam * groove;
  float spoke = pow(.5 + .5 * sin(atan(p.y, p.x) * 30. + r * 5. - d.x * 5.), 6.);
  return ink * .3 + vec3(.09, .09, .115) * (.7 + .5 * groove) + c * 1.15 + rainbow(r * 2. - len) * spoke * .2 + vec3(glow(d, 14.) * .5);
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, uSize.y - gl_FragCoord.y) / uSize.x - vec2(.5, .5 * uSize.y / uSize.x);
  vec2 lean = vec2(sin(uTilt.y), -sin(uTilt.x));     // which way the card faces, y down
  vec2 d = uLamp * .13 - lean * 1.5 - p * 1.15;
  vec3 e = etch(p);
  vec2 bent = d - e.xy;
  // Aurora and galaxy have depth, so the relief sits on their glass. A disc or a sheet of
  // ice has its own structure, which a strong relief would scramble.
  float bend = uFoil == 3 || uFoil == 5 ? .12 : uFoil == 6 ? .16 : uFoil == 4 ? .25 : uFoil == 0 ? .5 : .62;
  vec3 c = foil(p, d - e.xy * bend, e, lean);
  // the relief itself: raised lines catch the lamp, and the far side of each falls into shade
  float catches = glow(bent, 2.4), shade = clamp(dot(e.xy, vec2(.6, .8)), -.6, .6);
  c *= 1. - .34 * shade;
  bool busy = uFoil == 4 || uFoil == 6;
  c += (vec3(1., .97, .9) * .5 + rainbow(dot(bent, vec2(.6, .5))) * .35) * e.z * (.1 + .95 * catches) * (busy ? .55 : 1.);
  c *= 1. - .42 * dot(p, p);
  c = c / (1. + max(c - .8, 0.) * .7);               // roll the brightest light off instead of clipping it
  color = vec4(pow(clamp(c, 0., 1.), vec3(1. / 1.35)), 1.);
}`;
