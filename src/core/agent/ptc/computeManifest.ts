// 每项同时提供参数签名、返回结构、约束和可执行示例。参数用逗号分隔，复合类型使用命名别名。
function method(params: string, result: string, note: string, example: string) {
  return { params, result, note, example }
}

export const resultLimit = { min: 1, max: 128, default: 32 } as const
export const dtypes = ['uint8', 'int32', 'float32', 'float64', 'bool'] as const
const limit =
  `limit 为 ${resultLimit.min}–${resultLimit.max} 的整数，默认 ${resultLimit.default}。` +
  'total 是截断前总数，truncated 表示是否截断。'
const draw =
  '坐标为 {x,y}。color 默认白色，灰度用 0–255 整数，RGBA 用四个 0–255 整数。thickness 默认 1，范围 1–128。'
const fill = draw + ' 传 -1 可填充。'
const interp =
  '插值默认 INTER_LINEAR (1)，支持 INTER_NEAREST (0)、INTER_CUBIC (2)、INTER_AREA (3)。'
const morph =
  '方核边长 k 为整数 1–63，默认 3。iterations 为整数 1–16，默认 1。shape 默认为 MORPH_RECT (0)，也支持 MORPH_CROSS (1)、MORPH_ELLIPSE (2)。'
const twoGray = '两幅 Gray8 灰度图宽高必须一致。'
const pointSet = '点为 {x,y}，原点在左上角，x 向右、y 向下。'
const mat = 'ImageMat'
const array = 'NDArrayRef'
function feature(name: string) {
  return method(
    'gray: Gray8, limit?: number',
    '{points: KeyPoint[], total: number, truncated: boolean}',
    name + ' 关键点，按 response 从高到低排列。' + limit,
    'print(cv.' + name + '(gray,8).points)',
  )
}
function joinImages(horizontal: boolean) {
  return method(
    'images: DisplayImage[]',
    mat,
    (horizontal ? '横向拼接，所有图像高度必须相同。' : '纵向拼接，所有图像宽度必须相同。') +
      '传一个非空数组，所有元素的像素布局必须一致。尺寸或类型不符抛 invalid_arguments。',
    horizontal
      ? 'show("水平拼接",cv.hconcat([gray,gray]))'
      : 'show("垂直拼接",cv.vconcat([gray,gray]))',
  )
}
function warp(affine: boolean) {
  return method(
    'src: DisplayImage, matrix: number[][], width?: number, height?: number, interpolation?: number',
    mat,
    (affine ? '仿射变换，传 2×3 数值矩阵。' : '透视变换，传 3×3 数值矩阵。') +
      '输出宽高为正整数，默认与原图相同。' +
      interp,
    affine
      ? 'show("仿射变换",cv.warpAffine(gray,[[1,0,4],[0,1,2]]))'
      : 'show("透视变换",cv.warpPerspective(gray,[[1,0,4],[0,1,2],[0,0,1]]))',
  )
}
const cv = {
  cvtColor: method(
    'src: DisplayImage, code: 11 | 9',
    mat,
    '仅支持 RGBA8 → Gray8 的 COLOR_RGBA2GRAY (11)，或 Gray8 → RGBA8 的 COLOR_GRAY2RGBA (9)。方向与输入不符时失败。',
    'const g=cv.cvtColor(rgba,cv.COLOR_RGBA2GRAY); show("灰度图",g)',
  ),
  blur: method(
    'src: DisplayImage, k: number',
    mat,
    '方形均值滤波。核边长 k 为整数 1–63。',
    'show("均值模糊",cv.blur(gray,3))',
  ),
  GaussianBlur: method(
    'src: DisplayImage, k: number, sigma?: number',
    mat,
    '高斯模糊。k 为 1–63 的奇数。sigma ≥ 0，默认 0，按核大小推算。',
    'show("高斯模糊",cv.GaussianBlur(gray,5,1.2))',
  ),
  Canny: method(
    'gray: Gray8, low: number, high: number',
    'Gray8',
    '灰度边缘检测，低阈值和高阈值均非负。返回单通道边缘图。',
    'show("边缘检测",cv.Canny(gray,50,150))',
  ),
  crop: method(
    'src: DisplayImage, x: number, y: number, width: number, height: number',
    mat,
    '截取矩形副本。左上角 x、y 为非负整数，宽高为正整数。右、下边界不含，超出原图抛 invalid_range。',
    'show("裁剪",cv.crop(gray,0,0,32,32))',
  ),
  resize: method(
    'src: DisplayImage, width: number, height: number, interpolation?: number',
    mat,
    '缩放到给定宽高，不自动保持比例。宽高为正整数，总像素最多 4000 万，另受内存限制。' + interp,
    'show("缩放",cv.resize(gray,64,64,cv.INTER_AREA))',
  ),
  clone: method(
    'src: DisplayImage',
    mat,
    '复制图像及其像素，返回可独立释放的新句柄。',
    'const copy=cv.clone(gray); show("副本",copy); cv.release(copy)',
  ),
  hconcat: joinImages(true),
  vconcat: joinImages(false),
  asMat: method(
    'uint8Array: NDArrayRef',
    mat,
    '将 uint8 数组复制为图像。仅支持 [高,宽] 灰度或 [高,宽,4] RGBA，其他形状或类型抛 invalid_content_type。',
    'show("零矩阵",cv.asMat(np.zeros([64,64],"uint8")))',
  ),
  line: method(
    'src: DisplayImage, p1: Point, p2: Point, color?: Color, thickness?: number',
    mat,
    '在副本上连接两端点。' + draw,
    'show("直线",cv.line(gray,{x:2,y:4},{x:35,y:22},255,2))',
  ),
  rectangle: method(
    'src: DisplayImage, p1: Point, p2: Point, color?: Color, thickness?: number',
    mat,
    '按两个对角点画矩形。' + fill,
    'show("矩形",cv.rectangle(gray,{x:5,y:8},{x:24,y:32},255,-1))',
  ),
  circle: method(
    'src: DisplayImage, center: Point, radius: number, color?: Color, thickness?: number',
    mat,
    '以 center 为圆心，radius 为正整数像素。' + fill,
    'show("圆形",cv.circle(rgba,{x:32,y:32},10,[255,0,0,255],2))',
  ),
  release: method(
    'image: DisplayImage',
    'void',
    '提前释放 Frame 或 Mat。后续使用或重复释放该句柄抛 invalid_handle。数组请用 np.release。',
    'const tmp=cv.clone(gray); cv.release(tmp)',
  ),
  threshold: method(
    'gray: Gray8, t: number, maxval?: number, mode?: 0 | 1 | 8',
    'Gray8',
    '阈值 t 和 maxval 均为 0–255，maxval 默认 255。模式默认 THRESH_BINARY (0)，还支持 THRESH_BINARY_INV (1)、THRESH_OTSU (8，自动选阈值)。直接返回二值图。',
    'const mask=cv.threshold(gray,128); show("二值掩码",mask)',
  ),
  findContours: method(
    'binary: Gray8, limit?: number',
    '{contours: Contour[], total: number, truncated: boolean}',
    '查找外轮廓，按面积降序排列。所有轮廓共用 2048 个点的预算。pointsTruncated 表示该轮廓的点不完整。' +
      limit,
    'const r=cv.findContours(binary,16); print(r.total,r.contours.slice(0,1))',
  ),
  matchTemplate: method(
    'gray: Gray8, template: Gray8, method?: 0 | 5',
    '{x: number, y: number, width: number, height: number, score: number}',
    '两张均为灰度图，模板宽高不能超过搜索图。x、y 是最佳匹配在搜索图中的左上角，width、height 为模板尺寸。默认 TM_SQDIFF (0)，score 越小越好。TM_CCOEFF_NORMED (5) 越大越好。',
    'const tpl=cv.crop(gray,10,10,16,16); print(cv.matchTemplate(gray,tpl,cv.TM_CCOEFF_NORMED))',
  ),
  calcOpticalFlowPyrLK: method(
    'grayA: Gray8, grayB: Gray8, points: Point[]',
    '({found: false} | {found: true, x: number, y: number, dx: number, dy: number, error: number})[]',
    '稀疏光流，从 A 跟踪到 B。' +
      twoGray +
      pointSet +
      ' 传 1–512 个点。按输入顺序返回，先检查 found。x、y 为 B 中位置，dx、dy 为 B 减 A。',
    'print(cv.calcOpticalFlowPyrLK(gray,next,[{x:40,y:45}]))',
  ),
  calcOpticalFlowFarneback: method(
    'grayA: Gray8, grayB: Gray8',
    array,
    '稠密光流。' + twoGray + ' 返回 float32 [高,宽,2]，每个像素为 A 到 B 的 [dx,dy]。',
    'const flow=cv.calcOpticalFlowFarneback(gray,next); print(np.tolist(np.slice(flow,"32","32",":")))',
  ),
  matchFeatures: method(
    'grayA: Gray8, grayB: Gray8, limit?: number',
    '{matches: {from: Point, to: Point, dx: number, dy: number, distance: number}[], total: number, truncated: boolean}',
    'ORB 双向匹配，按汉明距离由小到大排列。dx、dy 为 to 减 from。' + twoGray + limit,
    'print(cv.matchFeatures(gray,next,8))',
  ),
  erode: method(
    'src: DisplayImage, k?: number, iterations?: number, shape?: number',
    mat,
    '腐蚀，缩小亮区。' + morph,
    'show("腐蚀",cv.erode(binary,3))',
  ),
  dilate: method(
    'src: DisplayImage, k?: number, iterations?: number, shape?: number',
    mat,
    '膨胀，扩大亮区。' + morph,
    'show("膨胀",cv.dilate(binary,5,1,cv.MORPH_ELLIPSE))',
  ),
  morphologyEx: method(
    'src: DisplayImage, mode: 2 | 3 | 4 | 5 | 6, k?: number, iterations?: number, shape?: number',
    mat,
    '依次支持 MORPH_OPEN (2)、MORPH_CLOSE (3)、MORPH_GRADIENT (4)、MORPH_TOPHAT (5)、MORPH_BLACKHAT (6)。' +
      morph,
    'show("顶帽变换",cv.morphologyEx(gray,cv.MORPH_TOPHAT,15,1,cv.MORPH_ELLIPSE))',
  ),
  equalizeHist: method(
    'gray: Gray8',
    'Gray8',
    '对单通道灰度图做直方图均衡化，提升对比度。',
    'show("直方图均衡",cv.equalizeHist(gray))',
  ),
  sharpen: method(
    'src: DisplayImage, amount?: number',
    mat,
    '使用 3×3 高斯模糊做反锐化掩模。强度 0–10，默认 1。',
    'show("锐化",cv.sharpen(gray,1.5))',
  ),
  medianBlur: method(
    'src: DisplayImage, k?: number',
    mat,
    '中值滤波。核边长 k 为 3–31 的奇数，默认 3。',
    'show("中值滤波",cv.medianBlur(gray,5))',
  ),
  rotate: method(
    'src: DisplayImage, degrees: number',
    mat,
    '正角度顺时针。90° 或 270° 交换宽高，非直角绕中心旋转并保留画布尺寸，可能裁边。',
    'show("旋转",cv.rotate(gray,90))',
  ),
  warpAffine: warp(true),
  warpPerspective: warp(false),
  remap: method(
    'src: DisplayImage, mapX: NDArrayRef, mapY: NDArrayRef, interpolation?: number',
    mat,
    '两张同形二维坐标表转成 float32，指定输出各像素在原图中的 x、y。输出与表同尺寸。' + interp,
    'const x=np.array([[0,1],[0,1]]); show("重映射",cv.remap(gray,x,np.transpose(x)))',
  ),
  cornerHarris: method(
    'gray: Gray8, blockSize?: number, ksize?: number, k?: number',
    array,
    'Harris 角点响应，返回 float32 [高,宽]。blockSize 为整数 1–31，默认 2。ksize 为 1–63 的奇数，默认 3，建议 3–31。k 为 0–1，默认 0.04。',
    'print(np.max(cv.cornerHarris(gray)))',
  ),
  FAST: feature('FAST'),
  AKAZE: feature('AKAZE'),
  BRISK: feature('BRISK'),
  connectedComponents: method(
    'binary: Gray8, connectivity?: 4 | 8, limit?: number',
    '[NDArrayRef, {components: Component[], total: number, truncated: boolean}]',
    '非零像素为前景。connectivity 默认 8。' +
      limit +
      ' 越界抛 invalid_range。第 0 项为完整 int32 [高,宽] 标签图，背景标签 0。第 1 项按标签顺序列出非背景连通域，area 为像素数，center 为质心。',
    'const [labels,r]=cv.connectedComponents(binary,8,128); print(r.total,r.truncated,r.components.slice(0,3)); np.release(labels)',
  ),
  watershed: method(
    'src: DisplayImage, markers: NDArrayRef',
    array,
    '分水岭分割。markers 须为与图同尺寸的二维整数标记，0 为未知，正整数为种子，最大 2147483647。返回 int32 [高,宽]，边界为 -1。',
    'const seeds=np.asarray(binary,"int32"); print(cv.watershed(gray,seeds))',
  ),
  grabCut: method(
    'src: DisplayImage, rect: Rect, iterations?: number',
    'Gray8',
    '矩形框初始化前景分割。矩形须在图内，整数坐标，内外各至少 5 像素。iterations 为整数 1–10，默认 3。返回 0 或 255 掩码。',
    'show("前景分割",cv.grabCut(gray,{x:8,y:8,width:40,height:40},1))',
  ),
  HoughLines: method(
    'binary: Gray8, threshold?: number, limit?: number',
    '{lines: {rho: number, theta: number}[], total: number, truncated: boolean}',
    '霍夫直线，rho 为像素距离，theta 为法线弧度。投票阈值为正整数，默认 50。' + limit,
    'print(cv.HoughLines(binary,50,8))',
  ),
  HoughLinesP: method(
    'binary: Gray8, threshold?: number, minLength?: number, maxGap?: number, limit?: number',
    '{lines: {x1: number, y1: number, x2: number, y2: number}[], total: number, truncated: boolean}',
    '概率霍夫线段。投票阈值为正整数，默认 50。最小长度和最大间隙均为非负像素，默认 0。' + limit,
    'print(cv.HoughLinesP(binary,30,20,4,8))',
  ),
  HoughCircles: method(
    'gray: Gray8, options?: CircleOptions',
    '{circles: {x: number, y: number, radius: number}[], total: number, truncated: boolean}',
    '霍夫圆检测。圆心间距 minDist 默认 10，param1、param2 默认 100、30，均至少为 1。半径上下限为非负整数，默认 0。' +
      limit,
    'print(cv.HoughCircles(gray,{minDist:20,minRadius:3,maxRadius:15,limit:8}))',
  ),
  minAreaRect: method(
    'points: Point[]',
    '{center: Point, width: number, height: number, angle: number}',
    '给 1–2048 个点求最小面积旋转矩形。输入转换为整数坐标，angle 单位为度。' + pointSet,
    'print(cv.minAreaRect([{x:0,y:0},{x:4,y:6},{x:7,y:2}]))',
  ),
  putText: method(
    'src: DisplayImage, text: string, origin: Point, scale?: number, color?: Color, thickness?: number',
    mat,
    '文字基线起点为 origin，最多 4096 个 UTF-16 码元。scale 范围 0.01–100，默认 1。非 ASCII 文字走画布填充，忽略线宽。' +
      draw,
    'show("文字标注",cv.putText(gray,"A",{x:3,y:28},0.8))',
  ),
  drawContours: method(
    'src: DisplayImage, contours: Contour[], color?: Color, thickness?: number',
    mat,
    '最多 128 条轮廓，各含 1–2048 个点，不接受 pointsTruncated 为真的轮廓。' + fill,
    'const cs=cv.findContours(binary).contours; show("轮廓",cv.drawContours(gray,cs.filter(c=>!c.pointsTruncated)))',
  ),
}

