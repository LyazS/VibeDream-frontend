import cv from '@techstark/opencv-js'
import { isImage, isND } from './compute'
import type { Pixels } from '@/core/asset/files'
import { resultLimit } from './computeManifest'
import { checkLimit } from './validateCompute'
import { argumentError, check, PtcError, record } from './protocol'

type Mat = import('@techstark/opencv-js').Mat
type Owned = { delete(): void }
type Detector = Owned & {
  detect(src: Mat, points: InstanceType<typeof cv.KeyPointVector>, mask: Mat): void
}
// 该版本的 thenable 会将自身交给回调。只等待初始化信号，不能 await cv。
const ready = new Promise<void>((resolve) => {
  if (cv.Mat) resolve()
  else (cv as unknown as { then(callback: () => void): void }).then(() => resolve())
})
function real(v: unknown, min = -1e9, max = 1e9) {
  check(typeof v === 'number' && v >= min && v <= max, '数值参数越界', 'invalid_range')
  return v
}
function int(v: unknown, min = 1, max = 1e7) {
  const n = real(v, min, max)
  check(Number.isInteger(n), '需要整数')
  return n
}
function point(v: unknown) {
  record(v, ['x', 'y'])
  return new cv.Point(real(v.x), real(v.y))
}
function points(v: unknown, limit = 2048) {
  check(Array.isArray(v) && v.length > 0 && v.length <= limit, '点集大小越界')
  return v.map(point)
}
function image(v: unknown, gray = false) {
  check(isImage(v), '需要图像句柄', 'invalid_handle')
  check(!gray || v.layout === 'gray8', '需要 Gray8 灰度图', 'invalid_content_type')
  return v
}
function color(v: unknown) {
  if (v === undefined) return new cv.Scalar(255, 255, 255, 255)
  if (typeof v === 'number') return new cv.Scalar(int(v, 0, 255), 0, 0, 255)
  check(Array.isArray(v) && v.length === 4, '颜色需要四个分量')
  return new cv.Scalar(...v.map((c) => int(c, 0, 255)))
}
function output(mat: Mat): Pixels {
  const channels = mat.channels()
  check(
    (channels === 1 || channels === 4) && mat.rows > 0 && mat.cols > 0,
    '图像布局错误',
    'invalid_content_type',
  )
  return {
    width: mat.cols,
    height: mat.rows,
    layout: channels === 1 ? 'gray8' : 'rgba8',
    data: mat.data.slice(),
  }
}
function page<T>(items: T[], limit: number) {
  return { total: items.length, truncated: items.length > limit }
}
const top = (v: unknown) => (v === undefined ? resultLimit.default : checkLimit('limit', v))
const optional = (v: unknown, fallback: number) => (v === undefined ? fallback : v)
function kernel(v: unknown, odd = false) {
  const k = int(v, 1, 63)
  check(!odd || k % 2 === 1, '核边长应为奇数')
  return new cv.Size(k, k)
}
async function numeric(mat: Mat, dtype: 'int32' | 'float32', channels = 1) {
  const data = dtype === 'int32' ? mat.data32S.slice() : mat.data32F.slice()
  const shape = channels === 1 ? [mat.rows, mat.cols] : [mat.rows, mat.cols, channels]
  return (await import('./numeric')).fromNumeric({ data, dtype, shape })
}

