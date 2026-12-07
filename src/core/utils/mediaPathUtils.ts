export function isMediaExtension(value: unknown): value is string {
  return typeof value === 'string' && (value === '' || /^\.[a-z0-9]+$/.test(value))
}

export function extractExtension(fileName: string): string {
  const dotIndex = fileName.lastIndexOf('.')
  return dotIndex > 0 && dotIndex < fileName.length - 1
    ? fileName.slice(dotIndex).toLowerCase()
    : ''
}