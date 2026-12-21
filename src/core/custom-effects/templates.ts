import type { CustomEffectConfig, CustomEffectParamDefinition } from './types'

export const DEFAULT_CUSTOM_EFFECT_CONFIG: CustomEffectConfig = {
  schemaVersion: 3,
  entry: 'main.js',
  files: ['main.js', 'shaders/fullscreen.vert', 'shaders/effect.frag'],
}

export const DEFAULT_CUSTOM_EFFECT_FULLSCREEN_VERTEX = `#version 300 es
in vec2 a_position;
out vec2 v_uv;

void main() {
  v_uv = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`

const FULLSCREEN_SETUP = `export function setup() {
  const vertices = rg.vertexBuffer({
    data: [-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1],
    type: 'float32'
  })
  const quad = rg.mesh({
    vertexBuffers: { position: vertices },
    vertexCount: 6,
    attributes: { position: { components: 2, type: 'float32' } }
  })
  rg.program('effect', {
    vertex: 'shaders/fullscreen.vert',
    fragment: 'shaders/effect.frag'
  })
  const mainInput = rg.externalTexture('MAIN_INPUT')
`

const FULLSCREEN_MAIN_JS =
  FULLSCREEN_SETUP +
  `  const draw = rg.outputTarget().addDrawCell('effect', {
    mesh: quad,
    program: 'effect',
    textures: { u_input: mainInput }
  })
  return { draw }
}

`

const SPOTLIGHT_MAIN_JS =
  FULLSCREEN_MAIN_JS +
  `export function render(ctx, { draw }) {
  const t = ctx.subjectTracks.target
  const light = t?.active
    ? [t.u, t.v, Math.hypot(t.width, t.height) * (ctx.params.scale ?? 1.2) / 2]
    : [0, 0, 0]
  draw.setUniform('u_light', { type: 'vec3', value: light })
}
`

const SPOTLIGHT_FRAGMENT = `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_input;
uniform vec3 u_light;
out vec4 outColor;

void main() {
  vec4 base = texture(u_input, v_uv);
  if (u_light.z <= 0.0) {
    outColor = base;
    return;
  }
  vec2 delta = (v_uv - u_light.xy) * vec2(textureSize(u_input, 0));
  float edge = smoothstep(0.8 * u_light.z, u_light.z, length(delta));
  outColor = vec4(base.rgb * (1.0 - 0.6 * edge), base.a);
}
`
const BLANK_MAIN_JS =
  FULLSCREEN_MAIN_JS +
  `export function render(ctx, { draw }) {
  // 直通模板无需逐帧更新。
}
`

const BLANK_FRAGMENT = `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_input;
out vec4 outColor;

void main() {
  vec4 base = texture(u_input, v_uv);
  outColor = base;
}
`