const axis = 'axis 从 0 开始，支持负轴，-1 表示最后一维。'
const shape = 'shape 可传正整数或 1–8 个正整数的数组。'
const dtype = 'dtype 默认 float64，可选 ' + dtypes.join('、') + '。'
const matrix = '矩阵须为二维，每边 1–4096，并受内存预算限制。'
const scalar = 'number | NDArrayRef'
const sample = '省略 size 返回标量。指定正整数或 1–8 维正整数形状时返回数组。'
function binary(name: string, operation: string, compare = false) {
  return method(
    'a: number | NDArrayRef, b: number | NDArrayRef',
    array,
    '逐元素' +
      operation +
      '。至少一项为数组，另一项可为有限数。从末维对齐广播，各维须相等或有一侧为 1。' +
      (compare ? '返回 bool 掩码。' : ''),
    'print(np.tolist(np.' + name + '(np.arange(4),2)))',
  )
}
function unary(name: string, operation: string) {
  return method(
    'a: NDArrayRef',
    array,
    '逐元素' + operation + '，保留形状。',
    'print(np.tolist(np.' + name + '(np.array([1,2,3]))))',
  )
}
function reduce(name: string, operation: string) {
  return method(
    'a: NDArrayRef, axis?: number',
    scalar,
    '求' +
      operation +
      '。省略 axis 时对全部元素计算，指定轴时沿该轴归约。剩余多维数据以数组句柄返回。' +
      axis,
    'print(np.' + name + '(np.array([1,4,2])))',
  )
}
function transform(name: string, inverse: boolean, two: boolean) {
  return method(
    two ? 'a: NDArrayRef' : 'a: NDArrayRef, axis?: number',
    array,
    (inverse ? '逆' : '') +
      '快速傅里叶变换。' +
      (two ? '要求至少二维，作用于最后两轴。' : '默认沿最后一轴。' + axis) +
      ' 复数可用 np.real 和 np.imag 分离。',
    'const v=np.' +
      name +
      '(' +
      (two ? 'np.eye(2)' : 'np.arange(4)') +
      '); print(np.tolist(np.real(v)))',
  )
}
function covariance(corr: boolean) {
  return method(
    'a: NDArrayRef, b?: NDArrayRef',
    array,
    (corr ? '皮尔逊相关系数' : '样本协方差') +
      '矩阵。传一维或二维数组，每行表示一个变量，列表示观测。b 可追加变量，观测数须一致。',
    'print(np.tolist(np.' + (corr ? 'corrcoef' : 'cov') + '(np.array([[1,2,3],[1,3,5]]))))',
  )
}
function sorted(indices: boolean) {
  return method(
    'a: NDArrayRef, axis?: number',
    array,
    '默认沿最后一轴升序排列，返回' + (indices ? '排序后各元素的原始下标。' : '排序后的值。') + axis,
    'print(np.tolist(np.' + (indices ? 'argsort' : 'sort') + '(np.array([3,1,2]))))',
  )
}
const np = {
  array: method(
    'values: NumericList, dtype?: DType',
    array,
    '从非空、规则的数字或布尔嵌套数组创建，最多 8 维。' + dtype,
    'const a=np.array([[1,2],[3,4]],"float32"); print(a)',
  ),
  asarray: method(
    'imageOrArray: DisplayImage | NDArrayRef | NumericList, dtype?: DType',
    array,
    '图像默认 uint8，灰度为 [高,宽]，RGBA 为 [高,宽,4]。传数组句柄时默认保留原类型，可能共享缓冲区。普通列表默认 float64。',
    'print(np.asarray(np.arange(4),"float32"))',
  ),
  zeros: method(
    'shape: Shape, dtype?: DType',
    array,
    '创建全零数组。' + shape + dtype,
    'print(np.zeros([2,3],"uint8"))',
  ),
  ones: method(
    'shape: Shape, dtype?: DType',
    array,
    '创建全一数组。' + shape + dtype,
    'print(np.ones([2,3]))',
  ),
  size: method(
    'a: NDArrayRef',
    'number',
    '返回全部维度的元素总数，不是字节数。',
    'print(np.size(np.ones([2,3])))',
  ),
  tolist: method(
    'a: NDArrayRef',
    'JsonValue',
    '按形状转为普通 JS 值，最多 4096 个元素，超出抛 invalid_range。复数表示为 {re,im}，布尔值保留。可先切片。',
    'print(np.tolist(np.arange(4)))',
  ),
  release: method(
    'a: NDArrayRef',
    'void',
    '仅释放该数组句柄，已存在的其他视图仍可使用。重复释放或再次使用抛 invalid_handle。',
    'const a=np.zeros(4); np.release(a)',
  ),
  slice: method(
    'a: NDArrayRef, ...slices: string[]',
    array,
    '传 1 至数组维数个字符串，最多 8 个。支持 ":"、"start:stop:step" 和整数下标字符串。stop 不含，step 不可为 0，下标会降维。',
    'print(np.tolist(np.slice(np.arange(8),"1:7:2")))',
  ),
  reshape: method(
    'a: NDArrayRef, shape: Shape',
    array,
    '保持元素总数，最多 8 维。可用一个 -1 推导该维长度，其余为正整数。',
    'print(np.tolist(np.reshape(np.arange(6),[2,-1])))',
  ),
  transpose: method(
    'a: NDArrayRef, axes?: number[]',
    array,
    '省略时反转维度顺序，指定时须为全部轴的无重复排列。' + axis,
    'print(np.tolist(np.transpose(np.array([[1,2],[3,4]]))))',
  ),
  where: method(
    'mask: NDArrayRef, x?: number | NDArrayRef, y?: number | NDArrayRef',
    'NDArrayRef[] | NDArrayRef',
    'mask 须为 bool 数组。仅传 mask 返回每个轴的真值索引数组组成的列表。同时传 x、y 则按掩码选择并广播，不能只传其中一个。',
    'const a=np.arange(4); print(np.tolist(np.where(np.greater(a,1),a,0)))',
  ),
  add: binary('add', '相加 a + b'),
  subtract: binary('subtract', '相减 a - b，处理像素差时先转 float32 避免无符号溢出'),
  multiply: binary('multiply', '相乘 a × b'),
  divide: binary('divide', '相除 a / b，除数为零可能产生非有限值'),
  abs: unary('abs', '取绝对值'),
  sqrt: unary('sqrt', '求平方根，实数输入应非负'),
  greater: binary('greater', '比较 a > b', true),
  less: binary('less', '比较 a < b', true),
  equal: binary('equal', '比较 a 等于 b', true),
  mean: reduce('mean', '算术平均值'),
  std: reduce('std', '总体标准差'),
  var: reduce('var', '总体方差'),
  min: reduce('min', '最小值'),
  max: reduce('max', '最大值'),
  sum: reduce('sum', '总和'),
  greater_equal: binary('greater_equal', '比较 a ≥ b', true),
  less_equal: binary('less_equal', '比较 a ≤ b', true),
  not_equal: binary('not_equal', '比较 a 不等于 b', true),
  matmul: method(
    'a: NDArrayRef, b: NDArrayRef',
    array,
    '向量或矩阵乘积。仅支持一维或二维，a 末维长度须等于 b 首维长度。向量点积返回零维数组。',
    'print(np.tolist(np.matmul(np.eye(2),np.ones(2))))',
  ),
  sort: sorted(false),
  percentile: method(
    'a: NDArrayRef, q: number | number[], axis?: number',
    scalar,
    '求百分位，q 为 0–100 的数或非空数值列表。默认对全部元素计算。' + axis,
    'print(np.percentile(np.arange(5),50))',
  ),
  histogram: method(
    'a: NDArrayRef, bins?: number, range?: number[]',
    '[counts: NDArrayRef, edges: NDArrayRef]',
    '直方图。bins 为整数 1–65536，默认 10。range 为 [下界,上界] 且下界小于上界，默认按数据范围。边界数量比计数多 1。',
    'const [counts,edges]=np.histogram(np.arange(4),2); print(np.tolist(counts),np.tolist(edges))',
  ),
  extract: method(
    'mask: NDArrayRef, a: NDArrayRef',
    array,
    '取 bool 掩码为真的元素，返回一维数组。掩码与数据的形状须完全一致。',
    'const a=np.arange(6); print(np.tolist(np.extract(np.less(a,3),a)))',
  ),
  fft: transform('fft', false, false),
  ifft: transform('ifft', true, false),
  fft2: transform('fft2', false, true),
  ifft2: transform('ifft2', true, true),
  real: unary('real', '取实部'),
  imag: unary('imag', '取虚部'),
  arange: method(
    'startOrStop: number, stop?: number, step?: number, dtype?: DType',
    array,
    '单参数从 0 开始。多参数为 start、stop、step，终点不含，步长默认 1，不得为 0。' + dtype,
    'print(np.tolist(np.arange(1,8,2)))',
  ),
  linspace: method(
    'start: number, stop: number, num?: number, dtype?: DType',
    array,
    '等间距采样，包含起点和终点。num 为正整数，默认 50，传 1 时只取起点。' + dtype,
    'print(np.tolist(np.linspace(0,1,5)))',
  ),
  eye: method(
    'n: number, m?: number, k?: number, dtype?: DType',
    array,
    '创建对角线为 1 的矩阵。行数 n、列数 m 为正整数，m 默认 n。整数偏移 k 默认 0，范围 -n 至 m，正值向上。' +
      dtype,
    'print(np.tolist(np.eye(3)))',
  ),
  full: method(
    'shape: Shape, value: number, dtype?: DType',
    array,
    '创建填满有限数 value 的数组。' + shape + dtype,
    'print(np.tolist(np.full([2,3],5)))',
  ),
  flip: method(
    'a: NDArrayRef, axis?: number',
    array,
    '反转指定轴的元素顺序，省略时反转所有轴。' + axis,
    'print(np.tolist(np.flip(np.arange(4))))',
  ),
  concatenate: method(
    'arrays: NDArrayRef[], axis?: number',
    array,
    '沿已有轴拼接非空数组列表，其余维度须相同。默认轴 0。' + axis,
    'print(np.tolist(np.concatenate([np.zeros(2),np.ones(2)])))',
  ),
  stack: method(
    'arrays: NDArrayRef[], axis?: number',
    array,
    '沿新轴堆叠非空同形数组列表。默认轴 0，按结果维度解释轴号。' + axis,
    'print(np.tolist(np.stack([np.zeros(2),np.ones(2)],1)))',
  ),
  split: method(
    'a: NDArrayRef, sections: number | number[], axis?: number',
    'NDArrayRef[]',
    '默认沿轴 0 拆分。传 1–1024 的整数等分，轴长须能整除。也可传最多 1023 个严格递增的内部整数切点。' +
      axis,
    'const parts=np.split(np.arange(6),[2,4]); print(np.tolist(parts[1]))',
  ),
  sin: unary('sin', '求正弦，输入为弧度'),
  cos: unary('cos', '求余弦，输入为弧度'),
  exp: unary('exp', '求以 e 为底的指数'),
  log: unary('log', '求自然对数，实数输入应大于 0'),
  power: binary('power', '计算 a 的 b 次幂'),
  cov: covariance(false),
  corrcoef: covariance(true),
  average: method(
    'a: NDArrayRef, axis?: number, weights?: NDArrayRef',
    scalar,
    '求加权平均，默认所有元素等权。传 weights 时需显式指定轴，权重须适配数据且权重和非零。' + axis,
    'print(np.average(np.arange(3),0,np.array([1,2,1])))',
  ),
  argmax: reduce('argmax', '最大值的索引，省略轴时为展平下标'),
  argmin: reduce('argmin', '最小值的索引，省略轴时为展平下标'),
  argsort: sorted(true),
  'linalg.inv': method(
    'a: NDArrayRef',
    array,
    '求可逆方阵的逆。' + matrix,
    'print(np.tolist(np.linalg.inv(np.eye(2))))',
  ),
  'linalg.det': method(
    'a: NDArrayRef',
    'number',
    '求方阵的行列式。' + matrix,
    'print(np.linalg.det(np.array([[1,2],[3,4]])))',
  ),
  'linalg.eig': method(
    'a: NDArrayRef',
    '[values: NDArrayRef, vectors: NDArrayRef]',
    '求方阵的特征值和特征向量，可能含复数。' + matrix,
    'const [w,v]=np.linalg.eig(np.eye(2)); print(np.tolist(w))',
  ),
  'linalg.svd': method(
    'a: NDArrayRef',
    '[u: NDArrayRef, s: NDArrayRef, vt: NDArrayRef]',
    '紧凑奇异值分解，s 为一维奇异值，vt 为右奇异向量矩阵的转置。' + matrix,
    'const [u,s,vt]=np.linalg.svd(np.eye(2)); print(np.tolist(s))',
  ),
  'linalg.lstsq': method(
    'a: NDArrayRef, b: NDArrayRef',
    '[x: NDArrayRef, residuals: NDArrayRef, rank: number, s: NDArrayRef]',
    '最小二乘解、残差、秩和奇异值。b 为一维或二维数组，首维须等于 a 行数。' + matrix,
    'const [x,res,rank,s]=np.linalg.lstsq(np.eye(2),np.ones([2])); print(np.tolist(x),rank)',
  ),
  'random.seed': method(
    'seed: number',
    'void',
    '传 0–4294967295 的整数重置当前环境的随机序列。可用同一种子复现相同采样顺序。',
    'np.random.seed(42); print(np.random.random())',
  ),
  'random.random': method(
    'size?: Shape',
    scalar,
    '在 [0,1) 内均匀采样。' + sample,
    'print(np.random.random())',
  ),
  'random.uniform': method(
    'low: number, high: number, size?: Shape',
    scalar,
    '在 [low,high) 内均匀采样，high 须大于 low。' + sample,
    'print(np.random.uniform(0,10))',
  ),
  'random.randint': method(
    'low: number, high: number, size?: Shape',
    scalar,
    '在 [low,high) 内采整数，-2147483648 ≤ low < high ≤ 2147483648。' + sample,
    'print(np.tolist(np.random.randint(0,10,4)))',
  ),
  'random.choice': method(
    'a: number | NDArrayRef, size?: Shape, replace?: boolean',
    scalar,
    '从一维数组或整数区间 [0,a) 采样，a 为正整数时表示上界。默认有放回，replace=false 时样本数不能超过总体。' +
      sample,
    'print(np.tolist(np.random.choice(10,3,false)))',
  ),
  'random.normal': method(
    'loc: number, scale: number, size?: Shape',
    scalar,
    '正态分布，loc 为均值，scale 为非负标准差。' + sample,
    'print(np.random.normal(0,1))',
  ),
  'random.exponential': method(
    'scale: number, size?: Shape',
    scalar,
    '指数分布，尺度 scale 必须大于 0。' + sample,
    'print(np.random.exponential(2))',
  ),
  'random.poisson': method(
    'lam: number, size?: Shape',
    scalar,
    '泊松分布，0 ≤ lam < 10⁹。' + sample,
    'print(np.random.poisson(3))',
  ),
  'random.binomial': method(
    'n: number, p: number, size?: Shape',
    scalar,
    '二项分布，试验次数 n 为 0–10000000 的整数，概率 p 为 0–1。' + sample,
    'print(np.random.binomial(10,0.5))',
  ),
}

