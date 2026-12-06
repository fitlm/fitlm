import { describe, expect, it } from 'vitest';
import {
  buildSeedModel,
  findGgufSize,
  parseOllamaTag,
  readArchitecture,
  readModelInfo,
  readOllamaModelSize,
  SeedError,
  type HfTreeEntry,
  type ModelSource,
} from './seed-models';

// 실제 Qwen/Qwen2.5-7B-Instruct config.json에서 필요한 값만 옮겼다(head_dim 없음).
const QWEN_CONFIG = {
  num_hidden_layers: 28,
  num_attention_heads: 28,
  num_key_value_heads: 4,
  hidden_size: 3584,
  max_position_embeddings: 32768,
};

const TREE: HfTreeEntry[] = [
  { type: 'file', path: 'README.md', size: 10 },
  { type: 'file', path: 'Qwen2.5-7B-Instruct-Q4_K_M.gguf', size: 4683074240 },
  { type: 'file', path: 'Qwen2.5-7B-Instruct-Q4_K_S.gguf', size: 4457769728 },
  { type: 'file', path: 'Qwen2.5-7B-Instruct-Q8_0.gguf', size: 8098525888 },
  { type: 'directory', path: 'Big-Q8_0', size: 0 },
  { type: 'file', path: 'Big-Q8_0/Big-Q8_0-00001-of-00002.gguf', size: 100 },
  { type: 'file', path: 'Big-Q8_0/Big-Q8_0-00002-of-00002.gguf', size: 50 },
];

const SOURCE: ModelSource = {
  id: 'qwen2.5-7b-instruct',
  name: 'Qwen2.5 7B Instruct',
  hfRepoId: 'Qwen/Qwen2.5-7B-Instruct',
  purposes: ['general'],
  languages: ['ko', 'en'],
  arenaNames: ['Qwen2.5-7B-Instruct'],
  gguf: {
    repo: 'bartowski/Qwen2.5-7B-Instruct-GGUF',
    variants: [
      { quantization: 'Q4_K_M', ollamaTag: 'qwen2.5:7b-instruct-q4_K_M' },
      {
        quantization: 'Q8_0',
        file: 'Qwen2.5-7B-Instruct-Q8_0.gguf',
        ollamaTag: null,
      },
    ],
  },
};

describe('readArchitecture', () => {
  it('head_dim이 없으면 hidden_size ÷ 어텐션 헤드 수로 계산한다', () => {
    expect(readArchitecture(QWEN_CONFIG)).toEqual({
      numLayers: 28,
      numKvHeads: 4,
      headDim: 128,
      maxContext: 32768,
    });
  });

  it('num_hidden_layers가 없으면 num_layers를 레이어 수로 쓴다', () => {
    // 실제 LGAI-EXAONE/EXAONE-3.5-7.8B-Instruct config.json의 값
    expect(
      readArchitecture({
        num_layers: 32,
        num_attention_heads: 32,
        num_key_value_heads: 8,
        hidden_size: 4096,
        head_dim: 128,
        max_position_embeddings: 32768,
      }),
    ).toEqual({
      numLayers: 32,
      numKvHeads: 8,
      headDim: 128,
      maxContext: 32768,
    });
  });

  it('head_dim이 있으면 그 값을 쓴다', () => {
    expect(readArchitecture({ ...QWEN_CONFIG, head_dim: 256 }).headDim).toBe(
      256,
    );
  });

  it('num_key_value_heads가 없으면(GQA 아님) 어텐션 헤드 수와 같다', () => {
    const { num_key_value_heads: _omit, ...mha } = QWEN_CONFIG;
    expect(readArchitecture(mha).numKvHeads).toBe(28);
  });

  it('멀티모달 모델은 text_config 안의 값을 쓴다', () => {
    expect(
      readArchitecture({
        architectures: ['Gemma3ForConditionalGeneration'],
        text_config: {
          num_hidden_layers: 48,
          num_attention_heads: 16,
          num_key_value_heads: 8,
          head_dim: 256,
          max_position_embeddings: 131072,
        },
      }),
    ).toEqual({
      numLayers: 48,
      numKvHeads: 8,
      headDim: 256,
      maxContext: 131072,
    });
  });

  it('config를 못 받으면(승인 필요 저장소 401 등) 빈 객체', () => {
    expect(readArchitecture(null)).toEqual({});
    expect(
      readArchitecture({ hidden_size: 100, num_attention_heads: 3 }),
    ).toEqual({ numKvHeads: 3 });
  });
});