const PARAMETER_DEMO_FRAGMENT = `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_input;
uniform sampler2D u_pattern;
uniform sampler2D u_lut;
uniform float u_lut_size;
uniform float u_lut_mix;
uniform float u_pattern_mix;
uniform float u_progress;
uniform float u_time;
uniform float u_intensity;
uniform float u_angle;
uniform float u_invert;
uniform float u_palette;
uniform vec3 u_tint;
out vec4 outColor;

// 3D LUT 查表：按蓝色通道找到相邻两片，片内双线性取样后插值。
vec3 sampleLutSlice(vec2 rg, float slice) {
  float n = u_lut_size;
  vec2 uv = vec2(
    (slice * n + clamp(rg.x, 0.0, 1.0) * (n - 1.0) + 0.5) / (n * n),
    (clamp(rg.y, 0.0, 1.0) * (n - 1.0) + 0.5) / n
  );
  return texture(u_lut, uv).rgb;
}

vec3 applyLut(vec3 color) {
  float n = u_lut_size;
  float blue = clamp(color.b, 0.0, 1.0) * (n - 1.0);
  float low = floor(blue);
  float high = min(low + 1.0, n - 1.0);
  return mix(sampleLutSlice(color.rg, low), sampleLutSlice(color.rg, high), blue - low);
}

void main() {
  vec4 base = texture(u_input, v_uv);

  // 包内 .cube 资产：rg.lut 解析出的 3D LUT，按 u_lut_mix 与主屏混合。
  vec3 graded = applyLut(clamp(base.rgb, 0.0, 1.0));
  vec3 color = mix(base.rgb, graded, clamp(u_lut_mix, 0.0, 1.0));

  // 包内图片资产：rg.imageTexture 采样的测试图案，按 alpha 与 u_pattern_mix 叠加。
  vec4 pattern = texture(u_pattern, v_uv);
  color = mix(color, pattern.rgb, clamp(u_pattern_mix, 0.0, 1.0) * pattern.a);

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
  color += accent * halo * 0.16 * u_intensity;
  color += accent * ring * u_intensity * (0.55 + 0.45 * sweep);
  color = mix(color, color * (0.85 + 0.3 * accent), 0.35 * u_intensity);
  color = mix(color, vec3(1.0) - color, clamp(u_invert, 0.0, 1.0) * 0.65);
  float grain = fract(sin(dot(v_uv * 512.0 + u_time, vec2(12.9898, 78.233))) * 43758.5453);
  color += (grain - 0.5) * 0.035 * u_intensity;
  outColor = vec4(clamp(color, 0.0, 1.0), base.a);
}
`

/**
 * 交叉淡化转场：两个纹理槽位（from / to）由宿主按被拖入的时间轴片段注入。
 * 槽位未绑定、失效或播放头不在源片段范围时，采样到的是 1×1 透明黑。
 */
const CROSSFADE_TRANSITION_MAIN_JS =
  FULLSCREEN_SETUP +
  `  const draw = rg.outputTarget().addDrawCell('transition', {
    mesh: quad,
    program: 'effect',
    textures: {
      u_from: rg.externalTexture('from'),
      u_to: rg.externalTexture('to'),
      u_main: mainInput
    }
  })
  return { draw }
}

export function render(ctx, { draw }) {
  const set = (name, value) => draw.setUniform(name, { type: 'float', value })
  const aspect = ctx.width / Math.max(1, ctx.height)
  set('u_progress', ctx.progress)
  set('u_mode', ({ crossfade: 0, slide: 1, wipe: 2, zoom: 3 })[ctx.params.mode] ?? 0)
  set('u_softness', ctx.params.softness ?? 0.08)
  set('u_canvas_aspect', aspect)
  for (const key of ['from', 'to']) {
    const slot = ctx.slots[key]
    set('u_' + key + '_aspect', slot?.active && slot.height > 0 ? slot.width / slot.height : aspect)
    set('u_' + key + '_active', slot?.active ? 1 : 0)
  }
}
`

const CROSSFADE_TRANSITION_FRAGMENT = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_from;
uniform sampler2D u_to;
uniform sampler2D u_main;
uniform float u_progress;
uniform float u_mode;
uniform float u_softness;
uniform float u_canvas_aspect;
uniform float u_from_aspect;
uniform float u_to_aspect;
uniform float u_from_active;
uniform float u_to_active;

// 保持源画面比例填满画布（cover），避免不同分辨率的槽位被拉伸。
vec2 coverUv(vec2 uv, float sourceAspect) {
  if (sourceAspect > u_canvas_aspect) {
    float scale = u_canvas_aspect / max(sourceAspect, 0.0001);
    return vec2(0.5 + (uv.x - 0.5) * scale, uv.y);
  }
  float scale = sourceAspect / max(u_canvas_aspect, 0.0001);
  return vec2(uv.x, 0.5 + (uv.y - 0.5) * scale);
}

vec4 sampleFrom(vec2 uv) {
  if (u_from_active < 0.5) return vec4(0.0);
  return texture(u_from, coverUv(uv, u_from_aspect));
}

vec4 sampleTo(vec2 uv) {
  if (u_to_active < 0.5) return vec4(0.0);
  return texture(u_to, coverUv(uv, u_to_aspect));
}

