import type { UnifiedTrackType } from '@/core/track/TrackTypes'

/** 编辑器 SVG 和涂鸦 Canvas 共用路径，坐标原点在图标中心。 */
export interface IconPath {
  d: string
  color?: string
  strokeWidth?: number
}

function star(x: number, y: number, radius: number) {
  const inset = radius / 8
  return `M${x} ${y - radius}
    Q${x + inset} ${y - inset} ${x + radius} ${y}
    Q${x + inset} ${y + inset} ${x} ${y + radius}
    Q${x - inset} ${y + inset} ${x - radius} ${y}
    Q${x - inset} ${y - inset} ${x} ${y - radius}Z`
}

export const TRACK_ICONS: Record<UnifiedTrackType, IconPath[]> = {
  video: [
    {
      d: 'M-5 -5H5A2 2 0 0 1 7 -3V3A2 2 0 0 1 5 5H-5A2 2 0 0 1 -7 3V-3A2 2 0 0 1 -5 -5Z',
      strokeWidth: 1.5,
    },
    { d: 'M-2 -3L3 0L-2 3Z' },
  ],
  audio: [
    {
      d: [4, 10, 15, 8, 4].map((h, i) => `M${i * 3 - 7} ${-h / 2}h1.7v${h}h-1.7Z`).join(' '),
    },
  ],
  effect: [{ d: star(0, 0, 8) }],
}

export const EFFECT_ASSET_ICON: IconPath[] = [
  { d: star(-2, 1, 8), color: '#c395ff' },
  { d: star(5.04, -5.04, 3.36), color: '#d6c6eb' },
]

export const FOLDER_ICON: IconPath[] = [
  { d: 'M-10 -6Q-10 -8 -8 -8H-3L0 -6H8Q10 -6 10 -4V6H-10Z', color: '#78b5dc' },
  {
    d: 'M-8.5 -4H8.5A1.5 1.5 0 0 1 10 -2.5V6.5A1.5 1.5 0 0 1 8.5 8H-8.5A1.5 1.5 0 0 1 -10 6.5V-2.5A1.5 1.5 0 0 1 -8.5 -4Z',
    color: '#9ed5f9',
  },
]
