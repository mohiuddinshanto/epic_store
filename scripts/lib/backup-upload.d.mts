export const UPLOAD_CHUNK_BYTES: number;
export function chunkFileName(index: number): string;
export function assembleUploadChunks(options: {
  chunkDir: string; chunkCount: number; outPath: string;
  expectedSize: number; expectedSha256: string;
}): Promise<unknown>;