export async function vision(
  name: string,
  args: unknown[],
  reserve: (bytes: number) => void,
): Promise<unknown> {
  await ready
  const objects: Owned[] = []
  function own<T extends Owned>(v: T) {
    objects.push(v)
    return v
  }
  const empty = () => own(new cv.Mat())
  const toMat = (p: Pixels) =>
    own(cv.matFromArray(p.height, p.width, p.layout === 'gray8' ? cv.CV_8UC1 : cv.CV_8UC4, p.data))
  const pointMat = (pts: ReturnType<typeof points>, float = false) =>
    own(
      cv.matFromArray(
        pts.length,
        1,
        float ? cv.CV_32FC2 : cv.CV_32SC2,
        pts.flatMap((p) => [p.x, p.y]),
      ),
    )
  const [a, b, c, d, e, f] = args
  const size = (w: unknown, h: unknown) => {
    const width = int(w),
      height = int(h)
    check(width * height <= 40000000, '图片过大', 'memory_exceeded')
    reserve(width * height * 12)
    return new cv.Size(width, height)
  }
  const interpolation = (v: unknown) => (v === undefined ? cv.INTER_LINEAR : int(v, 0, 3))
  try {
    const out = empty()
    if (name === 'asMat') {
      check(
        isND(a) &&
          a.dtype === 'uint8' &&
          (a.shape.length === 2 || (a.shape.length === 3 && a.shape[2] === 4)),
        '需要二维或 RGBA uint8 数组',
        'invalid_content_type',
      )
      size(a.shape[1], a.shape[0])
      return {
        height: a.shape[0],
        width: a.shape[1],
        layout: a.shape.length === 2 ? 'gray8' : 'rgba8',
        data: a.copy().data.slice(),
      }
    }
    if (name === 'minAreaRect') {
      const r = cv.minAreaRect(pointMat(points(a)))
      return { center: r.center, width: r.size.width, height: r.size.height, angle: r.angle }
    }
    if (name === 'hconcat' || name === 'vconcat') {
      check(Array.isArray(a) && a.length > 0)
      const images = a.map((v) => image(v))
      const first = images[0]!,
        h = name === 'hconcat'
      for (const [index, item] of images.entries()) {
        const key = 'images[' + index + '].'
        if (first.layout !== item.layout) argumentError(key + 'layout', item.layout, first.layout)
        const axis = h ? 'height' : 'width'
        if (first[axis] !== item[axis]) argumentError(key + axis, item[axis], String(first[axis]))
      }
      size(
        h ? images.reduce((s, i) => s + i.width, 0) : first.width,
        h ? first.height : images.reduce((s, i) => s + i.height, 0),
      )
      const mats = own(new cv.MatVector())
      for (const p of images) mats.push_back(toMat(p))
      cv[name](mats, out)
      return output(out)
    }
    const p = image(a),
      { width: w, height: h } = p
    reserve(p.data.byteLength * 3)
    const src = toMat(p)
    const two = () => {
      const next = image(b, true)
      if (w !== next.width || h !== next.height)
        argumentError('grayB', next.width + '×' + next.height, w + '×' + h)
      reserve(w * h * 32)
      return toMat(next)
    }
    switch (name) {
      case 'clone':
        return { ...p, data: p.data.slice() }
      case 'cvtColor':
        check(
          b === (p.layout === 'rgba8' ? cv.COLOR_RGBA2GRAY : cv.COLOR_GRAY2RGBA),
          '颜色转换与输入不符',
        )
        cv.cvtColor(src, out, int(b))
        break
      case 'Canny':
        cv.Canny(src, out, real(b, 0), real(c, 0))
        break
      case 'blur':
        cv.blur(src, out, kernel(b))
        break
      case 'GaussianBlur':
        cv.GaussianBlur(src, out, kernel(b, true), real(optional(c, 0), 0))
        break
      case 'crop': {
        const x = int(b, 0),
          y = int(c, 0),
          width = int(d),
          height = int(e)
        if (x + width > w || y + height > h)
          argumentError(
            'crop',
            '(' + x + ',' + y + ') ' + width + '×' + height,
            '裁剪区域在 ' + w + '×' + h + ' 图像内',
            'invalid_range',
          )
        own(src.roi(new cv.Rect(x, y, width, height))).copyTo(out)
        break
      }
      case 'resize':
        cv.resize(src, out, size(b, c), 0, 0, interpolation(d))
        break
      case 'circle':
      case 'line':
      case 'rectangle': {
        src.copyTo(out)
        const ink = color(d),
          t = int(optional(e, 1), name === 'line' ? 1 : -1, 128)
        check(t !== 0)
        if (name === 'circle') cv.circle(out, point(b), int(c), ink, t)
        else if (name === 'line') cv.line(out, point(b), point(c), ink, t)
        else cv.rectangle(out, point(b), point(c), ink, t)
        break
      }
      case 'threshold': {
        const mode = int(optional(d, 0), 0, 8)
        check([0, 1, 8].includes(mode))
        cv.threshold(src, out, real(b, 0, 255), real(optional(c, 255), 0, 255), mode)
        break
      }
      case 'findContours': {
        const contours = own(new cv.MatVector()),
          limit = top(b)
        cv.findContours(src, contours, empty(), cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE)
        const items = []
        for (let i = 0; i < contours.size(); i++) {
          const mat = contours.get(i)
          try {
            items.push({ area: cv.contourArea(mat), i })
          } finally {
            mat.delete()
          }
        }
        let left = 2048
        const selected = items
          .sort((a, b) => b.area - a.area)
          .slice(0, limit)
          .map(({ area, i }) => {
            const mat = own(contours.get(i))
            const perimeter = cv.arcLength(mat, true),
              box = cv.boundingRect(mat)
            const pts = Array.from({ length: Math.min(left, mat.rows) }, (_, j) => ({
              x: mat.data32S[2 * j],
              y: mat.data32S[2 * j + 1],
            }))
            left -= pts.length
            return { box, area, perimeter, points: pts, pointsTruncated: pts.length < mat.rows }
          })
        return { contours: selected, ...page(items, limit) }
      }
      case 'matchTemplate': {
        const template = image(b, true),
          method = int(optional(c, 0), 0, 5)
        if (template.width > w || template.height > h)
          argumentError(
            'template',
            template.width + '×' + template.height,
            '宽高不超过搜索图 ' + w + '×' + h,
          )
        cv.matchTemplate(src, toMat(template), out, method)
        const r = cv.minMaxLoc(out, empty())
        return {
          ...(method ? r.maxLoc : r.minLoc),
          width: template.width,
          height: template.height,
          score: method ? r.maxVal : r.minVal,
        }
      }
      case 'calcOpticalFlowFarneback':
        cv.calcOpticalFlowFarneback(src, two(), out, 0.5, 3, 15, 3, 5, 1.2, 0)
        return numeric(out, 'float32', 2)
      case 'calcOpticalFlowPyrLK': {
        const pts = points(c, 512),
          status = empty(),
          err = empty()
        cv.calcOpticalFlowPyrLK(src, two(), pointMat(pts, true), out, status, err)
        return pts.map((old, i) => {
          if (!status.data[i]) return { found: false }
          const x = out.data32F[i * 2]!,
            y = out.data32F[i * 2 + 1]!
          return { found: true, x, y, dx: x - old.x, dy: y - old.y, error: err.data32F[i] }
        })
      }
      case 'matchFeatures': {
        const limit = top(c),
          next = two()
        const detector = own(new cv.ORB())
        const detect = (mat: Mat) => {
          const keys = own(new cv.KeyPointVector()),
            desc = empty()
          detector.detectAndCompute(mat, empty(), keys, desc)
          return { keys, desc }
        }
        const one = detect(src),
          other = detect(next)
        const pairs = own(new cv.DMatchVector())
        if (one.keys.size() && other.keys.size())
          own(new cv.BFMatcher(cv.NORM_HAMMING, true)).match(one.desc, other.desc, pairs)
        const matches = Array.from({ length: pairs.size() }, (_, i) => {
          const m = pairs.get(i),
            from = one.keys.get(m.queryIdx).pt,
            to = other.keys.get(m.trainIdx).pt
          return { from, to, dx: to.x - from.x, dy: to.y - from.y, distance: m.distance }
        }).sort((a, b) => a.distance - b.distance)
        return { matches: matches.slice(0, limit), ...page(matches, limit) }
      }
      case 'erode':
      case 'dilate':
      case 'morphologyEx': {
        const extra = name === 'morphologyEx' ? 1 : 0
        const element = own(
          cv.getStructuringElement(
            int(optional(args[3 + extra], 0), 0, 2),
            kernel(optional(args[1 + extra], 3)),
          ),
        )
        const times = int(optional(args[2 + extra], 1), 1, 16),
          anchor = new cv.Point(-1, -1)
        if (name === 'morphologyEx') cv.morphologyEx(src, out, int(b, 2, 6), element, anchor, times)
        else cv[name](src, out, element, anchor, times)
        break
      }
      case 'equalizeHist':
        cv.equalizeHist(src, out)
        break
      case 'medianBlur': {
        const k = int(optional(b, 3), 3, 31)
        check(k % 2 === 1)
        cv.medianBlur(src, out, k)
        break
      }
      case 'sharpen': {
        const strength = real(optional(b, 1), 0, 10),
          smoothed = empty()
        cv.GaussianBlur(src, smoothed, kernel(3), 0)
        cv.addWeighted(src, 1 + strength, smoothed, -strength, 0, out)
        break
      }
      case 'rotate': {
        const deg = ((real(b) % 360) + 360) % 360
        if (!deg) src.copyTo(out)
        else if (deg % 90 === 0) cv.rotate(src, out, deg / 90 - 1)
        else
          cv.warpAffine(
            src,
            out,
            own(cv.getRotationMatrix2D(new cv.Point((w - 1) / 2, (h - 1) / 2), -deg, 1)),
            size(w, h),
          )
        break
      }
      case 'warpAffine':
      case 'warpPerspective': {
        const rows = name === 'warpAffine' ? 2 : 3
        check(
          Array.isArray(b) &&
            b.length === rows &&
            b.every((row) => Array.isArray(row) && row.length === 3),
        )
        const matrix = own(
          cv.matFromArray(
            rows,
            3,
            cv.CV_64F,
            b.flat().map((v) => real(v)),
          ),
        )
        cv[name](src, out, matrix, size(optional(c, w), optional(d, h)), interpolation(e))
        break
      }
      case 'remap': {
        check(isND(b) && isND(c) && b.shape.length === 2 && b.shape.join() === c.shape.join())
        size(b.shape[1], b.shape[0])
        const map = (v: typeof b) =>
          own(
            cv.matFromArray(v.shape[0]!, v.shape[1]!, cv.CV_32FC1, v.astype('float32').copy().data),
          )
        cv.remap(src, out, map(b), map(c), interpolation(d))
        break
      }
      case 'cornerHarris':
        cv.cornerHarris(
          src,
          out,
          int(optional(b, 2), 1, 31),
          kernel(optional(c, 3), true).width,
          real(optional(d, 0.04), 0, 1),
        )
        return numeric(out, 'float32')
      case 'FAST':
      case 'AKAZE':
      case 'BRISK': {
        reserve(w * h * 96)
        const Detector = (cv as unknown as Record<string, new () => Detector>)[
          name === 'FAST' ? 'FastFeatureDetector' : name
        ]!
        const detector = own(new Detector()),
          keys = own(new cv.KeyPointVector()),
          limit = top(b)
        detector.detect(src, keys, empty())
        const found = Array.from({ length: keys.size() }, (_, i) => {
          const { pt, response, size, angle, octave } = keys.get(i)
          return { x: pt.x, y: pt.y, response, size, angle, octave }
        }).sort((a, b) => b.response - a.response)
        return { points: found.slice(0, limit), ...page(found, limit) }
      }
      case 'connectedComponents': {
        const connectivity = optional(b, 8),
          limit = top(c)
        check(connectivity === 4 || connectivity === 8)
        reserve(w * h * 40)
        const stats = empty(),
          centers = empty()
        const total =
          cv.connectedComponentsWithStats(src, out, stats, centers, connectivity, cv.CV_32S) - 1
        const components = Array.from({ length: Math.min(total, limit) }, (_, i) => {
          const j = i + 1,
            [x, y, width, height, area] = stats.data32S.subarray(j * 5, j * 5 + 5)
          return {
            label: j,
            x,
            y,
            width,
            height,
            area,
            center: { x: centers.data64F[2 * j], y: centers.data64F[2 * j + 1] },
          }
        })
        return [await numeric(out, 'int32'), { components, total, truncated: total > limit }]
      }
      case 'watershed':
      case 'grabCut': {
        const rgb = empty()
        cv.cvtColor(src, rgb, p.layout === 'gray8' ? cv.COLOR_GRAY2BGR : cv.COLOR_RGBA2BGR)
        if (name === 'watershed') {
          check(isND(b) && b.shape.join() === [h, w].join())
          const data = b.astype('float64').copy().data
          for (const v of data) int(v, 0, 2147483647)
          const markers = own(cv.matFromArray(h, w, cv.CV_32SC1, b.astype('int32').copy().data))
          cv.watershed(rgb, markers)
          return numeric(markers, 'int32')
        }
        record(b, ['x', 'y', 'width', 'height'])
        const x = int(b.x, 0),
          y = int(b.y, 0),
          width = int(b.width),
          height = int(b.height)
        check(
          x + width <= w && y + height <= h && width * height >= 5 && w * h - width * height >= 5,
        )
        reserve(w * h * 100)
        cv.grabCut(
          rgb,
          out,
          new cv.Rect(x, y, width, height),
          empty(),
          empty(),
          int(optional(c, 3), 1, 10),
          cv.GC_INIT_WITH_RECT,
        )
        const data = out.data
        for (let i = 0; i < data.length; i++) data[i] = (data[i]! & 1) * 255
        break
      }
      case 'HoughLines':
      case 'HoughLinesP': {
        const polar = name === 'HoughLines',
          threshold = int(optional(b, 50)),
          limit = top(polar ? c : e)
        if (polar) cv.HoughLines(src, out, 1, Math.PI / 180, threshold)
        else
          cv.HoughLinesP(
            src,
            out,
            1,
            Math.PI / 180,
            threshold,
            real(optional(c, 0), 0),
            real(optional(d, 0), 0),
          )
        const total = out.rows,
          lines = Array.from({ length: Math.min(limit, total) }, (_, i) => {
            if (polar) return { rho: out.data32F[2 * i], theta: out.data32F[2 * i + 1] }
            const [x1, y1, x2, y2] = out.data32S.subarray(i * 4, i * 4 + 4)
            return { x1, y1, x2, y2 }
          })
        return { lines, total, truncated: total > limit }
      }
      case 'HoughCircles': {
        const opts = b === undefined ? {} : b
        record(opts, ['minDist', 'param1', 'param2', 'minRadius', 'maxRadius', 'limit'])
        const limit =
          opts.limit === undefined ? resultLimit.default : checkLimit('options.limit', opts.limit)
        cv.HoughCircles(
          src,
          out,
          cv.HOUGH_GRADIENT,
          1,
          real(optional(opts.minDist, 10), 1),
          real(optional(opts.param1, 100), 1),
          real(optional(opts.param2, 30), 1),
          int(optional(opts.minRadius, 0), 0),
          int(optional(opts.maxRadius, 0), 0),
        )
        const total = out.cols,
          circles = Array.from({ length: Math.min(total, limit) }, (_, i) => {
            const [x, y, radius] = out.data32F.subarray(i * 3, i * 3 + 3)
            return { x, y, radius }
          })
        return { circles, total, truncated: total > limit }
      }
      case 'putText': {
        check(typeof b === 'string' && b.length <= 4096)
        const scale = real(optional(d, 1), 0.01, 100),
          origin = point(c),
          ink = color(e),
          stroke = int(optional(f, 1), 1, 128)
        src.copyTo(out)
        if (/^[ -~]*$/.test(b))
          cv.putText(out, b, origin, cv.FONT_HERSHEY_SIMPLEX, scale, ink, stroke)
        else {
          const canvas = new OffscreenCanvas(w, h),
            ctx = canvas.getContext('2d')!
          const mask = empty()
          if (p.layout === 'gray8') cv.cvtColor(src, mask, cv.COLOR_GRAY2RGBA)
          const rgba = p.layout === 'gray8' ? mask : src
          ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba.data), w, h), 0, 0)
          ctx.font = String(28 * scale) + 'px sans-serif'
          ctx.fillStyle = Array.isArray(e)
            ? 'rgba(' + e.slice(0, 3).join(',') + ',' + Number(e[3]) / 255 + ')'
            : 'rgb(' + [e ?? 255, e ?? 255, e ?? 255].join(',') + ')'
          ctx.fillText(b, origin.x, origin.y)
          const result = own(cv.matFromArray(h, w, cv.CV_8UC4, ctx.getImageData(0, 0, w, h).data))
          if (p.layout === 'gray8') cv.cvtColor(result, out, cv.COLOR_RGBA2GRAY)
          else result.copyTo(out)
        }
        break
      }
      case 'drawContours': {
        check(Array.isArray(b) && b.length <= 128)
        const list = own(new cv.MatVector())
        for (const item of b) {
          check(item && Array.isArray(item.points) && !item.pointsTruncated)
          list.push_back(pointMat(points(item.points)))
        }
        src.copyTo(out)
        cv.drawContours(out, list, -1, color(c), int(optional(d, 1), -1, 128))
        break
      }
      default:
        throw new PtcError('unavailable', '未知图像运算')
    }
    return output(out)
  } finally {
    for (const obj of objects.reverse()) obj.delete()
  }
}