describe('readModelInfo', () => {
  it('라이선스와 파라미터 수를 읽는다', () => {
    expect(
      readModelInfo({
        cardData: { license: 'apache-2.0' },
        safetensors: { total: 7615616512 },
      }),
    ).toEqual({ license: 'apache-2.0', paramCount: 7615616512 });
  });

  it('license가 other면 license_name을 쓴다', () => {
    expect(
      readModelInfo({
        cardData: { license: 'other', license_name: 'qwen-research' },
      }).license,
    ).toBe('qwen-research');
  });

  it('값이 없으면 null', () => {
    expect(readModelInfo({})).toEqual({ license: null, paramCount: null });
  });
});

describe('findGgufSize', () => {
  it('양자화 이름으로 파일을 찾는다 (비슷한 이름 Q4_K_S와 구분)', () => {
    expect(
      findGgufSize(TREE, { quantization: 'Q4_K_M', ollamaTag: null }),
    ).toEqual({
      files: ['Qwen2.5-7B-Instruct-Q4_K_M.gguf'],
      sizeBytes: 4683074240,
    });
  });

  it('대소문자를 구분하지 않는다', () => {
    expect(
      findGgufSize(TREE, { quantization: 'q4_k_m', ollamaTag: null }).sizeBytes,
    ).toBe(4683074240);
  });

  it('분할 파일은 크기를 모두 더한다', () => {
    const big = TREE.filter((e) => e.path.startsWith('Big'));
    expect(
      findGgufSize(big, { quantization: 'Q8_0', ollamaTag: null }),
    ).toEqual({
      files: [
        'Big-Q8_0/Big-Q8_0-00001-of-00002.gguf',
        'Big-Q8_0/Big-Q8_0-00002-of-00002.gguf',
      ],
      sizeBytes: 150,
    });
  });

  it('같은 양자화 파일이 여러 개면 file로 지정하라고 실패한다', () => {
    expect(() =>
      findGgufSize(TREE, { quantization: 'Q8_0', ollamaTag: null }),
    ).toThrow(/file로 지정/);
    expect(
      findGgufSize(TREE, {
        quantization: 'Q8_0',
        file: 'Big-Q8_0/',
        ollamaTag: null,
      }).sizeBytes,
    ).toBe(150);
  });

  it('파일이 없으면 실패한다', () => {
    expect(() =>
      findGgufSize(TREE, { quantization: 'IQ2_XXS', ollamaTag: null }),
    ).toThrow(/GGUF 파일 없음/);
  });
});

describe('parseOllamaTag', () => {
  it.each([
    ['qwen3:8b', { repo: 'library/qwen3', tag: '8b' }],
    ['qwen3.5:4b-q8_0', { repo: 'library/qwen3.5', tag: '4b-q8_0' }],
    ['gpt-oss', { repo: 'library/gpt-oss', tag: 'latest' }],
    ['someone/model:7b', { repo: 'someone/model', tag: '7b' }],
  ])('%s → 레지스트리 경로', (input, expected) => {
    expect(parseOllamaTag(input)).toEqual(expected);
  });

  it.each([['hf.co/bartowski/phi-4-GGUF:Q4_K_M'], ['qwen3:'], ['/x:1']])(
    '%s는 레지스트리에서 읽지 않는다',
    (input) => {
      expect(parseOllamaTag(input)).toBeNull();
    },
  );
});

describe('readOllamaModelSize', () => {
  it('모델 가중치 레이어 크기만 더한다', () => {
    expect(
      readOllamaModelSize({
        layers: [
          { mediaType: 'application/vnd.ollama.image.model', size: 5_000 },
          { mediaType: 'application/vnd.ollama.image.template', size: 10 },
          { mediaType: 'application/vnd.ollama.image.params', size: 5 },
        ],
      }),
    ).toBe(5_000);
  });

  it('모델 레이어가 없거나 형식이 다르면 null', () => {
    expect(readOllamaModelSize({ layers: [] })).toBeNull();
    expect(readOllamaModelSize({})).toBeNull();
    expect(readOllamaModelSize(null)).toBeNull();
  });
});

