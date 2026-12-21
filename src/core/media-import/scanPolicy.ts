import { getLibraryNameKey } from '@/core/directory/libraryName'

export function skipScannedEntry(name: string) {
  const key = getLibraryNameKey(name)
  return (
    key.startsWith('.') ||
    key === '__internal__' ||
    /^(?:credentials|secrets?|id_rsa|id_ed25519)(?:\.|$)/.test(key) ||
    /\.(?:key|pem|pfx|meta)$/.test(key)
  )
}
