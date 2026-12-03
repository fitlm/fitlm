// GPU 기준 데이터(docs/db-schema.md 5.2). F3-1·F3-2·F3-4에서 사용한다.
import { z } from 'zod';
import raw from './gpus.json';

const SLUG = /^[a-z0-9]+(?:[-.][a-z0-9]+)*$/;

export const GPU_VENDORS = ['nvidia', 'amd', 'intel', 'apple'] as const;
export const GPU_MEMORY_TYPES = ['dedicated', 'unified'] as const;

export const SeedGpuSchema = z
  .strictObject({
    id: z.string().regex(SLUG, 'kebab-case slug'),
    name: z.string().min(1),
    vendor: z.enum(GPU_VENDORS),
    vramBytes: z.number().int().positive().nullable(),
    bandwidthBytesPerSec: z.number().int().positive().nullable(),
    memoryType: z.enum(GPU_MEMORY_TYPES),
    aliases: z.array(z.string().min(1)).default([]),
  })
  .refine(
    (gpu) =>
      gpu.memoryType === 'unified'
        ? gpu.vramBytes === null
        : gpu.vramBytes !== null,
    {
      message:
        'unified GPU는 vramBytes가 null이어야 하고 dedicated GPU는 양의 정수여야 합니다',
    },
  );

export type SeedGpu = z.infer<typeof SeedGpuSchema>;

export const SeedGpusSchema = z
  .array(SeedGpuSchema)
  .refine((gpus) => new Set(gpus.map((g) => g.id)).size === gpus.length, {
    message: 'GPU id 중복',
  });

// 빌드에 포함되는 데이터라 실행 중 바뀌지 않는다. 처음 한 번만 검증한다.
let cached: SeedGpu[] | null = null;

export function loadGpus(): SeedGpu[] {
  cached ??= SeedGpusSchema.parse(raw);
  return cached;
}
