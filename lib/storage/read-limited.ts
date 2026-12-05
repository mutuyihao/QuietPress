export function validateReadLimit(maxBytes: number) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0)
    throw new Error("无效的文件读取大小限额。");
}

/** Breaking iteration also cancels Web streams and destroys Node readable streams. */
export async function readLimitedStream(
  stream: AsyncIterable<Uint8Array>,
  maxBytes: number,
): Promise<Buffer> {
  validateReadLimit(maxBytes);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new Error("文件超过读取大小限额。");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, size);
}