void main() {
  float t = clamp(u_progress, 0.0, 1.0);
  vec4 fromColor = sampleFrom(v_uv);
  vec4 toColor = sampleTo(v_uv);
  vec4 result;

  if (u_mode < 0.5) {
    // 交叉淡化
    float k = smoothstep(0.0, 1.0, clamp((t - 0.5) / max(u_softness, 0.0001) + 0.5, 0.0, 1.0));
    result = mix(fromColor, toColor, k);
  } else if (u_mode < 1.5) {
    // 横向推拉：B 从右侧滑入覆盖 A，A 同时向左让位
    vec2 fromUv = vec2(v_uv.x + t, v_uv.y);
    vec2 toUv = vec2(v_uv.x - (1.0 - t), v_uv.y);
    result = toUv.x >= 0.0 ? sampleTo(toUv) : sampleFrom(fromUv);
  } else if (u_mode < 2.5) {
    // 扫除：左 A 右 B，分割线从右边界向左推进，边缘带宽 band
    float band = max(u_softness, 0.0001);
    float boundary = 1.0 - t;
    float mask = smoothstep(boundary - band, boundary + band, v_uv.x);
    result = mix(fromColor, toColor, mask);
  } else {
    // 缩放溶解：A 放大淡出，B 从中心放大进入
    vec2 center = vec2(0.5) + (v_uv - 0.5) / mix(1.0, 0.6, t);
    result = mix(sampleFrom(center) * (1.0 - t), sampleTo(center), t);
  }

  // 两个槽位都不可用时回落到主屏，避免转场片段范围内整块透明。
  if (u_from_active < 0.5 && u_to_active < 0.5) {
    result = texture(u_main, v_uv);
  }

  outColor = result;
}
`

/**
 * 参数演示：一份包同时演示五类效果参数（number / angle / boolean / enum / text）、
 * 包内图片资产（rg.imageTexture）和包内 .cube 二进制资产（rg.lut）。
 */
const PARAMETER_DEMO_MAIN_JS =
  FULLSCREEN_SETUP +
  `  const pattern = rg.imageTexture('pattern', {
    source: 'assets/test-pattern.png',
    minFilter: 'linear',
    magFilter: 'linear',
    wrapS: 'repeat',
    wrapT: 'repeat'
  })
  const lut = rg.lut('cinematic', { source: 'assets/cinematic.cube' })
  const draw = rg.outputTarget().addDrawCell('effect', {
    mesh: quad,
    program: 'effect',
    textures: { u_input: mainInput, u_pattern: pattern, u_lut: lut }
  })
  return { draw, lut }
}

