import type { AssetPersistenceContext } from '@/core/asset/persistence'
import { fileSystemService as fs } from '@/core/managers/filesystem/fileSystemService'
import { hashBlob, hashBytes } from '@/core/utils/hashBlob'
import { checkTrackSize, encodeTrack, readTrackData } from './binary'
import type { Span, SubjectTrack, TrackDraft } from './track'

export async function readSubjectTrack(
  context: AssetPersistenceContext,
  mediaItemId: string,
  track: SubjectTrack,
  visible?: Span,
) {
  context.assertActive()
  const path = fs.paths.getTrackingDataPath(context.projectId, mediaItemId, track.dataHash)
  const blob = await fs.readFileAsBlob(path)
  checkTrackSize(blob.size, track.count)
  const buffer = await blob.arrayBuffer()
  context.assertActive()
  if (hashBytes(new Uint8Array(buffer)) !== track.dataHash) {
    throw new Error('Subject track checksum mismatch')
  }
  return readTrackData(buffer, track, visible)
}

/** Publish a descriptor only after its immutable payload is readable and verified. */
export async function writeSubjectTrack(
  context: AssetPersistenceContext,
  mediaItemId: string,
  { id, name, frames }: TrackDraft,
): Promise<SubjectTrack> {
  context.assertActive()
  const { blob, stats } = encodeTrack(frames)
  const dataHash = await hashBlob(blob)
  const path = fs.paths.getTrackingDataPath(context.projectId, mediaItemId, dataHash)
  await fs.createDirectory(fs.paths.getTrackingDirPath(context.projectId), context)
  const matches = async () => {
    const stored = await fs.readFileAsBlob(path)
    return stored.size === blob.size && (await hashBlob(stored)) === dataHash
  }
  if (!(await fs.fileExists(path)) || !(await matches())) {
    await fs.writeFile(path, blob, context)
    if (!(await matches())) throw new Error('Subject track write verification failed')
  }
  context.assertActive()
  return { id, name, ...stats, dataHash }
}
