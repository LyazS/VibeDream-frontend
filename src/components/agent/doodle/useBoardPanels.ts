import { onBeforeUnmount, onMounted, useTemplateRef, watch, type Ref } from 'vue'
import { composeImage, sizeCanvas, type Board } from '@/core/agent/doodle/capture'
import {
  adjustPicture,
  adjustTime,
  clamp,
  panelAt,
  setPanels,
  type PanelVisibility,
  type Point,
  type Rect,
} from '@/core/agent/doodle/location'
import {
  paintLibrary,
  paintPreview,
  paintTimeline,
  readPanelStyle,
} from '@/core/agent/doodle/panels'
import { libraryGrid } from '@/core/agent/doodle/library'
import { useAppI18n } from '@/core/composables/useI18n'
import { savePanels } from './panelPreferences'
import { toImage } from '@/core/agent/doodle/ink'

/** 只读面板与透明纸面共用一个窗口，缩放和平移只重画目标面板。 */
export function useBoardPanels(
  props: { board: Board; editor: HTMLElement; source?: HTMLCanvasElement },
  box: Ref<Rect & { scale: number }>,
) {
  const { t } = useAppI18n()
  const { layout, view, scale, library } = props.board
  const style = readPanelStyle(props.editor)
  const preview = useTemplateRef<HTMLCanvasElement>('preview')
  const timeline = useTemplateRef<HTMLCanvasElement>('timeline')
  const assets = useTemplateRef<HTMLCanvasElement>('library')
  const images = new Map<string, HTMLImageElement>()
  let redrawId = 0
  type Panel = keyof PanelVisibility | 'preview'
  let pan: { id: number; previous: Point; panel: Panel } | undefined

  function thumbnail(url: string) {
    let image = images.get(url)
    if (!image) {
      image = new Image()
      images.set(url, image)
      image.onload = () => {
        if (!redrawId)
          redrawId = requestAnimationFrame(() => {
            redrawId = 0
            redrawTime()
            redrawLibrary()
          })
      }
      image.src = url
    }
    if (image.complete && image.naturalWidth) return image
  }

  function redrawTime() {
    if (layout.panels.timeline && timeline.value)
      paintTimeline(timeline.value, layout, view, thumbnail, style)
  }
  function redrawLibrary() {
    if (layout.panels.library && assets.value)
      paintLibrary(assets.value, layout, view, library, thumbnail, style, t('media.folderEmpty'))
  }
  function redrawPicture() {
    if (preview.value) paintPreview(preview.value, layout, view, props.source)
  }
  watch(() => props.source, redrawPicture)

  function renderPanels(changed?: keyof PanelVisibility) {
    sizeCanvas(preview.value!, layout.preview, scale)
    redrawPicture()
    if (layout.panels.library) {
      sizeCanvas(assets.value!, layout.library, scale)
      redrawLibrary()
    }
    if (layout.panels.timeline && changed !== 'library') {
      sizeCanvas(timeline.value!, layout.timeline, scale)
      redrawTime()
    }
  }
  function toggle(panel: keyof PanelVisibility) {
    settle()
    stop()
    setPanels(layout, view, { ...layout.panels, [panel]: !layout.panels[panel] })
    renderPanels(panel)
    savePanels(props.board.userId, layout.panels)
  }

  function position(event: MouseEvent) {
    return toImage({ x: event.clientX, y: event.clientY }, box.value)
  }

  function change(panel: Panel, p: Point, dx: number, dy: number, factor: number) {
    if (panel === 'library') {
      const { maxTop } = libraryGrid(library, layout.library)
      view.libraryTop = clamp(Math.min(maxTop, view.libraryTop) + dy, 0, maxTop)
      redrawLibrary()
    } else if (panel === 'timeline') {
      adjustTime(layout, view, p, dx, dy, factor)
      redrawTime()
    } else {
      adjustPicture(layout, view, p, dx, dy, factor)
      redrawPicture()
    }
  }

  function wheel(event: WheelEvent) {
    const p = position(event)
    const panel = panelAt(layout, p)
    if (pan || !panel) return
    settle()
    if (event.ctrlKey || event.metaKey) {
      if (panel !== 'library')
        change(panel, p, 0, 0, Math.exp(-event.deltaY * (event.deltaMode ? 0.12 : 0.008)))
      return
    }
    const unit = (event.deltaMode ? 18 : 1) / box.value.scale
    const horizontal = event.shiftKey || (panel === 'timeline' && layout.maxTrackScroll === 0)
    change(
      panel,
      p,
      (event.deltaX + (horizontal ? event.deltaY : 0)) * unit,
      horizontal ? 0 : event.deltaY * unit,
      1,
    )
  }
  function start(event: PointerEvent) {
    event.preventDefault()
    const previous = position(event)
    const panel = panelAt(layout, previous)
    if (!panel) return
    ;(event.target as Element).setPointerCapture(event.pointerId)
    pan = { id: event.pointerId, previous, panel }
  }
  function move(event: PointerEvent) {
    if (!pan || pan.id !== event.pointerId) return false
    const p = position(event)
    change(pan.panel, p, pan.previous.x - p.x, pan.previous.y - p.y, 1)
    pan.previous = p
    return true
  }
  function stop(event?: PointerEvent) {
    if (!event || event.pointerId === pan?.id) pan = undefined
  }

  const animations: Animation[] = []
  function settle() {
    for (const animation of animations) animation.finish()
  }

  function animate(leaving: boolean) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    for (const animation of animations) animation.cancel()
    animations.length = 0
    for (const [panel, selector] of [
      [preview.value, '.bunny-canvas'],
      [layout.panels.library && assets.value, '.media-grid'],
      [layout.panels.timeline && timeline.value, '.timeline'],
    ] as const) {
      const origin = props.editor.querySelector(selector)?.getBoundingClientRect()
      if (!origin?.width || !panel) continue
      const target = panel.getBoundingClientRect()
      const dx = origin.x + origin.width / 2 - target.x - target.width / 2
      const dy = origin.y + origin.height / 2 - target.y - target.height / 2
      const sx = origin.width / target.width
      const sy = origin.height / target.height
      // 预览面板包含画幅外的留白，进出动画也要保持视频比例。
      const resize = panel === preview.value ? `scale(${Math.max(sx, sy)})` : `scale(${sx},${sy})`
      const from = {
        transform: `translate(${dx}px,${dy}px) ${resize}`,
        opacity: 0.35,
      }
      const to = { transform: 'none', opacity: 1 }
      animations.push(
        panel.animate(leaving ? [to, from] : [from, to], {
          duration: leaving ? 180 : 320,
          easing: leaving ? 'ease-in' : 'cubic-bezier(.2,.8,.2,1)',
          fill: leaving ? 'forwards' : 'none',
        }),
      )
    }
  }
  onMounted(() => {
    renderPanels()
    animate(false)
  })
  onBeforeUnmount(() => {
    for (const animation of animations) animation.cancel()
    for (const image of images.values()) image.onload = null
    cancelAnimationFrame(redrawId)
  })

  return {
    toggle,
    wheel,
    start,
    move,
    stop,
    settle,
    panning: () => !!pan,
    compose: (paper: HTMLCanvasElement) =>
      composeImage(layout, preview.value!, assets.value!, timeline.value!, paper),
    async leave() {
      animate(true)
      await Promise.allSettled(animations.map((animation) => animation.finished))
    },
  }
}
