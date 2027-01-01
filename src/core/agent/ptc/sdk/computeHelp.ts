import {
  localMethods,
  localForms,
  dtypes,
  localSignatures,
  cvConstants,
  type LocalMethod,
} from '../shared/computeManifest'
import { definitions } from '../shared/sdk.generated'

export const localTypes: Record<string, string> = {
  DebugPreview: `type DebugPreview =
  | { type: 'Object' | 'null' | 'undefined' | 'string' | 'boolean' | 'number' | 'bigint' | 'symbol' | 'function', preview: JsonValue }
  | { type: 'Array', length: number, sample: JsonValue[] }
  | { type: 'NDArray' | 'Released NDArray', shape: number[], size: number, dtype: string, sample?: (number | boolean | string)[] }
  | { type: 'Frame' | 'Mat' | 'Released Frame' | 'Released Mat', width: number, height: number, layout: string }`,
  DebugMemory:
    'type DebugMemory = { jsBytes: number, mediaBytes: number, images: number, arrays: number }',
  Gray8: 'type Gray8 = DisplayImage // 单通道 8 位灰度图，像素 0–255',
  Color: 'type Color = number | [number,number,number,number] // 灰度值或 [r,g,b,a]',
  Rect: 'type Rect = { x: number, y: number, width: number, height: number }',
  Component: 'type Component = Rect & { label: number, area: number, center: Point }',
  Contour:
    'type Contour = { box: Rect, area: number, perimeter: number, points: Point[], pointsTruncated: boolean }',
  KeyPoint:
    'type KeyPoint = Point & { response: number, size: number, angle: number, octave: number }',
  CircleOptions:
    'type CircleOptions = { minDist?: number, param1?: number, param2?: number, minRadius?: number, maxRadius?: number, limit?: number }',
  Shape: 'type Shape = number | number[] // 1–8 维，通常为正整数',
  NumericList: 'type NumericList = (number | boolean | NumericList)[] // 非空、规则，最多 8 维',
  DType: 'type DType = ' + dtypes.map((v) => JSON.stringify(v)).join(' | '),
  DisplayImage: definitions.DisplayImage! + ' // 只读图像句柄，含 width、height',
  ImageMat: definitions.ImageMat! + ' // OpenCV 返回的图像句柄，不能手工构造',
  NDArrayRef:
    definitions.NDArrayRef! +
    ' // 数组句柄。outputText(a) 查看 shape、size 和 dtype。释放或本次脚本结束后失效。',
  PositiveInt: definitions.PositiveInt!,
  Int: definitions.Int!,
  Point: definitions.Point!,
  Frame: definitions.Frame!,
  JsonValue: definitions.JsonValue!,
  JsonObject: definitions.JsonObject!,
}

const constants: Record<keyof typeof cvConstants, string> = {
  COLOR_RGBA2GRAY: 'RGBA 转灰度',
  COLOR_GRAY2RGBA: '灰度转 RGBA',
  INTER_NEAREST: '最近邻插值',
  INTER_LINEAR: '双线性插值',
  INTER_CUBIC: '双三次插值',
  INTER_AREA: '像素区域插值',
  THRESH_BINARY: '普通二值化',
  THRESH_BINARY_INV: '反向二值化',
  THRESH_OTSU: '大津法自动选阈值',
  TM_SQDIFF: '平方差，分数越小越好',
  TM_CCOEFF_NORMED: '归一化相关系数，分数越大越好',
  MORPH_RECT: '矩形核',
  MORPH_CROSS: '十字核',
  MORPH_ELLIPSE: '椭圆核',
  MORPH_OPEN: '开运算',
  MORPH_CLOSE: '闭运算',
  MORPH_GRADIENT: '形态学梯度',
  MORPH_TOPHAT: '顶帽',
  MORPH_BLACKHAT: '黑帽',
}

// 只展开当前签名实际引用的结构，保持模块索引简短。
export function referencedTypes(signature: string) {
  const found = new Set<string>()
  function collect(text: string) {
    for (const name of text.match(/\b\w+\b/g) ?? []) {
      if (!found.has(name) && Object.hasOwn(localTypes, name)) {
        found.add(name)
        collect(localTypes[name]!)
      }
    }
  }
  collect(signature)
  return [...found]
}

