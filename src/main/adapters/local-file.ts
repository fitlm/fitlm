import { stat } from 'node:fs/promises';

/** 일반 파일이면 바이트 크기를, 없거나 읽을 수 없거나 일반 파일이 아니면 null을 돌려준다. */
export async function statRegularFile(
  filePath: string,
): Promise<{ sizeBytes: number } | null> {
  try {
    const info = await stat(filePath);
    return info.isFile() ? { sizeBytes: info.size } : null;
  } catch {
    return null;
  }
}
