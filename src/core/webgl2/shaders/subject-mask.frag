#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform sampler2D u_source;
uniform sampler2D u_mask;
uniform vec2 u_step;
uniform int u_radius;
uniform int u_mode;
uniform bool u_invert;

void main() {
  if (u_mode == 0) {
    vec4 source = texture(u_source, v_uv);
    float a = texture(u_mask, vec2(v_uv.x, 1.0 - v_uv.y)).r;
    source.a *= u_invert ? 1.0 - a : a;
    outColor = source;
    return;
  }
  float result = u_mode == 2 ? 1.0 : 0.0;
  float total = 0.0;
  for (int i = -u_radius; i <= u_radius; ++i) {
    float a = texture(u_mask, v_uv + float(i) * u_step).r;
    if (u_mode == 1) result = max(result, a);
    if (u_mode == 2) result = min(result, a);
    if (u_mode == 3) {
      float weight = float(1 + u_radius - abs(i));
      result += a * weight;
      total += weight;
    }
  }
  outColor = vec4(u_mode == 3 ? result / total : result, 0.0, 0.0, 1.0);
}