describe('buildSeedModel', () => {
  const info = { license: 'apache-2.0', paramCount: 7615616512 };

  it('HF 값과 소스 값을 합쳐 models.json 항목을 만든다', () => {
    expect(buildSeedModel(SOURCE, info, QWEN_CONFIG, TREE)).toEqual({
      id: 'qwen2.5-7b-instruct',
      name: 'Qwen2.5 7B Instruct',
      hfRepoId: 'Qwen/Qwen2.5-7B-Instruct',
      paramsB: 7.6,
      languages: ['ko', 'en'],
      purposes: ['general'],
      maxContext: 32768,
      license: 'apache-2.0',
      numLayers: 28,
      numKvHeads: 4,
      headDim: 128,
      arenaNames: ['Qwen2.5-7B-Instruct'],
      variants: [
        {
          quantization: 'Q4_K_M',
          fileSizeBytes: 4683074240,
          ollamaTag: 'qwen2.5:7b-instruct-q4_K_M',
        },
        { quantization: 'Q8_0', fileSizeBytes: 8098525888, ollamaTag: null },
      ],
    });
  });

  it('Ollama 태그 크기가 있으면 HF GGUF 크기 대신 쓰고, 없는 양자화는 HF 크기를 쓴다', () => {
    const model = buildSeedModel(
      SOURCE,
      { license: 'apache-2.0', paramCount: 7_615_616_512 },
      QWEN_CONFIG,
      TREE,
      new Map([['qwen2.5:7b-instruct-q4_K_M', 4_683_074_048]]),
    );

    expect(model.variants.map((v) => v.fileSizeBytes)).toEqual([
      4_683_074_048,
      // Q8_0은 Ollama 크기가 없어 HF GGUF 크기
      8_098_525_888,
    ]);
  });

  it('Ollama 크기가 있어도 HF에 그 양자화 파일이 없으면 실패한다', () => {
    expect(() =>
      buildSeedModel(
        {
          ...SOURCE,
          gguf: {
            repo: SOURCE.gguf.repo,
            variants: [{ quantization: 'Q2_K', ollamaTag: 'qwen2.5:7b-q2_K' }],
          },
        },
        { license: 'apache-2.0', paramCount: 1 },
        QWEN_CONFIG,
        TREE,
        new Map([['qwen2.5:7b-q2_K', 3_000_000_000]]),
      ),
    ).toThrow(/Q2_K GGUF 파일 없음/);
  });

  it('소스에 적은 값이 HF 값보다 우선한다', () => {
    const model = buildSeedModel(
      {
        ...SOURCE,
        license: 'Apache-2.0',
        paramsB: 7,
        architecture: { maxContext: 131072 },
      },
      info,
      QWEN_CONFIG,
      TREE,
    );

    expect(model).toMatchObject({
      license: 'Apache-2.0',
      paramsB: 7,
      maxContext: 131072,
      numLayers: 28,
    });
  });

  it('config를 못 받아도 architecture를 적으면 만들 수 있다', () => {
    const model = buildSeedModel(
      {
        ...SOURCE,
        architecture: {
          numLayers: 48,
          numKvHeads: 8,
          headDim: 256,
          maxContext: 131072,
        },
      },
      info,
      null,
      TREE,
    );

    expect(model.numLayers).toBe(48);
  });

  it('필요한 값이 없으면 모델 id와 고칠 방법을 담아 실패한다', () => {
    expect(() => buildSeedModel(SOURCE, info, null, TREE)).toThrow(SeedError);
    expect(() => buildSeedModel(SOURCE, info, null, TREE)).toThrow(
      /\[qwen2\.5-7b-instruct\] .*architecture/,
    );
    expect(() =>
      buildSeedModel(
        SOURCE,
        { license: null, paramCount: null },
        QWEN_CONFIG,
        TREE,
      ),
    ).toThrow(/paramsB/);
    expect(() =>
      buildSeedModel(
        {
          ...SOURCE,
          gguf: {
            ...SOURCE.gguf,
            variants: [{ quantization: 'IQ1_S', ollamaTag: null }],
          },
        },
        info,
        QWEN_CONFIG,
        TREE,
      ),
    ).toThrow(/\[qwen2\.5-7b-instruct\] IQ1_S GGUF 파일 없음/);
  });
});
