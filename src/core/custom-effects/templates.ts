import type { CustomEffectConfig, CustomEffectParamDefinition } from './types'

export const DEFAULT_CUSTOM_EFFECT_CONFIG: CustomEffectConfig = {
  schemaVersion: 1,
  entry: 'main.lua',
  files: ['main.lua', 'shaders/fullscreen.vert', 'shaders/effect.frag'],
}

export const DEFAULT_CUSTOM_EFFECT_FULLSCREEN_VERTEX = `#version 300 es
in vec2 a_position;
out vec2 v_uv;

void main() {
  v_uv = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`

const SHARED_MAIN_LUA = `local rg = require("render_graph")

local vertices = rg.vertexBuffer({
  data = {
    -1, -1,
     1, -1,
    -1,  1,
    -1,  1,
     1, -1,
     1,  1
  },
  type = "float32"
})

local quad = rg.mesh({
  vertexBuffers = { position = vertices },
  vertexCount = 6,
  attributes = {
    position = { components = 2, type = "float32" }
  }
})

local effectProgram = rg.program("effect", {
  vertex = "shaders/fullscreen.vert",
  fragment = "shaders/effect.frag"
})

local mainInput = rg.externalTexture("MAIN_INPUT")
local mainOutput = rg.outputTarget()

local effectDraw = mainOutput:addDrawCell("effect", {
  mesh = quad,
  program = "effect",
  textures = {
    u_input = mainInput
  }
})

local function numberParam(params, name, fallback)
  local value = params and params[name]
  if type(value) == "number" then
    return value
  end
  return fallback
end

local function booleanParam(params, name, fallback)
  local value = params and params[name]
  if type(value) == "boolean" then
    return value
  end
  return fallback
end

local function stringParam(params, name, fallback)
  local value = params and params[name]
  if type(value) == "string" then
    return value
  end
  return fallback
end

local function parseHexColor(value)
  local hex = string.gsub(value, "#", "")
  if #hex ~= 6 then
    return 0.13, 0.83, 0.93
  end
  local r = tonumber(string.sub(hex, 1, 2), 16)
  local g = tonumber(string.sub(hex, 3, 4), 16)
  local b = tonumber(string.sub(hex, 5, 6), 16)
  if not r or not g or not b then
    return 0.13, 0.83, 0.93
  end
  return r / 255.0, g / 255.0, b / 255.0
end

local function paletteIndex(value)
  if value == "sunset" then
    return 1.0
  end
  if value == "mono" then
    return 2.0
  end
  return 0.0
end

function setup()
  return {}
end

function render(ctx, state)
  local intensity = numberParam(ctx.params, "intensity", 1.0)
  local speed = numberParam(ctx.params, "speed", 1.0)
  local angle = numberParam(ctx.params, "angle", 0.0)
  local invert = booleanParam(ctx.params, "invert", false)
  local palette = stringParam(ctx.params, "palette", "neon")
  local tint = stringParam(ctx.params, "tint", "#22d3ee")
  local tintR, tintG, tintB = parseHexColor(tint)
  effectDraw:setUniform("u_progress", { type = "float", value = ctx.progress })
  effectDraw:setUniform("u_time", { type = "float", value = ctx.time * speed })
  effectDraw:setUniform("u_intensity", { type = "float", value = intensity })
  effectDraw:setUniform("u_angle", { type = "float", value = math.rad(angle) })
  effectDraw:setUniform("u_invert", { type = "float", value = invert and 1.0 or 0.0 })
  effectDraw:setUniform("u_palette", { type = "float", value = paletteIndex(palette) })
  effectDraw:setUniform("u_tint", { type = "vec3", value = { tintR, tintG, tintB } })
end
`

const BLANK_FRAGMENT = `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_input;
uniform float u_progress;
uniform float u_time;
out vec4 outColor;

void main() {
  vec4 base = texture(u_input, v_uv);
  outColor = base;
}
`

