import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { unit, view, type Feature, type LdCoeffs, type LimbDarkening } from '../kernel';

export const MAX_FEATURES = 256;

export interface Frame {
  features: readonly Feature[];
  ld: LimbDarkening;
  /** colour multiplier for the spectral type; display only */
  tint: readonly [number, number, number];
  selected: number;
  lon0: number;
  inc: number;
  /** disc radius as a fraction of the canvas half-width */
  scale: number;
  /** facular contrast multiplier, for display only */
  gain: number;
  grid: boolean;
  /** planet centre and radius in stellar radii, or null */
  planet: { x: number; y: number; r: number } | null;
  /** two points on the transit chord, or null */
  chord: [number, number, number, number] | null;
}

export interface StarHandle {
  draw(frame: Frame): void;
  /** Disc coordinates (stellar radii, north up) under a client position. */
  toDisc(clientX: number, clientY: number, scale: number): [number, number];
}

const VERT = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

/*
 * The picture is drawn from the feature list analytically, pixel by pixel:
 * a point is in a feature when its angle from the centre is under the radius.
 * The flux kernel integrates a surface grid instead, so the two are separate
 * implementations of one model. They share the feature list and the
 * limb-darkening law, and nothing here feeds the light curve.
 */
const FRAG = `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform float uScale;
uniform vec3 uO, uE, uN;
uniform sampler2D uFeat;
uniform int uCount;
uniform int uSel;
uniform vec4 uPhot, uSpot, uFac;
uniform float uGain;
uniform float uGrid;
uniform vec3 uTint;
uniform vec3 uPlanet;
uniform vec4 uChord;
uniform float uChordOn;
out vec4 outColor;

const vec3 BG = vec3(0.0196, 0.0275, 0.0392);
const float PI = 3.14159265;

float ld(float mu, vec4 c) {
  return c.x * (1.0 - c.y * (1.0 - mu) - c.z * (1.0 - mu * sqrt(mu)) - c.w * (1.0 - mu * mu));
}

vec3 ramp(float v) {
  vec3 c = vec3(0.10, 0.02, 0.00);
  c = mix(c, vec3(0.52, 0.12, 0.02), smoothstep(0.00, 0.20, v));
  c = mix(c, vec3(0.93, 0.40, 0.07), smoothstep(0.20, 0.45, v));
  c = mix(c, vec3(1.00, 0.70, 0.26), smoothstep(0.45, 0.70, v));
  c = mix(c, vec3(1.00, 0.89, 0.60), smoothstep(0.70, 0.92, v));
  c = mix(c, vec3(1.00, 0.98, 0.90), smoothstep(0.92, 1.10, v));
  return c;
}

float gridLine(float coord, float stepRad, float width) {
  float d = abs(fract(coord / stepRad + 0.5) - 0.5) * stepRad;
  return 1.0 - smoothstep(0.0, width, d);
}

void main() {
  float half_ = 0.5 * min(uRes.x, uRes.y);
  vec2 xy = (gl_FragCoord.xy - 0.5 * uRes) / (half_ * uScale);
  float px = 1.0 / (half_ * uScale);
  float r2 = dot(xy, xy);
  float R = sqrt(r2);

  // corona: purely decorative, and outside the disc so it cannot be read
  // as part of the model
  float glow = exp(-max(R - 1.0, 0.0) * 9.0) * 0.42 + exp(-max(R - 1.0, 0.0) * 2.2) * 0.07;
  vec3 col = BG + vec3(1.0, 0.50, 0.14) * uTint * glow * step(1.0, R);

  if (R < 1.0 + px) {
    float mu = sqrt(max(1.0 - r2, 0.0));
    vec3 p = mu * uO + xy.x * uE + xy.y * uN;
    float soft = px / max(mu, 0.12);

    float covS = 0.0;
    float covF = 0.0;
    float ring = 0.0;
    for (int i = 0; i < ${MAX_FEATURES}; i++) {
      if (i >= uCount) break;
      vec4 f = texelFetch(uFeat, ivec2(i, 0), 0);
      float kind = texelFetch(uFeat, ivec2(i, 1), 0).x;
      float sinR = sqrt(max(1.0 - f.w * f.w, 0.0));
      float w = soft * max(sinR, 0.02);
      float d = dot(p, f.xyz) - f.w;
      float c = smoothstep(-w, w, d);
      if (kind > 0.5) covS = max(covS, c); else covF = max(covF, c);
      if (i == uSel) ring = max(ring, 1.0 - smoothstep(1.2 * w, 3.0 * w, abs(d)));
    }

    float vp = ld(mu, uPhot);
    float vf = vp + (ld(mu, uFac) - vp) * uGain;
    float v = mix(mix(vp, vf, covF), ld(mu, uSpot), covS);
    vec3 star = min(ramp(v) * uTint, vec3(1.0));

    if (uGrid > 0.0) {
      float lat = asin(clamp(p.z, -1.0, 1.0));
      float lon = atan(p.y, p.x);
      float cl = max(cos(lat), 0.05);
      float g = max(gridLine(lat, PI / 6.0, soft * 1.1), gridLine(lon, PI / 6.0, soft * 1.1 / cl) * step(abs(lat), 1.40));
      star = mix(star, star * 0.72, g * 0.55 * uGrid);
    }

    star = mix(star, vec3(0.44, 0.95, 1.0), ring * 0.9);
    col = mix(col, star, 1.0 - smoothstep(1.0 - px, 1.0 + px, R));
  }

  if (uChordOn > 0.0) {
    vec2 a = uChord.xy;
    vec2 dir = normalize(uChord.zw - uChord.xy);
    vec2 rel = xy - a;
    float along = dot(rel, dir);
    float off = abs(rel.x * dir.y - rel.y * dir.x);
    float line = (1.0 - smoothstep(0.6 * px, 1.6 * px, off)) * step(0.5, fract(along * 14.0));
    col = mix(col, vec3(0.44, 0.95, 1.0), line * 0.35);
  }

  if (uPlanet.z > 0.0) {
    float dp = length(xy - uPlanet.xy);
    float body = 1.0 - smoothstep(uPlanet.z - px, uPlanet.z + px, dp);
    col = mix(col, vec3(0.008, 0.010, 0.014), body);
    // a rim, or the planet vanishes the moment it leaves the disc
    float rim = 1.0 - smoothstep(0.8 * px, 2.2 * px, abs(dp - uPlanet.z));
    col = mix(col, vec3(0.44, 0.95, 1.0), rim * 0.55);
  }

  outColor = vec4(col, 1.0);
}`;

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(sh) ?? 'shader compile failed');
  }
  return sh;
}