function parseHexColor(value) {
  const hex = value.replace(/^#/, '')
  if (!/^[0-9a-f]{6}$/i.test(hex)) return [0.13, 0.83, 0.93]
  return [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
}

export function render(ctx, { draw, lut }) {
  const p = ctx.params
  const float = value => ({ type: 'float', value })
  draw.update({
    uniforms: {
      u_progress: float(ctx.progress),
      u_time: float(ctx.time),
      u_intensity: float(p.intensity ?? 1),
      u_lut_mix: float(p.lutMix ?? 0.6),
      u_pattern_mix: float(p.patternMix ?? 0.35),
      u_lut_size: float(lut.size),
      u_angle: float((p.angle ?? 0) * Math.PI / 180),
      u_invert: float(p.invert ? 1 : 0),
      u_palette: float(p.palette === 'sunset' ? 1 : p.palette === 'mono' ? 2 : 0),
      u_tint: { type: 'vec3', value: parseHexColor(p.tint ?? '#22d3ee') }
    }
  })
}
`

/** 演示用测试图案（64×64 PNG），新建效果包时导入为 media 资产。 */
const IMAGE_DEMO_TEST_PATTERN_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAA4ElEQVR42u3bsQ3CMBAAQAcxBH2aNN4AJNiASagomIMJYJIUYYJQ0LABFGwQFkBBihUF4fs2+sg6+fUfKy66qupCQjwXh2vf89Vx2Zvf7C4hJT/EfUxZ/yxkHgAAAAAAIOeYp75g7D7/Nb+2AwAAAAAAAIChc8DU3/PJ+ZuQtH4lAAAAAAAAMo6iau/tT/f5kfOVAAAAAAAAyHkOeKxP7T/3eecBSgAAAAAAADgPsAMAAAAAAACAD3PAtku6L9C8zpP+X3CLpfsCAAAAAAAAQMjzvkCoSzsAAAAAAAAAGBZv79FW8AtOz/MAAAAASUVORK5CYII='

const IMAGE_DEMO_TEST_PATTERN = Uint8Array.from(atob(IMAGE_DEMO_TEST_PATTERN_BASE64), (char) =>
  char.charCodeAt(0),
)

/** 演示用青橙 3D LUT（.cube 文本），新建效果包时导入为 binary 资产。 */
function createCinematicLutCube(size = 8): string {
  const lines = [
    'TITLE "Cinematic Teal Orange"',
    `LUT_3D_SIZE ${size}`,
    'DOMAIN_MIN 0 0 0',
    'DOMAIN_MAX 1 1 1',
  ]
  const clamp = (value: number) => Math.min(1, Math.max(0, value))
  const contrast = (value: number) => clamp((value - 0.5) * 1.3 + 0.5)
  const saturate = (value: number, luma: number) => clamp(luma + (value - luma) * 1.12)

  for (let blueIndex = 0; blueIndex < size; blueIndex += 1) {
    for (let greenIndex = 0; greenIndex < size; greenIndex += 1) {
      for (let redIndex = 0; redIndex < size; redIndex += 1) {
        const red = redIndex / (size - 1)
        const green = greenIndex / (size - 1)
        const blue = blueIndex / (size - 1)
        const luma = red * 0.2126 + green * 0.7152 + blue * 0.0722
        const shadows = 1 - luma
        const highlights = luma
        const gradedRed = contrast(saturate(red, luma))
        const gradedGreen = contrast(saturate(green, luma))
        const gradedBlue = contrast(saturate(blue, luma))
        const outRed = clamp(gradedRed - shadows * 0.08 + highlights * 0.1)
        const outGreen = clamp(gradedGreen + (luma - 0.5) * 0.04)
        const outBlue = clamp(gradedBlue + shadows * 0.12 - highlights * 0.08)
        lines.push(`${outRed.toFixed(6)} ${outGreen.toFixed(6)} ${outBlue.toFixed(6)}`)
      }
    }
  }

  return `${lines.join('\n')}\n`
}

const CINEMATIC_LUT_BYTES = new TextEncoder().encode(createCinematicLutCube())

export interface CustomEffectPresetImageAsset {
  /** 包内相对路径，需同时出现在 config.files。 */
  path: string
  mimeType: string
  bytes: Uint8Array
}

export interface CustomEffectPresetBinaryAsset {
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
  mainJs: string
  vertexShader: string
  fragmentShader: string
  /** 新建效果包时作为 media 资产导入的图片。 */
  imageAssets?: readonly CustomEffectPresetImageAsset[]
  /** 新建效果包时作为 binary 资产导入的二进制文件（LUT 等）。 */
  binaryAssets?: readonly CustomEffectPresetBinaryAsset[]
  /** 新建效果项时写入 config.json 的默认参数。 */
  effectParams?: Record<string, CustomEffectParamDefinition>
}

export const DEFAULT_CUSTOM_EFFECT_PRESET_ID = 'parameter-demo'

/** 内置预设也可作为自建效果包的起点。 */
export const CUSTOM_EFFECT_PRESETS: readonly CustomEffectPreset[] = [
  {
    id: 'parameter-demo',
    nameKey: 'media.customEffectPresets.parameterDemo.name',
    descriptionKey: 'media.customEffectPresets.parameterDemo.description',
    mainJs: PARAMETER_DEMO_MAIN_JS,
    vertexShader: DEFAULT_CUSTOM_EFFECT_FULLSCREEN_VERTEX,
    fragmentShader: PARAMETER_DEMO_FRAGMENT,
    imageAssets: [
      {
        path: 'assets/test-pattern.png',
        mimeType: 'image/png',
        bytes: IMAGE_DEMO_TEST_PATTERN,
      },
    ],
    binaryAssets: [
      {
        path: 'assets/cinematic.cube',
        mimeType: 'text/plain',
        bytes: CINEMATIC_LUT_BYTES,
      },
    ],
    effectParams: {
      intensity: {
        type: 'number',
        default: 1,
        min: 0,
        max: 2,
        step: 0.05,
        precision: 2,
      },
      lutMix: {
        type: 'number',
        default: 0.6,
        min: 0,
        max: 1,
        step: 0.05,
        precision: 2,
      },
      patternMix: {
        type: 'number',
        default: 0.35,
        min: 0,
        max: 1,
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
    id: 'crossfade-transition',
    nameKey: 'media.customEffectPresets.crossfadeTransition.name',
    descriptionKey: 'media.customEffectPresets.crossfadeTransition.description',
    mainJs: CROSSFADE_TRANSITION_MAIN_JS,
    vertexShader: DEFAULT_CUSTOM_EFFECT_FULLSCREEN_VERTEX,
    fragmentShader: CROSSFADE_TRANSITION_FRAGMENT,
    effectParams: {
      from: {
        type: 'texture',
        label: '起始画面',
        description: '拖入前置视频或图片片段',
      },
      to: {
        type: 'texture',
        label: '结束画面',
      },
      mode: {
        type: 'enum',
        default: 'crossfade',
        options: [
          { value: 'crossfade', label: '交叉淡化' },
          { value: 'slide', label: '横向推拉' },
          { value: 'wipe', label: '扫除' },
          { value: 'zoom', label: '缩放溶解' },
        ],
      },
      softness: {
        type: 'number',
        default: 0.08,
        min: 0,
        max: 0.5,
        step: 0.01,
        precision: 2,
      },
    },
  },
  {
    id: 'subject-spotlight',
    nameKey: 'media.customEffectPresets.subjectSpotlight.name',
    descriptionKey: 'media.customEffectPresets.subjectSpotlight.description',
    mainJs: SPOTLIGHT_MAIN_JS,
    vertexShader: DEFAULT_CUSTOM_EFFECT_FULLSCREEN_VERTEX,
    fragmentShader: SPOTLIGHT_FRAGMENT,
    effectParams: {
      target: { type: 'subjectTrack', label: '跟踪目标' },
      scale: {
        type: 'number',
        label: '光圈大小',
        default: 1.2,
        min: 0.5,
        max: 3,
        step: 0.05,
        precision: 2,
      },
    },
  },
  {
    id: 'blank',
    nameKey: 'media.customEffectPresets.blank.name',
    descriptionKey: 'media.customEffectPresets.blank.description',
    mainJs: BLANK_MAIN_JS,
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
    'main.js': preset.mainJs,
    'shaders/fullscreen.vert': preset.vertexShader,
    'shaders/effect.frag': preset.fragmentShader,
  }
  const imageFiles = preset.imageAssets?.map((asset) => asset.path) ?? []
  const binaryFiles = preset.binaryAssets?.map((asset) => asset.path) ?? []
  const config: CustomEffectConfig = {
    ...DEFAULT_CUSTOM_EFFECT_CONFIG,
    files: [...Object.keys(presetFiles), ...imageFiles, ...binaryFiles],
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

/** 预设附带的二进制资产；新建效果包时按 path 导入为 binary。 */
export function createCustomEffectPresetBinaryAssets(
  preset: CustomEffectPreset = CUSTOM_EFFECT_PRESETS[0],
): readonly CustomEffectPresetBinaryAsset[] {
  return preset.binaryAssets ?? []
}

/** 兼容首版调用点：默认使用霓虹脉冲预设。 */
export function createDefaultCustomEffectFiles(): Record<string, string> {
  return createCustomEffectPresetFiles()
}