const methods = Object.keys(localMethods) as LocalMethod[]
function methodPage(name: LocalMethod) {
  const forms = localForms(name)
  const names = referencedTypes(forms.join(' '))
  const spec = localMethods[name]!
  const resource =
    name.startsWith('cv.') && (spec.result === 'ImageMat' || spec.result === 'Gray8')
      ? '图像结果为新句柄，原图不变。用完调用 cv.release。'
      : spec.result.includes('NDArrayRef')
        ? '数组句柄仅在本次脚本有效，用完调用 np.release。outputText 只显示句柄的元数据。'
        : ''
  return [
    ...forms.map((form) => name + form),
    spec.note + resource,
    ...names.map((t) => localTypes[t]),
    '示例 ' + spec.example,
  ].join('\n')
}

// 分类名只用于帮助导航。np.array 和 np.fft 已是可直接查询的函数。
const sections = [
  [
    'cv.filter',
    '颜色与滤波',
    'cvtColor blur GaussianBlur Canny threshold equalizeHist sharpen medianBlur',
  ],
  ['cv.draw', '绘制', 'line rectangle circle putText drawContours'],
  ['cv.transform', '几何变换', 'crop resize rotate warpAffine warpPerspective remap'],
  [
    'cv.segmentation',
    '形态学与分割',
    'erode dilate morphologyEx connectedComponents watershed grabCut',
  ],
  ['cv.contour', '轮廓与几何检测', 'findContours minAreaRect HoughLines HoughLinesP HoughCircles'],
  ['cv.feature', '角点与特征', 'cornerHarris FAST AKAZE BRISK matchFeatures'],
  ['cv.tracking', '模板匹配与光流', 'matchTemplate calcOpticalFlowPyrLK calcOpticalFlowFarneback'],
  ['cv.resource', '复制、拼接与资源', 'clone release asMat hconcat vconcat'],
  [
    'np.arrays',
    '数组与内存',
    'array asarray zeros ones full eye arange linspace size tolist release',
  ],
  [
    'np.indexing',
    '形状与索引',
    'slice reshape transpose where extract flip concatenate stack split',
  ],
  ['np.fourier', '傅里叶与复数', 'fft ifft fft2 ifft2 real imag'],
  ['np.statistics', '统计', 'mean std var min max sum percentile histogram cov corrcoef average'],
  [
    'np.sorting',
    '比较与排序',
    'greater less equal greater_equal less_equal not_equal sort argsort argmin argmax',
  ],
  ['np.math', '数值运算', 'add subtract multiply divide abs sqrt power sin cos exp log matmul'],
  ['np.linalg', '线性代数', ''],
  ['np.random', '随机采样', ''],
] as const

const directories = sections.map(([key, label, members]) => {
  const module = key.split('.')[0]!
  const names = members
    ? members.split(' ').map((name) => module + '.' + name)
    : methods.filter((name) => name.startsWith(key + '.'))
  return { module, key, label, names }
})

const debug = methods.filter((name) => name.startsWith('debug.'))
const constantNames = Object.keys(cvConstants) as (keyof typeof cvConstants)[]

export function computePage(name: string, allow: (name: string) => boolean) {
  if (Object.hasOwn(localMethods, name))
    return allow(name) ? methodPage(name as LocalMethod) : undefined
  if (name === 'cv' || name === 'np') {
    const lines = directories
      .filter(({ module, names }) => module === name && names.some(allow))
      .map(({ key, label }) => key + ' · ' + label)
    if (!lines.length) return
    if (name === 'cv') lines.push('cv.constants · 常量')
    return lines.join('\n')
  }
  const group = name === 'debug' ? debug : directories.find(({ key }) => key === name)?.names
  if (group) {
    const visible = group.filter(allow)
    if (visible.length)
      return visible.map((key) => key + '(' + localSignatures[key]!.form + ')').join('\n')
    return
  }
  if (!name.startsWith('cv.')) return
  const key = name.slice(3) as keyof typeof cvConstants
  if (name !== 'cv.constants' && !Object.hasOwn(cvConstants, key)) return
  if (!directories.some(({ module, names }) => module === 'cv' && names.some(allow))) return
  if (name === 'cv.constants')
    return constantNames.map((k) => 'cv.' + k + ' · ' + constants[k]).join('\n')
  return name + ' = ' + cvConstants[key] + ' · ' + constants[key]
}