/** Coefficients with I0 expressed relative to the photosphere's. */
const rel = (c: LdCoeffs, phot: LdCoeffs): [number, number, number, number] => [
  c[0] / phot[0],
  c[1],
  c[2],
  c[3],
];

interface Gl {
  gl: WebGL2RenderingContext;
  u: Record<string, WebGLUniformLocation | null>;
  data: Float32Array;
  lastFeatures: readonly Feature[] | null;
}

function init(canvas: HTMLCanvasElement): Gl | null {
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false });
  if (!gl) return null;
  const prog = gl.createProgram()!;
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(prog) ?? 'program link failed');
  }
  gl.useProgram(prog);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  // Float textures can always be sampled with NEAREST in WebGL2; it is only
  // rendering to them or filtering them that needs an extension.
  const tex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const u: Gl['u'] = {};
  for (const name of [
    'uRes', 'uScale', 'uO', 'uE', 'uN', 'uFeat', 'uCount', 'uSel', 'uPhot', 'uSpot',
    'uFac', 'uGain', 'uGrid', 'uTint', 'uPlanet', 'uChord', 'uChordOn',
  ]) {
    u[name] = gl.getUniformLocation(prog, name);
  }
  gl.uniform1i(u.uFeat, 0);
  return { gl, u, data: new Float32Array(MAX_FEATURES * 2 * 4), lastFeatures: null };
}

const StarView = forwardRef<StarHandle, { label: string }>(function StarView({ label }, ref) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const glRef = useRef<Gl | null>(null);
  const failed = useRef(false);

  useEffect(() => {
    const canvas = canvasRef.current!;
    try {
      glRef.current = init(canvas);
    } catch (err) {
      console.error(err);
    }
    if (!glRef.current) {
      failed.current = true;
      canvas.dataset.failed = 'true';
    }
  }, []);

  useImperativeHandle(ref, () => ({
    toDisc(clientX, clientY, scale) {
      const rect = canvasRef.current!.getBoundingClientRect();
      const half = 0.5 * Math.min(rect.width, rect.height) * scale;
      return [
        (clientX - rect.left - rect.width / 2) / half,
        -(clientY - rect.top - rect.height / 2) / half,
      ];
    },
    draw(frame) {
      const state = glRef.current;
      const canvas = canvasRef.current;
      if (!state || !canvas) return;
      const { gl, u, data } = state;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
      const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      gl.viewport(0, 0, w, h);

      if (state.lastFeatures !== frame.features) {
        const n = Math.min(frame.features.length, MAX_FEATURES);
        for (let i = 0; i < n; i++) {
          const f = frame.features[i];
          const [x, y, z] = unit(f.lon, f.lat);
          data.set([x, y, z, Math.cos((f.r * Math.PI) / 180)], i * 4);
          data[(MAX_FEATURES + i) * 4] = f.type === 'spot' ? 1 : 0;
        }
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, MAX_FEATURES, 2, 0, gl.RGBA, gl.FLOAT, data);
        state.lastFeatures = frame.features;
      }

      const v = view(frame.lon0, frame.inc);
      gl.uniform2f(u.uRes, w, h);
      gl.uniform1f(u.uScale, frame.scale);
      gl.uniform3fv(u.uO, v.o);
      gl.uniform3fv(u.uE, v.east);
      gl.uniform3fv(u.uN, v.north);
      gl.uniform1i(u.uCount, Math.min(frame.features.length, MAX_FEATURES));
      gl.uniform1i(u.uSel, frame.selected);
      gl.uniform4fv(u.uPhot, rel(frame.ld.phot, frame.ld.phot));
      gl.uniform4fv(u.uSpot, rel(frame.ld.spot, frame.ld.phot));
      gl.uniform4fv(u.uFac, rel(frame.ld.fac, frame.ld.phot));
      gl.uniform3fv(u.uTint, frame.tint);
      gl.uniform1f(u.uGain, frame.gain);
      gl.uniform1f(u.uGrid, frame.grid ? 1 : 0);
      const p = frame.planet;
      gl.uniform3f(u.uPlanet, p ? p.x : 0, p ? p.y : 0, p ? p.r : 0);
      gl.uniform1f(u.uChordOn, frame.chord ? 1 : 0);
      if (frame.chord) gl.uniform4fv(u.uChord, frame.chord);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  }));

  return (
    <canvas ref={canvasRef} className="star__canvas" role="img" aria-label={label}>
      This view needs WebGL2.
    </canvas>
  );
});

export default StarView;