const NEON_PULSE_FRAGMENT = `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_input;
uniform float u_progress;
uniform float u_time;
uniform float u_intensity;
uniform float u_angle;
out vec4 outColor;

void main() {
  vec4 base = texture(u_input, v_uv);
  float intensity = max(u_intensity, 0.0);
  vec2 centered = v_uv - 0.5;
  float cosAngle = cos(u_angle);
  float sinAngle = sin(u_angle);
  vec2 rotated = vec2(
    cosAngle * centered.x - sinAngle * centered.y,
    sinAngle * centered.x + cosAngle * centered.y
  ) + 0.5;
  float dist = distance(v_uv, vec2(0.5));
  float wave = sin(u_time * 3.2 - dist * 18.0);
  float pulse = smoothstep(-0.15, 0.9, wave);
  vec3 cyan = vec3(0.05, 0.85, 1.0);
  vec3 magenta = vec3(1.0, 0.12, 0.72);
  vec3 tint = mix(cyan, magenta, 0.5 + 0.5 * sin(u_time * 1.7));
  float edge = 1.0 - smoothstep(0.18, 0.62, dist);
  vec3 glow = tint * pulse * mix(0.25, 0.75, edge) * intensity;
  vec3 rgb = base.rgb + glow;
  rgb += tint * 0.08 * intensity * sin((rotated.x + rotated.y + u_time * 0.15) * 24.0) * u_progress;
  outColor = vec4(rgb, base.a);
}
`

const GLITCH_SLICE_FRAGMENT = `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_input;
uniform float u_progress;
uniform float u_time;
out vec4 outColor;

float rand(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}

void main() {
  float row = floor(v_uv.y * 28.0);
  float tick = floor(u_time * 9.0);
  float seed = rand(vec2(row, tick));
  float gate = step(0.68, seed);
  float shift = (seed - 0.5) * 0.12 * gate;
  vec2 uv = vec2(fract(v_uv.x + shift), v_uv.y);
  float split = 0.004 + 0.012 * gate;
  vec4 base = texture(u_input, uv);
  vec3 rgb = vec3(
    texture(u_input, vec2(fract(uv.x + split), uv.y)).r,
    base.g,
    texture(u_input, vec2(fract(uv.x - split), uv.y)).b
  );
  float scan = step(0.97, fract(v_uv.y * 90.0 + u_time * 2.0));
  rgb += scan * 0.12;
  float block = step(
    0.92,
    rand(vec2(floor(v_uv.x * 9.0), floor(v_uv.y * 18.0) + tick))
  );
  rgb = mix(rgb, rgb.gbr, block * 0.25);
  outColor = vec4(rgb, base.a);
}
`

const VINTAGE_VHS_FRAGMENT = `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_input;
uniform float u_progress;
uniform float u_time;
out vec4 outColor;

float rand(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}

void main() {
  vec2 uv = v_uv;
  float line = floor(uv.y * 240.0);
  float jitter = (rand(vec2(line, floor(u_time * 24.0))) - 0.5) * 0.0025;
  uv.x += jitter;
  float split = 0.0035;
  vec4 base = texture(u_input, uv);
  vec3 rgb = vec3(
    texture(u_input, vec2(uv.x + split, uv.y)).r,
    base.g,
    texture(u_input, vec2(uv.x - split, uv.y)).b
  );
  float scan = 0.5 + 0.5 * sin(uv.y * 900.0 - u_time * 8.0);
  rgb *= 0.82 + scan * 0.18;
  float noise = rand(uv * vec2(1280.0, 720.0) + u_time);
  rgb += (noise - 0.5) * 0.06;
  float vignette = 1.0 - smoothstep(0.25, 0.85, distance(uv, vec2(0.5)));
  rgb *= 0.65 + vignette * 0.35;
  rgb = mix(rgb, rgb * vec3(1.05, 1.0, 0.88), 0.55);
  outColor = vec4(rgb, base.a);
}
`

const TEAL_ORANGE_FRAGMENT = `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_input;
uniform float u_progress;
uniform float u_time;
out vec4 outColor;

void main() {
  vec4 base = texture(u_input, v_uv);
  float luma = dot(base.rgb, vec3(0.2126, 0.7152, 0.0722));
  vec3 shadowTint = vec3(0.02, 0.18, 0.24);
  vec3 highlightTint = vec3(1.0, 0.58, 0.25);
  float shadowWeight = 1.0 - smoothstep(0.15, 0.65, luma);
  float highlightWeight = smoothstep(0.45, 0.95, luma);
  vec3 graded = base.rgb;
  graded = mix(graded, shadowTint + graded * 0.35, shadowWeight * 0.55);
  graded = mix(graded, highlightTint * (0.55 + luma * 0.65), highlightWeight * 0.45);
  graded = clamp((graded - 0.5) * 1.12 + 0.5, 0.0, 1.0);
  float vignette = 1.0 - smoothstep(0.3, 0.9, distance(v_uv, vec2(0.5)));
  graded *= 0.78 + vignette * 0.22;
  outColor = vec4(graded, base.a);
}
`

