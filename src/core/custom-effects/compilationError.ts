export interface CustomEffectCompilationFailure {
  itemId: string
  directoryId: string
  message: string
}

export class CustomEffectCompilationError extends Error {
  constructor(readonly failures: readonly CustomEffectCompilationFailure[]) {
    super(
      failures
        .map(({ directoryId, itemId, message }) => `${directoryId} (${itemId}) — ${message}`)
        .join('\n'),
    )
    this.name = 'CustomEffectCompilationError'
  }

  describeFailures(getDirectoryName: (directoryId: string) => string | undefined): string[] {
    return [
      ...new Set(
        this.failures.map(
          ({ directoryId, message }) =>
            `${getDirectoryName(directoryId) ?? directoryId} — ${message}`,
        ),
      ),
    ]
  }
}
