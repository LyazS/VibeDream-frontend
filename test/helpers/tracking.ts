export const us = (frame: number) => Math.round((frame * 1e6) / 30)
export const spanUs = (start: number, end: number) => ({ startUs: us(start), endUs: us(end) })
export const times = Float64Array.from({ length: 108001 }, (_, i) => us(i))
