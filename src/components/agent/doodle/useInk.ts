import { onBeforeUnmount, ref, type Ref } from 'vue'
import type { Point, Rect } from '@/core/agent/doodle/location'
import {
  distance,
  paintStroke,
  sample,
  TapPair,
  toImage,
  type Brush,
  type Source,
  type Stroke,
} from '@/core/agent/doodle/ink'

interface Press {
  source: Source
  start: Point
  time: number
  lastTime: number
  stroke: Stroke
  pointerId?: number
}

function position(event: PointerEvent) {
  return { x: event.clientX, y: event.clientY }
}

/** 鼠标与键盘共用采样、双击和取消逻辑，只有起笔的输入能结束这一笔。 */
export function useInk(
  layer: Ref<HTMLCanvasElement | null>,
  box: Ref<Rect & { scale: number }>,
  brush: Ref<Brush>,
  initial: Point | undefined,
  addStroke: (stroke: Stroke) => void,
  addNote: (point: Point) => void,
  missingPointer: () => void,
) {
  const taps = new TapPair()
  const drawing = ref(false)
  let pointer = initial
  let press: Press | undefined
  let frame = 0

  function begin(source: Source, time: number, event?: PointerEvent) {
    if (press) return
    if (event) pointer = position(event)
    const { x, y, width, height } = box.value
    if (
      !pointer ||
      pointer.x < x ||
      pointer.x > x + width ||
      pointer.y < y ||
      pointer.y > y + height
    ) {
      if (source === 'keyboard') missingPointer()
      taps.reset()
      return
    }
    press = {
      source,
      time,
      lastTime: time,
      start: pointer,
      // 起笔时固定样式，后续换笔和撤销重做都沿用这一笔的颜色与粗细。
      stroke: { ...brush.value, points: [] },
      pointerId: event?.pointerId,
    }
    if (event) layer.value!.setPointerCapture(event.pointerId)
    sample(
      press.stroke,
      toImage(pointer, box.value),
      0,
      event?.pointerType === 'pen' ? event.pressure : undefined,
    )
  }

  function preview() {
    frame = 0
    const canvas = layer.value
    if (!canvas) return
    const ctx = canvas.getContext('2d')!
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    if (!press || !drawing.value) return
    const { width, height, scale } = box.value
    ctx.save()
    ctx.scale((canvas.width * scale) / width, (canvas.height * scale) / height)
    paintStroke(ctx, press.stroke)
    ctx.restore()
  }

  function move(event: PointerEvent) {
    if (press?.source === 'pointer' && event.pointerId !== press.pointerId) return
    pointer = position(event)
    if (!press) return
    if (press.source === 'pointer' && event.type === 'pointermove' && !(event.buttons & 1)) {
      cancel()
      return
    }
    if (!drawing.value && distance(press.start, pointer) < 4) return
    taps.reset()
    drawing.value = true
    sample(
      press.stroke,
      toImage(pointer, box.value),
      (event.timeStamp - press.lastTime) / box.value.scale,
      event.pointerType === 'pen' ? event.pressure : undefined,
    )
    press.lastTime = event.timeStamp
    if (!frame) frame = requestAnimationFrame(preview)
  }

  function finish(source: Source, time: number, event?: PointerEvent) {
    if (press?.source !== source || event?.pointerId !== press.pointerId) return
    if (event) move(event)
    const { start, stroke, time: down } = press
    if (drawing.value) {
      if (stroke.points.length > 1) addStroke(stroke)
    } else if (taps.tap(source, down, time, start)) {
      addNote(toImage(start, box.value))
    }
    release()
  }

  function release() {
    const id = press?.pointerId
    press = undefined
    if (id !== undefined && layer.value?.hasPointerCapture(id))
      layer.value.releasePointerCapture(id)
    if (drawing.value) {
      drawing.value = false
      cancelAnimationFrame(frame)
      preview()
    }
  }

  function cancel() {
    taps.reset()
    release()
  }
  function interrupted(event: PointerEvent) {
    if (event.pointerId === press?.pointerId) cancel()
  }
  onBeforeUnmount(cancel)
  return { begin, move, finish, cancel, interrupted, drawing, pressed: () => !!press }
}
