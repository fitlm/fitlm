// F1-1 모델 목록·F1-2 모델 상세. 기준 데이터(src/main/seed/models.json)를 메모리에서 조회한다.
import type { SeedModel } from '../seed/models';
import type {
  ModelDetail,
  ModelId,
  ModelListInput,
  ModelSummary,
} from '../../shared/ipc';

function toSummary(model: SeedModel): ModelSummary {
  return {
    id: model.id,
    name: model.name,
    paramsB: model.paramsB,
    languages: [...model.languages],
    purposes: [...model.purposes],
    maxContext: model.maxContext,
    license: model.license,
  };
}

// 작은 모델부터 보여 주면 내 PC에서 돌릴 수 있는 모델을 먼저 찾기 쉽다.
// 크기가 같으면 이름순으로 정렬해 결과 순서를 고정한다.
function bySizeThenName(a: SeedModel, b: SeedModel) {
  return a.paramsB - b.paramsB || a.name.localeCompare(b.name);
}

export function listModels(
  models: SeedModel[],
  input: ModelListInput = {},
): { items: ModelSummary[] } {
  const items = models
    .filter((m) => !input.purpose || m.purposes.includes(input.purpose))
    .filter((m) => !input.language || m.languages.includes(input.language))
    .sort(bySizeThenName)
    .map(toSummary);
  return { items };
}

// F1-2. 없는 모델이면 null.
export function getModel(
  models: SeedModel[],
  modelId: ModelId,
): ModelDetail | null {
  const model = models.find((m) => m.id === modelId);
  if (!model) return null;
  return {
    ...toSummary(model),
    hfRepoId: model.hfRepoId,
    variants: model.variants.map((v) => ({ ...v })),
  };
}
