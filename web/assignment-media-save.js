// The Classes Save action ends at durable local acceptance, never R2 completion.
// The existing browser queue recovers and attaches the video after navigation.
export async function enqueueAssignmentMedia(storage, file, destination) {
  if (!(file instanceof Blob) || !file.size) throw new Error('A nonempty video is required.');
  await storage.waitForMediaQueue();
  const session = storage.mediaSession;
  if (!session?.queueAvailable) {
    throw new Error('Durable local video storage is unavailable. Reload and retry Save.');
  }
  const receipt = await session.enqueue(file, destination);
  if (!receipt?.pending || !receipt.job_id) {
    throw new Error('The video could not be retained in the background upload queue.');
  }
  storage.queueThumbnailsForJob?.(receipt.job_id, file);
  return receipt;
}