const PARAMETER_DEMO_FRAGMENT = `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_input;
uniform float u_progress;
uniform float u_time;
uniform float u_intensity;
uniform float u_angle;
uniform float u_invert;
uniform float u_palette;
uniform vec3 u_tint;
out vec4 outColor;

void main() {
  vec4 base = texture(u_input, v_uv);
  vec2 centered = v_uv - 0.5;
  float cosAngle = cos(u_angle);
  float sinAngle = sin(u_angle);
  vec2 rotated = vec2(
    cosAngle * centered.x - sinAngle * centered.y,
    sinAngle * centered.x + cosAngle * centered.y
  );
  float radius = length(rotated);
  float ringRadius = 0.2 + 0.06 * sin(u_time * 1.4 + u_progress * 6.2831853);
  float ring = 1.0 - smoothstep(0.0, 0.05, abs(radius - ringRadius));
  float halo = 1.0 - smoothstep(0.0, 0.3, abs(radius - ringRadius));
  float sweep = 0.5 + 0.5 * sin(atan(rotated.y, rotated.x) * 3.0 + u_time * 2.0);

  vec3 paletteA = u_tint;
  vec3 paletteB = vec3(1.0, 0.16, 0.72);
  if (u_palette > 1.5) {
    paletteA = vec3(0.92);
    paletteB = vec3(0.32);
  } else if (u_palette > 0.5) {
    paletteA = vec3(1.0, 0.45, 0.12);
    paletteB = vec3(0.12, 0.35, 1.0);
  }

  vec3 accent = mix(paletteA, paletteB, sweep);
  vec3 color = base.rgb;
  color += accent * halo * 0.16 * u_intensity;
  color += accent * ring * u_intensity * (0.55 + 0.45 * sweep);
  color = mix(color, color * (0.85 + 0.3 * accent), 0.35 * u_intensity);
  color = mix(color, vec3(1.0) - color, clamp(u_invert, 0.0, 1.0) * 0.65);
  float grain = fract(sin(dot(v_uv * 512.0 + u_time, vec2(12.9898, 78.233))) * 43758.5453);
  color += (grain - 0.5) * 0.035 * u_intensity;
  outColor = vec4(clamp(color, 0.0, 1.0), base.a);
}
`

const IMAGE_SAMPLER_TEST_PATTERN_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAA4ElEQVR42u3bsQ3CMBAAQAcxBH2aNN4AJNiASagomIMJYJIUYYJQ0LABFGwQFkBBihUF4fs2+sg6+fUfKy66qupCQjwXh2vf89Vx2Zvf7C4hJT/EfUxZ/yxkHgAAAAAAIOeYp75g7D7/Nb+2AwAAAAAAAIChc8DU3/PJ+ZuQtH4lAAAAAAAAMo6iau/tT/f5kfOVAAAAAAAAyHkOeKxP7T/3eecBSgAAAAAAADgPsAMAAAAAAACAD3PAtku6L9C8zpP+X3CLpfsCAAAAAAAAQMjzvkCoSzsAAAAAAAAAGBZv79FW8AtOz/MAAAAASUVORK5CYII='

const IMAGE_SAMPLER_TEST_PATTERN = Uint8Array.from(
  atob(IMAGE_SAMPLER_TEST_PATTERN_BASE64),
  (char) => char.charCodeAt(0),
)

