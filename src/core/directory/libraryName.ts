const copyNameSuffix = /^(.*) \((\d+)\)$/

export interface LibraryNameParts {
  stem: string
  extension: string
}

export function normalizeLibraryName(name: string): string {
  return name.trim().normalize('NFC')
}
export function isValidLibraryDirectoryName(name: string): boolean {
  const normalizedName = normalizeLibraryName(name)
  return Boolean(
    normalizedName &&
      normalizedName !== '.' &&
      normalizedName !== '..' &&
      !/[\/\\]/.test(normalizedName) &&
      !/[\u0000-\u001f\u007f]/.test(normalizedName),
  )
}

export function getLibraryNameKey(name: string): string {
  return normalizeLibraryName(name).toLowerCase()
}

export function splitLibraryName(name: string): LibraryNameParts {
  const normalizedName = normalizeLibraryName(name)
  const dotIndex = normalizedName.lastIndexOf('.')
  if (dotIndex <= 0 || dotIndex === normalizedName.length - 1) {
    return { stem: normalizedName, extension: '' }
  }

  return {
    stem: normalizedName.slice(0, dotIndex),
    extension: normalizedName.slice(dotIndex),
  }
}

export function hasLibraryName(occupiedNames: Iterable<string>, candidate: string): boolean {
  const candidateKey = getLibraryNameKey(candidate)
  for (const name of occupiedNames) {
    if (getLibraryNameKey(name) === candidateKey) return true
  }
  return false
}

export function allocateCopyName(name: string, occupiedNames: Set<string>): string {
  const normalizedName = normalizeLibraryName(name)
  if (!hasLibraryName(occupiedNames, normalizedName)) {
    occupiedNames.add(normalizedName)
    return normalizedName
  }

  const requested = splitLibraryName(normalizedName)
  const suffixMatch = requested.stem.match(copyNameSuffix)
  const baseStem = suffixMatch && Number(suffixMatch[2]) >= 2 ? suffixMatch[1] : requested.stem
  const extensionKey = getLibraryNameKey(requested.extension)
  let nextNumber = 1

  for (const occupiedName of occupiedNames) {
    const occupied = splitLibraryName(occupiedName)
    if (getLibraryNameKey(occupied.extension) !== extensionKey) continue

    if (getLibraryNameKey(occupied.stem) === getLibraryNameKey(baseStem)) {
      nextNumber = Math.max(nextNumber, 1)
      continue
    }

    const occupiedSuffix = occupied.stem.match(copyNameSuffix)
    if (
      occupiedSuffix &&
      Number(occupiedSuffix[2]) >= 2 &&
      getLibraryNameKey(occupiedSuffix[1]) === getLibraryNameKey(baseStem)
    ) {
      nextNumber = Math.max(nextNumber, Number(occupiedSuffix[2]))
    }
  }

  let candidate: string
  do {
    nextNumber += 1
    candidate = `${baseStem} (${nextNumber})${requested.extension}`
  } while (hasLibraryName(occupiedNames, candidate))

  occupiedNames.add(candidate)
  return candidate
}
export function allocateDirectoryCopyName(
  name: string,
  occupiedNames: Set<string>,
): string {
  const normalizedName = normalizeLibraryName(name)
  if (!hasLibraryName(occupiedNames, normalizedName)) {
    occupiedNames.add(normalizedName)
    return normalizedName
  }

  const suffixMatch = normalizedName.match(copyNameSuffix)
  const baseName = suffixMatch && Number(suffixMatch[2]) >= 2 ? suffixMatch[1] : normalizedName
  let nextNumber = 1

  for (const occupiedName of occupiedNames) {
    const normalizedOccupiedName = normalizeLibraryName(occupiedName)
    if (getLibraryNameKey(normalizedOccupiedName) === getLibraryNameKey(baseName)) {
      nextNumber = Math.max(nextNumber, 1)
      continue
    }

    const occupiedSuffix = normalizedOccupiedName.match(copyNameSuffix)
    if (
      occupiedSuffix &&
      Number(occupiedSuffix[2]) >= 2 &&
      getLibraryNameKey(occupiedSuffix[1]) === getLibraryNameKey(baseName)
    ) {
      nextNumber = Math.max(nextNumber, Number(occupiedSuffix[2]))
    }
  }

  let candidate: string
  do {
    nextNumber += 1
    candidate = `${baseName} (${nextNumber})`
  } while (hasLibraryName(occupiedNames, candidate))

  occupiedNames.add(candidate)
  return candidate
}
