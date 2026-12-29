/**
 * The surface of the water under the dot sphere, one pixel at a time (Skia shading language). It draws what the dots cannot: the mirrored ball and
 * its rim, the light on the waves and the coloured rings. The waves are those of waterRippleModel.ts, with the same numbers, so the mirrored dots
 * and this surface move as one. No texture and no random source.
 */
import { CALM_WAVES, MAX_RIPPLES, PUSH_X, PUSH_Y, RING_FLAT, SQUASH, SURGE_HEIGHT, SURGE_WAVES, SWELL_HEIGHT, type Wave } from "./waterRippleModel";

const f = (value: number): string => value.toFixed(4);
const sum = (waves: readonly Wave[], clock: string): string => waves.map(([a, b, speed, share]) => { const l = Math.hypot(a, b); return `w = cos(${f(a)} * q.x + ${f(b)} * q.y + ${f(speed)} * ${clock} + bend) * ${f(share)} / (1.0 + pow(${f(b * 1.6)} * crowd, 2.0)); s += w * float2(${f((a / l) * 1.6)}, ${f((b / l) * 1.6)});`; }).join("\n  ");

export const WATER_SHADER = `
uniform float2 res;
uniform float size;
uniform float4 ball;
uniform float time;
uniform float swell;
uniform float surge;
uniform float beat;
uniform float glow;
uniform float body;
uniform float rim;
uniform float4 ring[${MAX_RIPPLES}];
uniform float kind[${MAX_RIPPLES}];

float2 slope(float2 p, inout float3 tint) {
  float near = clamp(p.y / res.y, 0.0, 1.0);
  float depth = 1.0 / (near + 0.3);
  float crowd = depth * depth / res.y;
  float2 q = float2((p.x - ball.x) / size * depth * 1.7, depth);
  float bend = 0.6 * sin(1.7 * q.x - 0.4 * time);
  float2 s = float2(0.0);
  float w;
  ${sum(CALM_WAVES, "time")}
  s *= swell * ${f(SWELL_HEIGHT)};
  if (surge > 0.0) {
    float2 calm = s;
    s = float2(0.0);
    bend = 0.6 * sin(1.7 * q.x - 0.4 * beat);
    ${sum(SURGE_WAVES, "beat")}
    s = calm + s * surge * ${f(SURGE_HEIGHT)};
  }
  s *= 0.5 + 0.5 * near;
  for (int i = 0; i < ${MAX_RIPPLES}; i++) {
    float2 d = float2(p.x - ring[i].x, (p.y - ring[i].y) / ${f(RING_FLAT)});
    float far = max(length(d), 1.0);
    float off = (far - ring[i].z) / (size * 0.035);
    float packet = exp(-off * off * 0.35) * ring[i].w;
    s += d / far * sin(off * 2.2) * packet * 0.35;
    tint += mix(float3(0.784, 0.941, 0.298), float3(0.486, 0.890, 0.690), kind[i]) * exp(-off * off * 2.4) * ring[i].w;
  }
  return s;
}

half4 main(float2 p) {
  float3 tint = float3(0.0);
  float2 s = slope(p, tint);
  float near = clamp(p.y / res.y, 0.0, 1.0);
  // The water fades out to every side, so it has no edge.
  float2 e = float2((p.x - ball.x) / (res.x * 0.5), (p.y - ball.y - res.y * 0.05) / (p.y < ball.y ? ball.y * 0.95 : res.y - ball.y));
  float mask = 1.0 - smoothstep(0.3, 1.0, length(e));
  // What this pixel mirrors: the sky, or the ball standing over the water.
  float2 m = p + s * float2(size * ${f(PUSH_X)}, size * ${f(PUSH_Y)}) * (0.5 + near);
  float up = ball.y + (m.y - ball.y) / ${f(-SQUASH)};
  float2 to = float2(m.x - ball.x, up - ball.w);
  float k = length(to) / ball.z;
  float deep = clamp((p.y - ball.y) / (res.y - ball.y), 0.0, 1.0);
  float fade = 1.0 - pow(deep, 2.1);
  float inside = (1.0 - smoothstep(0.985, 1.015, k)) * step(ball.y, m.y) * body;
  float turn = fract((atan(to.y, to.x) - rim) / 6.2832);
  float sweep = exp(-pow((turn - 0.05) / 0.07, 2.0)) + 0.5 * exp(-pow((turn - 0.67) / 0.05, 2.0));
  float edge = exp(-pow((k - 1.0) * ball.z / 1.5, 2.0)) * step(ball.y, m.y) * body * (0.55 + 0.6 * sweep);
  // The halo behind the ball, mirrored around it.
  float halo = exp(-max(k - 1.0, 0.0) * 5.0) * step(1.0, k) * body;
  float sky = 0.12 + 0.22 * pow(1.0 - near, 1.5) + 0.55 * s.y;
  float lean = 1.3 * s.y + 0.45 * s.x;
  float crest = 0.5 + 0.5 * lean / (0.45 + abs(lean));
  float light = 0.5 * pow(crest, 5.0) + 1.3 * pow(crest, 16.0);
  float3 c = float3(0.36, 0.53, 0.68) * max(sky, 0.0) * (1.0 - 0.86 * inside * fade);
  c += float3(0.80, 0.90, 0.96) * light * (0.5 - 0.12 * inside);
  c += float3(0.50, 0.66, 0.84) * halo * fade * 0.26;
  c += float3(0.90, 0.95, 1.0) * edge * fade * 0.95;
  c += tint * (0.35 + 0.65 * clamp(0.5 + s.y, 0.0, 1.0)) * 0.34;
  c *= mask * (0.55 + 0.45 * glow);
  float a = clamp(max(max(c.r, c.g), c.b) * 1.1, 0.0, 1.0);
  return half4(half3(min(c, float3(a))), half(a));
}
`;
