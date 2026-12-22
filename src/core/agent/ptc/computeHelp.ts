import {
  localMethods,
  localForms,
  dtypes,
  computeNotes,
  localSignatures,
  cvConstants,
  type LocalMethod,
} from './computeManifest'
import { definitions } from './sdk.generated'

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
    ' // 数组句柄。print(a) 查看 shape、size 和 dtype。释放或环境重置后失效。',
  PositiveInt: definitions.PositiveInt!,
  Int: definitions.Int!,
  Point: definitions.Point!,
  Frame: definitions.Frame!,
  JsonValue: definitions.JsonValue!,
  JsonObject: definitions.JsonObject!,
}

const types = localTypes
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
function referencedTypes(signature: string) {
  const found = new Set<string>()
  function collect(text: string) {
    for (const name of text.match(/\b\w+\b/g) ?? []) {
      if (!found.has(name) && Object.hasOwn(types, name)) {
        found.add(name)
        collect(types[name]!)
      }
    }
  }
  collect(signature)
  return [...found]
}

const methods = Object.keys(localMethods) as LocalMethod[]
const details = methods.map((name) => {
  const spec = localMethods[name]!
  const signature = localForms(name)
    .map((form) => name + form)
    .join('\n')
  const names = referencedTypes(signature)
  const resource =
    name.startsWith('cv.') && (spec.result === 'ImageMat' || spec.result === 'Gray8')
      ? '图像结果为新句柄，原图不变。'
      : spec.result.includes('NDArrayRef')
        ? '数组句柄仅在当前环境有效，print 句柄只显示元数据。'
        : ''
  const page = [
    signature,
    spec.note + resource,
    ...names.map((t) => types[t]),
    '示例 ' + spec.example,
  ].join('\n')
  return { name, page, names }
})

const categories = new Map<string, string>()
function group(prefix: string, label: string, names: string) {
  for (const method of names.split(' ')) categories.set(prefix + '.' + method, label)
}
group(
  'cv',
  '颜色与滤波',
  'cvtColor blur GaussianBlur Canny threshold equalizeHist sharpen medianBlur',
)
group('cv', '绘制', 'line rectangle circle putText drawContours')
group('cv', '几何变换', 'crop resize rotate warpAffine warpPerspective remap')
group('cv', '形态学与分割', 'erode dilate morphologyEx connectedComponents watershed grabCut')
group('cv', '轮廓与几何检测', 'findContours minAreaRect HoughLines HoughLinesP HoughCircles')
group('cv', '角点与特征', 'cornerHarris FAST AKAZE BRISK matchFeatures')
group('cv', '模板与光流', 'matchTemplate calcOpticalFlowPyrLK calcOpticalFlowFarneback')
group('cv', '复制、拼接与资源', 'clone release asMat hconcat vconcat')
group('np', '数组与内存', 'array asarray zeros ones full eye arange linspace size tolist release')
group('np', '形状与索引', 'slice reshape transpose where extract flip concatenate stack split')
group('np', '傅里叶与复数', 'fft ifft fft2 ifft2 real imag')
group('np', '统计', 'mean std var min max sum percentile histogram cov corrcoef average')
group(
  'np',
  '比较与排序',
  'greater less equal greater_equal less_equal not_equal sort argsort argmin argmax',
)
group('np', '数值运算', 'add subtract multiply divide abs sqrt power sin cos exp log matmul')
group('debug', '本地调试', 'inspect assert memory')
function category(name: LocalMethod) {
  if (name.startsWith('np.linalg.')) return '线性代数'
  if (name.startsWith('np.random.')) return '随机采样'
  return categories.get(name) ?? '其他'
}

export function addComputeHelp(
  pages: Record<string, string>,
  allow: (name: LocalMethod) => boolean,
) {
  const visible: LocalMethod[] = []
  for (const { name, page, names } of details) {
    if (!allow(name)) continue
    visible.push(name)
    pages[name] = page
    for (const key of names) pages[key] = types[key]!
  }
  if (visible.some((n) => n.startsWith('cv.'))) {
    for (const name of Object.keys(cvConstants) as (keyof typeof cvConstants)[]) {
      pages['cv.' + name] = 'cv.' + name + ' = ' + cvConstants[name] + ' · ' + constants[name]
    }
  }
  for (const mod of ['cv', 'np', 'np.linalg', 'np.random', 'debug'] as const) {
    const list = visible.filter((n) => n.startsWith(mod + '.'))
    if (!list.length) continue
    const groups = new Map<string, string[]>()
    for (const name of list) {
      const label = category(name)
      const members = groups.get(label) ?? []
      members.push(name + '(' + localSignatures[name]!.form + ')')
      groups.set(label, members)
    }
    const compact = Array.from(groups, ([label, items]) => '【' + label + '】' + items.join('、'))
    pages[mod] = [
      computeNotes[mod === 'cv' || mod === 'debug' ? mod : 'np'],
      '查询详情用 help("' + list[0] + '")',
      ...compact,
    ].join('\n')
  }
  return visible
}