const IMAGE_SAMPLER_MAIN_LUA = `local rg = require("render_graph")

local vertices = rg.vertexBuffer({
  data = {
    -1, -1,
     1, -1,
    -1,  1,
    -1,  1,
     1, -1,
     1,  1
  },
  type = "float32"
})

local quad = rg.mesh({
  vertexBuffers = { position = vertices },
  vertexCount = 6,
  attributes = {
    position = { components = 2, type = "float32" }
  }
})

local effectProgram = rg.program("effect", {
  vertex = "shaders/fullscreen.vert",
  fragment = "shaders/effect.frag"
})

local mainInput = rg.externalTexture("MAIN_INPUT")
local testPattern = rg.imageTexture("testPattern", {
  source = "assets/test-pattern.png",
  minFilter = "linear",
  magFilter = "linear",
  wrapS = "repeat",
  wrapT = "repeat"
})

local mainOutput = rg.outputTarget()
local effectDraw = mainOutput:addDrawCell("effect", {
  mesh = quad,
  program = "effect",
  textures = {
    u_input = mainInput,
    u_pattern = testPattern
  }
})

local function numberParam(params, name, fallback)
  local value = params and params[name]
  if type(value) == "number" then
    return value
  end
  return fallback
end

function setup()
  return {}
end

function render(ctx, state)
  local strength = numberParam(ctx.params, "strength", 0.6)
  effectDraw:setUniform("u_strength", { type = "float", value = strength })
end
`

const IMAGE_SAMPLER_FRAGMENT = `#version 300 es
precision highp float;

uniform sampler2D u_input;
uniform sampler2D u_pattern;
uniform float u_strength;

in vec2 v_uv;
out vec4 outColor;

void main() {
  vec4 base = texture(u_input, v_uv);
  vec4 pattern = texture(u_pattern, v_uv);
  float mask = pattern.a * clamp(u_strength, 0.0, 1.0);
  outColor = vec4(mix(base.rgb, pattern.rgb, mask), base.a);
}
`

export interface CustomEffectPresetImageAsset {
  /** 包内相对路径，需同时出现在 config.files。 */
  path: string
  mimeType: string
  bytes: Uint8Array
}

export interface CustomEffectPreset {
  id: string
  /** i18n key suffix under `media.customEffectPresets`. */
  nameKey: string
  descriptionKey: string
  mainLua: string
  vertexShader: string
  fragmentShader: string
  /** 新建效果包时作为 media 资产导入的图片。 */
  imageAssets?: readonly CustomEffectPresetImageAsset[]
  /** 新建效果项时写入 config.json 的默认参数。 */
  effectParams?: Record<string, CustomEffectParamDefinition>
}

export const DEFAULT_CUSTOM_EFFECT_PRESET_ID = 'neon-pulse'

