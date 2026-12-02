// Gemini에 보내는 하드웨어 요약(기능명세 5장 "보내는 정보"). F1-3·F1-8이 같은 규칙을 쓰도록 한 곳에 둔다.
// 목록에 없는 값(CPU 모델명, 경로, 기기 식별자 등)은 입력에 있어도 넣지 않는다.
import { z } from 'zod';

const HardwareSummarySchema = z.object({
  availableBytes: z.number().optional(),
  memoryType: z.string().optional(),
  ramBytes: z.number().optional(),
  os: z.string().optional(),
  gpus: z.array(z.object({ name: z.string() })).optional(),
});

export type GeminiHardwareSummary = {
  availableBytes: number | null;
  memoryType: string | null;
  ramBytes: number | null;
  os: string | null;
  gpus: string[];
};

// 형식을 알 수 없으면 null을 돌려 하드웨어 없이 보낸다.
export function summarizeHardwareForGemini(
  hardware: unknown,
): GeminiHardwareSummary | null {
  const parsed = HardwareSummarySchema.safeParse(hardware);
  if (!parsed.success) return null;
  return {
    availableBytes: parsed.data.availableBytes ?? null,
    memoryType: parsed.data.memoryType ?? null,
    ramBytes: parsed.data.ramBytes ?? null,
    os: parsed.data.os ?? null,
    gpus: parsed.data.gpus?.map((g) => g.name) ?? [],
  };
}
