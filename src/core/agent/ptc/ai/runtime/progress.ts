export function validFraction(value: number) {
  return Number.isFinite(value) && value >= 0 && value <= 1
}

export function validPercent(value: number) {
  return Number.isFinite(value) && value >= 0 && value <= 100
}

export type ProgressCounts = { current: number; total: number }

export function validCounts(event: ProgressCounts) {
  return (
    Number.isFinite(event?.current) &&
    Number.isFinite(event.total) &&
    event.current >= 0 &&
    event.total > 0 &&
    event.current <= event.total
  )
}