const debug = {
  inspect: method(
    'value: unknown',
    'DebugPreview',
    '返回对象，直接 print 即可。对象预览最多三层、每层 16 个字段，不读取 getter。数组按顺序均匀抽取最多 5 项，NDArray 按逻辑顺序展平抽样。图像仅返回元数据。',
    'print(debug.inspect({x:1,score:NaN}))',
  ),
  assert: method(
    'condition: unknown, message?: string',
    'void',
    '条件为假时抛 invalid_value，未捕获会中止当前脚本，保留可复用状态。',
    'debug.assert(Number.isFinite(3),"评分异常")',
  ),
  memory: method(
    '',
    'DebugMemory',
    '返回 QuickJS 堆字节数、图像和数组缓冲区去重后的字节数，以及存活的图像和数组句柄数。不含浏览器及算法临时内存。',
    'print(debug.memory())',
  ),
}
export type DebugMethod = `debug.${keyof typeof debug}`
export type LocalMethod = ComputeMethod | DebugMethod
export const cvConstants = {
  COLOR_RGBA2GRAY: 11,
  COLOR_GRAY2RGBA: 9,
  INTER_NEAREST: 0,
  INTER_LINEAR: 1,
  INTER_CUBIC: 2,
  INTER_AREA: 3,
  THRESH_BINARY: 0,
  THRESH_BINARY_INV: 1,
  THRESH_OTSU: 8,
  TM_SQDIFF: 0,
  TM_CCOEFF_NORMED: 5,
  MORPH_RECT: 0,
  MORPH_CROSS: 1,
  MORPH_ELLIPSE: 2,
  MORPH_OPEN: 2,
  MORPH_CLOSE: 3,
  MORPH_GRADIENT: 4,
  MORPH_TOPHAT: 5,
  MORPH_BLACKHAT: 6,
}
export type ComputeMethod = `cv.${keyof typeof cv}` | `np.${keyof typeof np}`

