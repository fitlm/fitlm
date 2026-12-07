// 경로의 마지막 부분. Windows(\)와 macOS(/) 경로 모두
export function fileName(filePath: string): string {
  return filePath.split(/[\\/]/).pop() ?? filePath;
}

// GGUF 파일 이름에서 양자화를 짐작한다. 예: qwen2.5-7b-instruct-Q4_K_M.gguf → Q4_K_M
export function guessQuantization(filePath: string): string {
  return (
    fileName(filePath)
      .match(/(?:^|[-_.])(I?Q\d[A-Z0-9_]*?|BF16|F16|F32)\.gguf$/i)?.[1]
      .toUpperCase() ?? ''
  );
}