export const CUSTOM_EFFECT_PRESETS: readonly CustomEffectPreset[] = [
  {
    id: 'neon-pulse',
    nameKey: 'media.customEffectPresets.neonPulse.name',
    descriptionKey: 'media.customEffectPresets.neonPulse.description',
    mainLua: SHARED_MAIN_LUA,
    vertexShader: DEFAULT_CUSTOM_EFFECT_FULLSCREEN_VERTEX,
    fragmentShader: NEON_PULSE_FRAGMENT,
    effectParams: {
      intensity: {
        type: 'number',
        default: 1,
        min: 0,
        max: 2,
        step: 0.05,
        precision: 2,
      },
      speed: {
        type: 'number',
        default: 1,
        min: 0.1,
        max: 4,
        step: 0.05,
        precision: 2,
      },
      angle: {
        type: 'angle',
        default: 0,
        min: -180,
        max: 180,
        step: 1,
        precision: 0,
      },
    },
  },
  {
    id: 'glitch-slice',
    nameKey: 'media.customEffectPresets.glitchSlice.name',
    descriptionKey: 'media.customEffectPresets.glitchSlice.description',
    mainLua: SHARED_MAIN_LUA,
    vertexShader: DEFAULT_CUSTOM_EFFECT_FULLSCREEN_VERTEX,
    fragmentShader: GLITCH_SLICE_FRAGMENT,
  },
  {
    id: 'vintage-vhs',
    nameKey: 'media.customEffectPresets.vintageVhs.name',
    descriptionKey: 'media.customEffectPresets.vintageVhs.description',
    mainLua: SHARED_MAIN_LUA,
    vertexShader: DEFAULT_CUSTOM_EFFECT_FULLSCREEN_VERTEX,
    fragmentShader: VINTAGE_VHS_FRAGMENT,
  },
  {
    id: 'teal-orange',
    nameKey: 'media.customEffectPresets.tealOrange.name',
    descriptionKey: 'media.customEffectPresets.tealOrange.description',
    mainLua: SHARED_MAIN_LUA,
    vertexShader: DEFAULT_CUSTOM_EFFECT_FULLSCREEN_VERTEX,
    fragmentShader: TEAL_ORANGE_FRAGMENT,
  },
  {
    id: 'parameter-demo',
    nameKey: 'media.customEffectPresets.parameterDemo.name',
    descriptionKey: 'media.customEffectPresets.parameterDemo.description',
    mainLua: SHARED_MAIN_LUA,
    vertexShader: DEFAULT_CUSTOM_EFFECT_FULLSCREEN_VERTEX,
    fragmentShader: PARAMETER_DEMO_FRAGMENT,
    effectParams: {
      intensity: {
        type: 'number',
        default: 1,
        min: 0,
        max: 2,
        step: 0.05,
        precision: 2,
      },
      angle: {
        type: 'angle',
        default: 0,
        min: -180,
        max: 180,
        step: 1,
        precision: 0,
      },
      invert: {
        type: 'boolean',
        default: false,
      },
      palette: {
        type: 'enum',
        default: 'neon',
        options: [
          { value: 'neon', label: 'Neon' },
          { value: 'sunset', label: 'Sunset' },
          { value: 'mono', label: 'Mono' },
        ],
      },
      tint: {
        type: 'text',
        default: '#22d3ee',
        description: 'Hex color, for example #22d3ee',
      },
    },
  },
  {
    id: 'image-sampler',
    nameKey: 'media.customEffectPresets.imageSampler.name',
    descriptionKey: 'media.customEffectPresets.imageSampler.description',
    mainLua: IMAGE_SAMPLER_MAIN_LUA,
    vertexShader: DEFAULT_CUSTOM_EFFECT_FULLSCREEN_VERTEX,
    fragmentShader: IMAGE_SAMPLER_FRAGMENT,
    imageAssets: [
      {
        path: 'assets/test-pattern.png',
        mimeType: 'image/png',
        bytes: IMAGE_SAMPLER_TEST_PATTERN,
      },
    ],
    effectParams: {
      strength: {
        type: 'number',
        default: 0.6,
        min: 0,
        max: 1,
        step: 0.05,
        precision: 2,
      },
    },
  },
  {
    id: 'blank',
    nameKey: 'media.customEffectPresets.blank.name',
    descriptionKey: 'media.customEffectPresets.blank.description',
    mainLua: SHARED_MAIN_LUA,
    vertexShader: DEFAULT_CUSTOM_EFFECT_FULLSCREEN_VERTEX,
    fragmentShader: BLANK_FRAGMENT,
  },
]

export function getCustomEffectPreset(presetId: string): CustomEffectPreset | undefined {
  return CUSTOM_EFFECT_PRESETS.find((preset) => preset.id === presetId)
}

/** 生成初始化效果包的文件映射。键为相对效果根目录的包内路径。 */
export function createCustomEffectPresetFiles(
  preset: CustomEffectPreset = CUSTOM_EFFECT_PRESETS[0],
): Record<string, string> {
  const presetFiles = {
    'main.lua': preset.mainLua,
    'shaders/fullscreen.vert': preset.vertexShader,
    'shaders/effect.frag': preset.fragmentShader,
  }
  const imageFiles = preset.imageAssets?.map((asset) => asset.path) ?? []
  const config: CustomEffectConfig = {
    ...DEFAULT_CUSTOM_EFFECT_CONFIG,
    files: [...Object.keys(presetFiles), ...imageFiles],
    ...(preset.effectParams ? { params: { ...preset.effectParams } } : {}),
  }

  return {
    'config.json': `${JSON.stringify(config, null, 2)}\n`,
    ...presetFiles,
  }
}

/** 预设附带的图片资产；新建效果包时按 path 导入为 media。 */
export function createCustomEffectPresetImageAssets(
  preset: CustomEffectPreset = CUSTOM_EFFECT_PRESETS[0],
): readonly CustomEffectPresetImageAsset[] {
  return preset.imageAssets ?? []
}

/** 兼容首版调用点：默认使用霓虹脉冲预设。 */
export function createDefaultCustomEffectFiles(): Record<string, string> {
  return createCustomEffectPresetFiles()
}