export const localMethods: Record<string, ReturnType<typeof method>> = Object.create(null)
export const localSignatures: Record<string, { min: number; max: number; form: string }> =
  Object.create(null)
export const parameters: Record<string, { name: string; type: string }[]> = Object.create(null)
for (const [module, methods] of Object.entries({ cv, np, debug })) {
  for (const [name, spec] of Object.entries(methods)) {
    const key = module + '.' + name
    const args = spec.params
      ? spec.params.split(', ').map((p) => {
          const [field, type] = p.split(': ')
          return { field: field!, name: field!.replace(/^\.\.\.|\?$/g, ''), type: type! }
        })
      : []
    localMethods[key] = spec
    parameters[key] = args
    localSignatures[key] = {
      min: args.filter((p) => !p.field.endsWith('?')).length,
      max: key === 'np.slice' ? 9 : args.length,
      form: args.map((p) => p.field).join(','),
    }
  }
}
// Overloads are shared by the type declarations and individual help pages.
export function localForms(key: string) {
  const { params, result } = localMethods[key]!
  if (key === 'np.where')
    return [
      '(mask: NDArrayRef): NDArrayRef[]',
      '(' + params.replaceAll('?:', ':') + '): NDArrayRef',
    ]
  if (key === 'np.slice')
    return [
      '(a: NDArrayRef, ...slices: [string, string?, string?, string?, string?, string?, string?, string?]): NDArrayRef',
    ]
  if (key.startsWith('np.random.') && params.includes('size?:')) {
    const required = params
      .split(', ')
      .filter((p) => !p.includes('?:'))
      .join(', ')
    return ['(' + required + '): number', '(' + params.replace('size?:', 'size:') + '): NDArrayRef']
  }
  return ['(' + params + '): ' + result]
}

