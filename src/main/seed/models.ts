// 모델 기준 데이터(docs/db-schema.md 5.1). 데이터는 F1-1에서 채운다.
import { z } from 'zod';
import raw from './models.json';

const SLUG = /^[a-z0-9]+(?:[-.][a-z0-9]+)*$/;

const VariantSchema = z.strictObject({
  quantization: z.string().min(1),
  fileSizeBytes: z.number().int().positive(),
  ollamaTag: z.string().min(1).nullable(),
});

export const SeedModelSchema = z.strictObject({
  id: z.string().regex(SLUG, 'kebab-case slug'),
  name: z.string().min(1),
  hfRepoId: z.string().min(1).nullable(),
  paramsB: z.number().positive(),
  languages: z.array(z.string().min(1)).min(1),
  purposes: z.array(z.string().min(1)).min(1),
  maxContext: z.number().int().positive(),
  license: z.string().min(1),
  numLayers: z.number().int().positive(),
  numKvHeads: z.number().int().positive(),
  headDim: z.number().int().positive(),
  // LMArena는 hfRepoId를 주지 않아 리더보드 표시 이름으로 매칭한다(F2-1).
  arenaNames: z.array(z.string().min(1)).default([]),
  variants: z.array(VariantSchema).min(1),
});

export type SeedModel = z.infer<typeof SeedModelSchema>;

export const SeedModelsSchema = z
  .array(SeedModelSchema)
  .refine((models) => new Set(models.map((m) => m.id)).size === models.length, {
    message: '모델 id 중복',
  });

// 빌드에 포함되는 데이터라 실행 중 바뀌지 않는다. 처음 한 번만 검증한다.
let cached: SeedModel[] | null = null;

export function loadModels(): SeedModel[] {
  cached ??= SeedModelsSchema.parse(raw);
  return cached;
}