export const computeMethods = Object.fromEntries(
  Object.entries(localMethods).filter(([key]) => !key.startsWith('debug.')),
)
export const computeSignatures = Object.fromEntries(
  Object.entries(localSignatures).filter(([key]) => !key.startsWith('debug.')),
)
export const computeNotes = {
  debug: '本地同步调试。用 print(debug.inspect(state)) 预览会话状态。断言失败可捕获。',
  cv:
    '输入为 Frame 或 Mat。灰度图用 cv.cvtColor(frame,cv.COLOR_RGBA2GRAY)。图像处理返回新的 Mat，不改原图。点用 {x,y}，颜色用灰度或 [r,g,b,a]。可用 show("处理结果",mat) 展示，cv.release(mat) 提前释放。示例中的 rgba、gray、binary、next 分别是 RGBA 图、灰度图、二值图和同尺寸的下一张灰度图。常量 ' +
    Object.keys(cvConstants).join('、'),
  np: '数组类型 uint8、int32、float32、float64、bool。np.asarray(gray,"float32") 取得二维灰度，RGBA 为 [高,宽,4]。切片如 np.slice(a,":",":","1")，轴从 0 开始。print(a) 仅输出元数据。np.tolist 最多 4096 项。np.release(a) 只释放当前句柄。示例 print(np.mean(np.abs(np.subtract(a,b))))',
}
