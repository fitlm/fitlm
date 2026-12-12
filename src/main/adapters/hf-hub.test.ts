import { describe, expect, it, vi, type Mock } from 'vitest';
import {
  checkHfFileUpdate,
  HF_HUB_BASE_URL,
  HF_TREE_MAX_PAGES,
  HfHubError,
  collectSuccessorFiles,
  fetchHfModelCardInfo,
  hasHfLfsObject,
  listHfRepoFiles,
  matchesQuantization,
  parseHfRepoInput,
  selectSuccessorFile,
  type HfFetchFn,
  type HfFileUpdateInput,
  type HfHubErrorCode,
  type HfRepoFile,
} from './hf-hub';

// 가공한 값이다. 실제 파일·저장소와 관계없다.
const SHA_LOCAL = 'a1'.repeat(32);
const SHA_NEW = 'b2'.repeat(32);
const SHA_OTHER = 'c3'.repeat(32);
const SIGNED_HREF =
  'https://cdn.example.test/signed/object?X-Signature=secret-signature';
const TREE_URL = `${HF_HUB_BASE_URL}/api/models/owner/model-GGUF/tree/main?recursive=true&limit=1000`;
const BATCH_URL = `${HF_HUB_BASE_URL}/owner/model-GGUF.git/info/lfs/objects/batch`;

function createJsonResponse(
  body: unknown,
  status = 200,
  headers?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
  });
}

function treeFile(
  path: string,
  sha256: string | null,
  sizeBytes = 1000,
): Record<string, unknown> {
  return {
    type: 'file',
    path,
    oid: `git-oid-${path}`,
    size: sizeBytes,
    ...(sha256 === null
      ? {}
      : { lfs: { oid: sha256, size: sizeBytes, pointerSize: 134 } }),
  };
}

function repoFile(
  path: string,
  sha256: string | null = null,
  sizeBytes = 1000,
): HfRepoFile {
  return { path, sizeBytes, sha256 };
}

function lfsFoundResponse(sha256: string, sizeBytes: number): Response {
  return createJsonResponse({
    transfer: 'basic',
    objects: [
      {
        oid: sha256,
        size: sizeBytes,
        actions: {
          download: {
            href: SIGNED_HREF,
            header: { Authorization: 'Basic c2lnbmVk' },
            expires_at: '2030-01-01T00:00:00Z',
          },
        },
      },
    ],
  });
}

function lfsMissingResponse(sha256: string, sizeBytes: number): Response {
  return createJsonResponse({
    transfer: 'basic',
    objects: [
      {
        oid: sha256,
        size: sizeBytes,
        error: { code: 404, message: 'Object does not exist' },
      },
    ],
  });
}

// Git LFS 명세의 객체 오류(410 지워짐, 409 해시 알고리즘 불일치, 422 잘못된 객체 등)
function lfsObjectErrorResponse(sha256: string, code: number): Response {
  return createJsonResponse({
    transfer: 'basic',
    objects: [
      { oid: sha256, error: { code, message: `object error ${code}` } },
    ],
  });
}

interface RouterHandlers {
  tree?: () => Response | Promise<Response>;
  batch?: () => Response | Promise<Response>;
}

// 트리·LFS batch 요청을 갈라서 응답하고, 그 밖의 요청은 테스트 실패로 만든다.
function createRouterFetch(handlers: RouterHandlers): Mock<HfFetchFn> {
  return vi.fn<HfFetchFn>(async (url) => {
    if (url.includes('/tree/') && handlers.tree) {
      return handlers.tree();
    }
    if (url.endsWith('/info/lfs/objects/batch') && handlers.batch) {
      return handlers.batch();
    }
    throw new Error(`예상하지 못한 요청: ${url}`);
  });
}

function callUrls(fetchFn: Mock<HfFetchFn>): string[] {
  return fetchFn.mock.calls.map(([url]) => url);
}

async function expectHfHubError(
  promise: Promise<unknown>,
  expectedCode: HfHubErrorCode,
): Promise<HfHubError> {
  try {
    await promise;
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(HfHubError);
    if (error instanceof HfHubError) {
      expect(error.code).toBe(expectedCode);
      return error;
    }
  }
  throw new Error(`예상한 HfHubError(${expectedCode})가 발생하지 않았습니다.`);
}

function createInput(
  overrides?: Partial<HfFileUpdateInput>,
): HfFileUpdateInput {
  return {
    repoId: 'owner/model-GGUF',
    sha256: SHA_LOCAL,
    sizeBytes: 4_000,
    fileName: 'model-Q4_K_M.gguf',
    quantization: 'Q4_K_M',
    ...overrides,
  };
}

describe('parseHfRepoInput', () => {
  it.each([
    ['owner/repo', 'owner/repo'],
    ['  owner/repo \n', 'owner/repo'],
    ['Owner/Model-GGUF', 'Owner/Model-GGUF'],
    ['owner/repo.v2_x-1', 'owner/repo.v2_x-1'],
    ['owner/repo/', 'owner/repo'],
    ['https://huggingface.co/owner/repo', 'owner/repo'],
    ['https://huggingface.co/owner/repo/', 'owner/repo'],
    ['https://huggingface.co/owner/repo/tree/main', 'owner/repo'],
    [
      'https://huggingface.co/owner/repo/blob/main/model-Q4_K_M.gguf',
      'owner/repo',
    ],
    [
      'https://huggingface.co/owner/repo/resolve/main/model.gguf?download=true',
      'owner/repo',
    ],
    ['https://huggingface.co/owner/repo?show_file_info=a.gguf', 'owner/repo'],
    ['https://huggingface.co/owner/repo#readme', 'owner/repo'],
    ['http://www.huggingface.co/owner/repo', 'owner/repo'],
    ['https://hf.co/owner/repo', 'owner/repo'],
    ['HTTPS://HuggingFace.co/owner/repo', 'owner/repo'],
    ['huggingface.co/owner/repo', 'owner/repo'],
    ['www.huggingface.co/owner/repo/tree/main', 'owner/repo'],
    ['hf.co/owner/repo', 'owner/repo'],
  ])('주소·입력 %s에서 저장소 ID %s를 뽑는다', (raw, expected) => {
    expect(parseHfRepoInput(raw)).toBe(expected);
  });

  it.each([
    ['hf.co/owner/repo:Q4_K_M', 'owner/repo'],
    ['https://huggingface.co/owner/repo:Q4_K_M', 'owner/repo'],
    ['owner/repo:latest', 'owner/repo'],
  ])('Ollama식 :tag 접미사는 떼고 %s를 %s로 읽는다', (raw, expected) => {
    expect(parseHfRepoInput(raw)).toBe(expected);
  });

  it.each([
    ['https://huggingface.co:443/owner/repo', 'owner/repo'],
    ['http://huggingface.co:80/owner/repo/tree/main', 'owner/repo'],
    ['huggingface.co:443/owner/repo', 'owner/repo'],
    ['hf.co:80/owner/repo:Q4_K_M', 'owner/repo'],
  ])('기본 포트를 적은 주소 %s도 %s로 읽는다', (raw, expected) => {
    expect(parseHfRepoInput(raw)).toBe(expected);
  });

  it.each([
    ['https://huggingface.co/owner/repo.git', 'owner/repo'],
    ['owner/repo.git', 'owner/repo'],
    ['owner/model-GGUF.git/', 'owner/model-GGUF'],
  ])('git 주소의 .git을 떼고 %s를 %s로 읽는다', (raw, expected) => {
    expect(parseHfRepoInput(raw)).toBe(expected);
  });

  it('구간 길이는 96자까지 받는다', () => {
    const longSegment = 'a'.repeat(96);
    expect(parseHfRepoInput(`${longSegment}/${longSegment}`)).toBe(
      `${longSegment}/${longSegment}`,
    );
  });

  it.each([
    '',
    '   ',
    'owner',
    'owner/',
    '/repo',
    'owner//repo',
    'owner/repo/extra',
    'owner/repo?x=1',
  ])('저장소 ID 모양이 아닌 입력 %j는 거절한다', (raw) => {
    expect(parseHfRepoInput(raw)).toBeNull();
  });

  it.each([
    'ftp://huggingface.co/owner/repo',
    'file:///owner/repo',
    'javascript://huggingface.co/owner/repo',
    'https://example.com/owner/repo',
    'https://huggingface.co.evil.test/owner/repo',
    'https://notahf.co/owner/repo',
    'https://user@huggingface.co/owner/repo',
    'https://huggingface.co:8443/owner/repo',
    'huggingface.co:8443/owner/repo',
    'https://huggingface.co:80/owner/repo',
    'http://huggingface.co:443/owner/repo',
    'example.com/owner/repo',
  ])('Hub가 아니거나 http(s)가 아닌 주소 %s는 거절한다', (raw) => {
    expect(parseHfRepoInput(raw)).toBeNull();
  });

  it.each([
    'https://huggingface.co/datasets/owner/data',
    'https://huggingface.co/spaces/owner/app',
    'https://huggingface.co/collections/owner/list-1234',
    'https://huggingface.co/docs/hub/index',
    'https://huggingface.co/api/models/owner/repo',
    'https://huggingface.co/models',
    'https://huggingface.co/blog/post',
    'https://huggingface.co/papers/1234',
    'https://huggingface.co/settings/tokens',
    'https://huggingface.co/organizations/new',
    'hf.co/datasets/owner/data',
    'datasets/owner',
    'Spaces/owner',
  ])('모델 저장소가 아니거나 예약된 경로 %s는 거절한다', (raw) => {
    expect(parseHfRepoInput(raw)).toBeNull();
  });

  it.each([
    'https://huggingface.co',
    'https://huggingface.co/',
    'https://huggingface.co/owner',
    'huggingface.co',
  ])('저장소까지 닿지 않는 주소 %s는 거절한다', (raw) => {
    expect(parseHfRepoInput(raw)).toBeNull();
  });

  it.each([
    'owner/..',
    '../repo',
    'owner/.',
    './repo',
    'ow..ner/repo',
    'owner/re..po',
    'owner/my repo',
    'own er/repo',
    'owner/re%70o',
    'owner/re*po',
    `owner/${'a'.repeat(97)}`,
    `${'a'.repeat(97)}/repo`,
    'https://huggingface.co/owner/../repo',
    'owner/re--po',
    'ow--ner/repo',
    'owner/repo.git.git',
    'owner/.git',
  ])('구간 규칙을 어긴 값 %s는 거절한다', (raw) => {
    expect(parseHfRepoInput(raw)).toBeNull();
  });
});

describe('matchesQuantization', () => {
  it.each([
    ['model-Q4_K_M.gguf', 'Q4_K_M'],
    ['model.Q4_K_M.gguf', 'Q4_K_M'],
    ['model_Q4_K_M.gguf', 'Q4_K_M'],
    ['Q4_K_M.gguf', 'Q4_K_M'],
    ['sub/dir/model-Q4_K_M.gguf', 'Q4_K_M'],
    ['model-Q4_0.gguf', 'Q4_0'],
    ['model-F16.gguf', 'F16'],
    ['mmprojector-F16.gguf', 'F16'],
  ])('%s는 %s에 해당한다', (fileName, quantization) => {
    expect(matchesQuantization(fileName, quantization)).toBe(true);
  });

  it('대소문자는 구분하지 않는다', () => {
    expect(matchesQuantization('MODEL-q4_k_m.GGUF', 'Q4_K_M')).toBe(true);
    expect(matchesQuantization('model-Q4_K_M.gguf', 'q4_k_m')).toBe(true);
  });

  it('분할 접미사(-00002-of-00003)는 떼고 비교한다', () => {
    expect(
      matchesQuantization('model-Q4_K_M-00002-of-00003.gguf', 'Q4_K_M'),
    ).toBe(true);
    expect(
      matchesQuantization('dir/model-q4_k_m-00001-of-00002.gguf', 'Q4_K_M'),
    ).toBe(true);
  });

  it('Q4_0은 Q4_0_4_4·Q4_0_8_8 같은 다른 양자화에 해당하지 않는다', () => {
    expect(matchesQuantization('model-Q4_0_4_4.gguf', 'Q4_0')).toBe(false);
    expect(matchesQuantization('model-Q4_0_8_8.gguf', 'Q4_0')).toBe(false);
    expect(matchesQuantization('model-Q4_0_4_4.gguf', 'Q4_0_4_4')).toBe(true);
  });

  it('F16은 비전 투영 파일(mmproj-F16)에 해당하지 않는다', () => {
    expect(matchesQuantization('mmproj-F16.gguf', 'F16')).toBe(false);
    expect(matchesQuantization('model-mmproj-F16.gguf', 'F16')).toBe(false);
    expect(matchesQuantization('model.mmproj.F16.gguf', 'F16')).toBe(false);
    expect(matchesQuantization('MMPROJ-model-f16.gguf', 'f16')).toBe(false);
  });

  it('이름 뒤에 다른 조각이 더 붙은 양자화(Q4_K_M_XL, Q4_K_M2)에는 해당하지 않는다', () => {
    expect(matchesQuantization('model-Q4_K_M_XL.gguf', 'Q4_K_M')).toBe(false);
    expect(matchesQuantization('model-Q4_K_M2.gguf', 'Q4_K_M')).toBe(false);
    expect(matchesQuantization('model-Q4_K_M_XL.gguf', 'Q4_K_M_XL')).toBe(true);
  });

  it('앞에 구분자 없이 이어 붙은 이름(IQ4_XS)은 Q4_XS에 해당하지 않는다', () => {
    expect(matchesQuantization('model-IQ4_XS.gguf', 'Q4_XS')).toBe(false);
    expect(matchesQuantization('model-Q4_K_S.gguf', 'Q4_K_M')).toBe(false);
    expect(matchesQuantization('model-Q4_K.gguf', 'Q4_K_M')).toBe(false);
    expect(matchesQuantization('model-Q4_K_M.gguf', 'Q4_K')).toBe(false);
  });

  it('GGUF가 아닌 파일과 빈 양자화는 해당하지 않는다', () => {
    expect(matchesQuantization('model-Q4_K_M.bin', 'Q4_K_M')).toBe(false);
    expect(matchesQuantization('model-Q4_K_M.gguf.sha256', 'Q4_K_M')).toBe(
      false,
    );
    expect(matchesQuantization('README.md', 'Q4_K_M')).toBe(false);
    expect(matchesQuantization('model-Q4_K_M.gguf', '')).toBe(false);
    expect(matchesQuantization('model-Q4_K_M.gguf', '  ')).toBe(false);
  });

  it('양자화 문자열의 정규식 메타문자는 글자 그대로 비교한다', () => {
    expect(matchesQuantization('model-Q4.K+M.gguf', 'Q4.K+M')).toBe(true);
    expect(matchesQuantization('model-Q4xKMM.gguf', 'Q4.K+M')).toBe(false);
  });
});

describe('selectSuccessorFile', () => {
  it('이름이 같은 파일이 있으면 양자화보다 먼저 그 파일을 고른다', () => {
    const files = [
      repoFile('model-Q4_K_M.gguf', SHA_NEW),
      repoFile('other-Q4_K_M.gguf', SHA_OTHER),
    ];

    expect(selectSuccessorFile(files, 'model-Q4_K_M.gguf', 'Q4_K_M')).toBe(
      files[0],
    );
    expect(selectSuccessorFile(files, 'model-Q4_K_M.gguf', null)).toBe(
      files[0],
    );
  });

  it('하위 폴더에 있어도 파일 이름이 같으면 그 파일이다', () => {
    const files = [repoFile('Q4_K_M/model-Q4_K_M.gguf', SHA_NEW)];

    expect(selectSuccessorFile(files, 'model-Q4_K_M.gguf', null)).toBe(
      files[0],
    );
  });

  it('이름이 같은 파일이 둘 이상이면 모호하므로 null이다', () => {
    const files = [
      repoFile('a/model-Q4_K_M.gguf', SHA_NEW),
      repoFile('b/model-Q4_K_M.gguf', SHA_OTHER),
      repoFile('model-Q4_K_M-v2.gguf', SHA_OTHER),
    ];

    expect(
      selectSuccessorFile(files, 'model-Q4_K_M.gguf', 'Q4_K_M'),
    ).toBeNull();
  });

  it('이름이 같은 파일이 없으면 같은 양자화의 파일 하나를 고른다', () => {
    const files = [
      repoFile('new-name-Q4_K_M.gguf', SHA_NEW),
      repoFile('new-name-Q8_0.gguf', SHA_OTHER),
      repoFile('new-name-Q4_K_M_XL.gguf', SHA_OTHER),
    ];

    expect(selectSuccessorFile(files, 'old-name-Q4_K_M.gguf', 'Q4_K_M')).toBe(
      files[0],
    );
  });

  it('같은 양자화 후보가 없거나 여럿이면 null이다', () => {
    const none = [repoFile('model-Q8_0.gguf', SHA_NEW)];
    expect(selectSuccessorFile(none, 'old-Q4_K_M.gguf', 'Q4_K_M')).toBeNull();

    const several = [
      repoFile('a-Q4_K_M.gguf', SHA_NEW),
      repoFile('b-Q4_K_M.gguf', SHA_OTHER),
    ];
    expect(
      selectSuccessorFile(several, 'old-Q4_K_M.gguf', 'Q4_K_M'),
    ).toBeNull();
  });

  it('양자화를 모르고 이름도 다르면 null이다', () => {
    const files = [repoFile('model-Q4_K_M.gguf', SHA_NEW)];

    expect(selectSuccessorFile(files, 'other-name.gguf', null)).toBeNull();
  });

  it('로컬이 분할 파일이면 같은 조각 번호의 파일만 후보로 삼는다', () => {
    const files = [
      repoFile('new-Q4_K_M-00001-of-00003.gguf', SHA_NEW),
      repoFile('new-Q4_K_M-00002-of-00003.gguf', SHA_OTHER),
      repoFile('new-Q4_K_M.gguf', SHA_OTHER),
    ];

    expect(
      selectSuccessorFile(files, 'old-Q4_K_M-00002-of-00002.gguf', 'Q4_K_M'),
    ).toBe(files[1]);
  });

  it('로컬이 분할 파일이 아니면 분할된 파일은 후보가 아니다', () => {
    const onlySharded = [
      repoFile('new-Q4_K_M-00001-of-00002.gguf', SHA_NEW),
      repoFile('new-Q4_K_M-00002-of-00002.gguf', SHA_OTHER),
    ];
    expect(
      selectSuccessorFile(onlySharded, 'old-Q4_K_M.gguf', 'Q4_K_M'),
    ).toBeNull();

    const withWhole = [...onlySharded, repoFile('new-Q4_K_M.gguf', SHA_OTHER)];
    expect(selectSuccessorFile(withWhole, 'old-Q4_K_M.gguf', 'Q4_K_M')).toBe(
      withWhole[2],
    );
  });

  it('mmproj 파일과 GGUF가 아닌 파일은 후보에서 뺀다', () => {
    const files = [
      repoFile('mmproj-F16.gguf', SHA_OTHER),
      repoFile('model-F16.gguf', SHA_NEW),
      repoFile('model-F16.gguf.sha256', null),
      repoFile('README.md', null),
    ];

    expect(selectSuccessorFile(files, 'old-F16.gguf', 'F16')).toBe(files[1]);
    // 이름이 같아도 mmproj 파일은 후계가 아니다.
    expect(selectSuccessorFile(files, 'mmproj-F16.gguf', null)).toBeNull();
  });
});

describe('collectSuccessorFiles', () => {
  it('분할되지 않은 후속 파일은 그 파일 하나다', () => {
    const files = [repoFile('model-Q4_K_M.gguf', SHA_NEW)];

    expect(collectSuccessorFiles(files, files[0])).toEqual([files[0]]);
  });

  it('분할 GGUF의 한 조각이면 같은 폴더·이름·조각 수의 조각을 모두 경로 순으로 모은다', () => {
    const files = [
      repoFile('Q4_K_M/model-Q4_K_M-00003-of-00003.gguf', SHA_OTHER, 300),
      repoFile('Q4_K_M/model-Q4_K_M-00001-of-00003.gguf', SHA_OTHER, 100),
      repoFile('Q4_K_M/model-Q4_K_M-00002-of-00003.gguf', SHA_NEW, 200),
      // 이름·폴더·조각 수가 다르거나 분할되지 않은 파일은 넣지 않는다
      repoFile('Q4_K_M/model-Q8_0-00001-of-00003.gguf', SHA_OTHER),
      repoFile('old/model-Q4_K_M-00001-of-00003.gguf', SHA_OTHER),
      repoFile('Q4_K_M/model-Q4_K_M-00001-of-00002.gguf', SHA_OTHER),
      repoFile('Q4_K_M/model-Q4_K_M.gguf', SHA_OTHER),
      repoFile('Q4_K_M/mmproj-model-Q4_K_M-00001-of-00003.gguf', SHA_OTHER),
    ];

    expect(
      collectSuccessorFiles(files, files[2]).map((file) => file.path),
    ).toEqual([
      'Q4_K_M/model-Q4_K_M-00001-of-00003.gguf',
      'Q4_K_M/model-Q4_K_M-00002-of-00003.gguf',
      'Q4_K_M/model-Q4_K_M-00003-of-00003.gguf',
    ]);
  });

  it('최상위의 조각은 하위 폴더의 같은 이름 조각과 섞지 않는다', () => {
    const files = [
      repoFile('model-Q4_K_M-00001-of-00002.gguf', SHA_NEW),
      repoFile('model-Q4_K_M-00002-of-00002.gguf', SHA_OTHER),
      repoFile('sub/model-Q4_K_M-00002-of-00002.gguf', SHA_OTHER),
    ];

    expect(
      collectSuccessorFiles(files, files[0]).map((file) => file.path),
    ).toEqual([
      'model-Q4_K_M-00001-of-00002.gguf',
      'model-Q4_K_M-00002-of-00002.gguf',
    ]);
  });
});

describe('listHfRepoFiles', () => {
  it('main의 트리를 recursive·limit=1000으로 GET하고 파일만 읽는다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async () =>
      createJsonResponse([
        { type: 'directory', path: 'sub', oid: 'dir-oid' },
        treeFile('model-Q4_K_M.gguf', SHA_NEW.toUpperCase(), 4_000),
        treeFile('README.md', null, 12),
      ]),
    );

    const result = await listHfRepoFiles('owner/model-GGUF', { fetchFn });

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(TREE_URL);
    expect(init?.method).toBe('GET');
    expect(new Headers(init?.headers).get('Accept')).toBe('application/json');
    expect(result).toEqual({
      files: [
        { path: 'model-Q4_K_M.gguf', sizeBytes: 4_000, sha256: SHA_NEW },
        { path: 'README.md', sizeBytes: 12, sha256: null },
      ],
      truncated: false,
    });
  });

  it('lfs.size가 있으면 그 값을, 없으면 size를 크기로 쓴다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async () =>
      createJsonResponse([
        {
          type: 'file',
          path: 'a.gguf',
          oid: 'o1',
          size: null,
          lfs: { oid: SHA_NEW, size: 4_096 },
        },
        { type: 'file', path: 'b.gguf', oid: 'o2', size: 512 },
      ]),
    );

    const { files } = await listHfRepoFiles('owner/model-GGUF', { fetchFn });

    expect(files.map((file) => file.sizeBytes)).toEqual([4_096, 512]);
  });

  it('토큰이 있으면 Authorization 헤더를 싣고, 기본 주소 대신 baseUrl을 쓴다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async () => createJsonResponse([]));

    await listHfRepoFiles('owner/model-GGUF', {
      fetchFn,
      token: 'hf_fake_token_for_test',
      baseUrl: 'https://hub.example.test/',
    });

    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(
      'https://hub.example.test/api/models/owner/model-GGUF/tree/main?recursive=true&limit=1000',
    );
    expect(new Headers(init?.headers).get('Authorization')).toBe(
      'Bearer hf_fake_token_for_test',
    );
  });

  it('상대 주소의 rel="next" 링크를 기준 주소에 붙여 다음 쪽을 읽는다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async (url) =>
      url === TREE_URL
        ? createJsonResponse([treeFile('a.gguf', SHA_NEW)], 200, {
            Link: '</api/models/owner/model-GGUF/tree/main?recursive=true&cursor=abc123>; rel="next"',
          })
        : createJsonResponse([treeFile('b.gguf', SHA_OTHER)]),
    );

    const result = await listHfRepoFiles('owner/model-GGUF', { fetchFn });

    expect(callUrls(fetchFn)).toEqual([
      TREE_URL,
      `${HF_HUB_BASE_URL}/api/models/owner/model-GGUF/tree/main?recursive=true&cursor=abc123`,
    ]);
    expect(result.files.map((file) => file.path)).toEqual(['a.gguf', 'b.gguf']);
    expect(result.truncated).toBe(false);
  });

  it('같은 출처의 절대 주소 링크도 따라가고, 쉼표로 이어진 여러 링크 중 next를 고른다', async () => {
    const nextUrl = `${HF_HUB_BASE_URL}/api/models/owner/model-GGUF/tree/main?recursive=true&cursor=next-1`;
    const fetchFn = vi.fn<HfFetchFn>(async (url) =>
      url === TREE_URL
        ? createJsonResponse([treeFile('a.gguf', SHA_NEW)], 200, {
            Link: `<${HF_HUB_BASE_URL}/api/first>; rel="first", <${nextUrl}>; rel="next"`,
          })
        : createJsonResponse([treeFile('b.gguf', SHA_OTHER)]),
    );

    const result = await listHfRepoFiles('owner/model-GGUF', { fetchFn });

    expect(callUrls(fetchFn)).toEqual([TREE_URL, nextUrl]);
    expect(result.files).toHaveLength(2);
    expect(result.truncated).toBe(false);
  });

  it('다음 쪽 요청에도 토큰을 싣는다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async (url) =>
      url === TREE_URL
        ? createJsonResponse([], 200, {
            Link: '</api/models/owner/model-GGUF/tree/main?recursive=true&cursor=c>; rel="next"',
          })
        : createJsonResponse([]),
    );

    await listHfRepoFiles('owner/model-GGUF', {
      fetchFn,
      token: 'hf_fake_token_for_test',
    });

    for (const [, init] of fetchFn.mock.calls) {
      expect(new Headers(init?.headers).get('Authorization')).toBe(
        'Bearer hf_fake_token_for_test',
      );
    }
  });

  it('출처가 다른 next 링크는 따라가지 않고 truncated로 알린다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async () =>
      createJsonResponse([treeFile('a.gguf', SHA_NEW)], 200, {
        Link: '<https://evil.example.test/api/models/owner/model-GGUF/tree/main?cursor=x>; rel="next"',
      }),
    );

    const result = await listHfRepoFiles('owner/model-GGUF', {
      fetchFn,
      token: 'hf_fake_token_for_test',
    });

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(result.files.map((file) => file.path)).toEqual(['a.gguf']);
    expect(result.truncated).toBe(true);
  });

  it('주소로 읽을 수 없는 next 링크도 truncated로 알린다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async () =>
      createJsonResponse([], 200, { Link: '<http://[bad>; rel="next"' }),
    );

    const result = await listHfRepoFiles('owner/model-GGUF', { fetchFn });

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(result.truncated).toBe(true);
  });

  it('next가 아닌 링크만 있으면 마지막 쪽으로 본다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async () =>
      createJsonResponse([treeFile('a.gguf', SHA_NEW)], 200, {
        Link: `<${HF_HUB_BASE_URL}/api/first>; rel="first"`,
      }),
    );

    const result = await listHfRepoFiles('owner/model-GGUF', { fetchFn });

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(result.truncated).toBe(false);
  });

  it(`${HF_TREE_MAX_PAGES}쪽까지 읽고 다음 링크가 남으면 읽은 만큼만 truncated로 돌려준다`, async () => {
    let page = 0;
    const fetchFn = vi.fn<HfFetchFn>(async () => {
      page += 1;
      return createJsonResponse([treeFile(`page-${page}.gguf`, null)], 200, {
        Link: `</api/models/owner/model-GGUF/tree/main?recursive=true&cursor=p${page}>; rel="next"`,
      });
    });

    const result = await listHfRepoFiles('owner/model-GGUF', { fetchFn });

    expect(fetchFn).toHaveBeenCalledTimes(HF_TREE_MAX_PAGES);
    expect(result.files).toHaveLength(HF_TREE_MAX_PAGES);
    expect(result.truncated).toBe(true);
  });

  it('정확히 한도 쪽에서 끝나면 truncated가 아니다', async () => {
    let page = 0;
    const fetchFn = vi.fn<HfFetchFn>(async () => {
      page += 1;
      const headers =
        page < HF_TREE_MAX_PAGES
          ? {
              Link: `</api/models/owner/model-GGUF/tree/main?recursive=true&cursor=p${page}>; rel="next"`,
            }
          : undefined;
      return createJsonResponse(
        [treeFile(`page-${page}.gguf`, null)],
        200,
        headers,
      );
    });

    const result = await listHfRepoFiles('owner/model-GGUF', { fetchFn });

    expect(fetchFn).toHaveBeenCalledTimes(HF_TREE_MAX_PAGES);
    expect(result.truncated).toBe(false);
  });

  it.each([
    ['객체 응답', { files: [] }],
    ['객체가 아닌 항목', [null]],
    ['type이 없는 항목', [{ path: 'a.gguf', size: 1 }]],
    ['path가 없는 파일', [{ type: 'file', size: 1 }]],
    ['크기가 없는 파일', [{ type: 'file', path: 'a.gguf', oid: 'o' }]],
    ['음수 크기', [{ type: 'file', path: 'a.gguf', oid: 'o', size: -1 }]],
    [
      '객체가 아닌 lfs',
      [{ type: 'file', path: 'a.gguf', oid: 'o', size: 1, lfs: 'x' }],
    ],
    [
      '공백뿐인 lfs.oid',
      [{ type: 'file', path: 'a.gguf', oid: 'o', size: 1, lfs: { oid: '  ' } }],
    ],
  ])(
    '형식이 어긋난 응답(%s)은 NETWORK_UNAVAILABLE이다',
    async (_name, body) => {
      const fetchFn = vi.fn<HfFetchFn>(async () => createJsonResponse(body));

      await expectHfHubError(
        listHfRepoFiles('owner/model-GGUF', { fetchFn }),
        'NETWORK_UNAVAILABLE',
      );
    },
  );

  it('JSON이 아닌 본문은 NETWORK_UNAVAILABLE이다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(
      async () => new Response('not-json', { status: 200 }),
    );

    await expectHfHubError(
      listHfRepoFiles('owner/model-GGUF', { fetchFn }),
      'NETWORK_UNAVAILABLE',
    );
  });

  it('잘못된 저장소 ID·옵션은 요청 없이 VALIDATION_ERROR이다', async () => {
    const fetchFn = vi.fn<HfFetchFn>();

    for (const repoId of [
      '',
      'owner',
      'owner/repo/extra',
      'owner/..',
      'a b/c',
      'owner/re--po',
      'owner/repo.git',
    ]) {
      await expectHfHubError(
        listHfRepoFiles(repoId, { fetchFn }),
        'VALIDATION_ERROR',
      );
    }
    await expectHfHubError(
      listHfRepoFiles('owner/repo', { fetchFn, baseUrl: '  ' }),
      'VALIDATION_ERROR',
    );
    await expectHfHubError(
      listHfRepoFiles('owner/repo', { fetchFn, baseUrl: 'not a url' }),
      'VALIDATION_ERROR',
    );
    await expectHfHubError(
      listHfRepoFiles('owner/repo', { fetchFn, timeoutMs: 0 }),
      'VALIDATION_ERROR',
    );

    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe('hasHfLfsObject', () => {
  it('저장소별 LFS batch 주소로 download 요청을 POST한다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async () =>
      lfsFoundResponse(SHA_LOCAL, 4_000),
    );

    await hasHfLfsObject('owner/model-GGUF', SHA_LOCAL.toUpperCase(), 4_000, {
      fetchFn,
      token: 'hf_fake_token_for_test',
    });

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(BATCH_URL);
    expect(init?.method).toBe('POST');
    const headers = new Headers(init?.headers);
    expect(headers.get('Accept')).toBe('application/vnd.git-lfs+json');
    expect(headers.get('Content-Type')).toBe('application/vnd.git-lfs+json');
    expect(headers.get('Authorization')).toBe('Bearer hf_fake_token_for_test');
    expect(typeof init?.body).toBe('string');
    expect(JSON.parse(String(init?.body))).toEqual({
      operation: 'download',
      transfers: ['basic'],
      objects: [{ oid: SHA_LOCAL, size: 4_000 }],
    });
  });

  it('actions.download가 있으면 true이다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async () =>
      lfsFoundResponse(SHA_LOCAL, 4_000),
    );

    await expect(
      hasHfLfsObject('owner/model-GGUF', SHA_LOCAL, 4_000, { fetchFn }),
    ).resolves.toBe(true);
  });

  it('error.code가 404이면 false이다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async () =>
      lfsMissingResponse(SHA_LOCAL, 4_000),
    );

    await expect(
      hasHfLfsObject('owner/model-GGUF', SHA_LOCAL, 4_000, { fetchFn }),
    ).resolves.toBe(false);
  });

  it('error.code가 410(소유자가 지운 객체)이면 올라온 적이 있으므로 true이다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async () =>
      lfsObjectErrorResponse(SHA_LOCAL, 410),
    );

    await expect(
      hasHfLfsObject('owner/model-GGUF', SHA_LOCAL, 4_000, { fetchFn }),
    ).resolves.toBe(true);
  });

  it.each([400, 403, 409, 422, 429])(
    'error.code가 %i처럼 404가 아닌 4xx여도 다시 물어도 같으므로 오류 없이 false이다',
    async (code) => {
      const fetchFn = vi.fn<HfFetchFn>(async () =>
        lfsObjectErrorResponse(SHA_LOCAL, code),
      );

      await expect(
        hasHfLfsObject('owner/model-GGUF', SHA_LOCAL, 4_000, { fetchFn }),
      ).resolves.toBe(false);
    },
  );

  it('error.code가 5xx이면 일시적일 수 있어 NETWORK_UNAVAILABLE이고 메시지에 서명 주소가 없다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async () =>
      createJsonResponse({
        objects: [
          {
            oid: SHA_LOCAL,
            error: { code: 503, message: `서버 오류 ${SIGNED_HREF}` },
          },
        ],
      }),
    );

    const error = await expectHfHubError(
      hasHfLfsObject('owner/model-GGUF', SHA_LOCAL, 4_000, { fetchFn }),
      'NETWORK_UNAVAILABLE',
    );

    expect(error.message).toContain('503');
    expect(error.message).not.toContain('cdn.example.test');
    expect(error.statusCode).toBeUndefined();
  });

  it.each([
    ['객체가 아닌 응답', ['x']],
    ['objects가 없는 응답', { transfer: 'basic' }],
    ['빈 objects', { objects: [] }],
    [
      '요청하지 않은 oid의 객체',
      {
        objects: [
          { oid: SHA_OTHER, actions: { download: { href: SIGNED_HREF } } },
        ],
      },
    ],
    [
      '숫자가 아닌 객체 오류 코드',
      {
        objects: [
          {
            oid: SHA_LOCAL,
            error: { code: '404', message: `없음 ${SIGNED_HREF}` },
          },
        ],
      },
    ],
    [
      'HTTP 오류 범위 밖의 객체 오류 코드',
      {
        objects: [
          {
            oid: SHA_LOCAL,
            error: { code: 302, message: `이동 ${SIGNED_HREF}` },
          },
        ],
      },
    ],
    [
      'download 없이 upload만 있는 객체',
      {
        objects: [
          { oid: SHA_LOCAL, actions: { upload: { href: SIGNED_HREF } } },
        ],
      },
    ],
    ['actions도 error도 없는 객체', { objects: [{ oid: SHA_LOCAL }] }],
  ])(
    '%s은 NETWORK_UNAVAILABLE이고 메시지에 서명 주소가 없다',
    async (_name, body) => {
      const fetchFn = vi.fn<HfFetchFn>(async () => createJsonResponse(body));

      const error = await expectHfHubError(
        hasHfLfsObject('owner/model-GGUF', SHA_LOCAL, 4_000, { fetchFn }),
        'NETWORK_UNAVAILABLE',
      );

      expect(error.message).not.toContain('cdn.example.test');
      expect(error.message).not.toContain('secret-signature');
    },
  );

  it('잘린 JSON 본문의 조각도 오류 메시지·원인에 남기지 않는다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(
      async () =>
        new Response(
          `{"objects":[{"actions":{"download":{"href":"${SIGNED_HREF}`,
        ),
    );

    const error = await expectHfHubError(
      hasHfLfsObject('owner/model-GGUF', SHA_LOCAL, 4_000, { fetchFn }),
      'NETWORK_UNAVAILABLE',
    );

    expect(error.message).not.toContain('secret-signature');
    expect(error.cause).toBeUndefined();
  });

  it('저장소가 없으면(401) 상태 코드를 달아 NETWORK_UNAVAILABLE을 던진다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async () =>
      createJsonResponse({ error: 'Unauthorized' }, 401),
    );

    const error = await expectHfHubError(
      hasHfLfsObject('owner/model-GGUF', SHA_LOCAL, 4_000, { fetchFn }),
      'NETWORK_UNAVAILABLE',
    );

    expect(error.statusCode).toBe(401);
  });

  it('429이면 UPSTREAM_RATE_LIMITED와 Retry-After를 돌려준다', async () => {
    const fetchFn = vi.fn<HfFetchFn>(async () =>
      createJsonResponse({}, 429, { 'Retry-After': '30' }),
    );

    const error = await expectHfHubError(
      hasHfLfsObject('owner/model-GGUF', SHA_LOCAL, 4_000, { fetchFn }),
      'UPSTREAM_RATE_LIMITED',
    );

    expect(error.retryAfterSec).toBe(30);
  });

  it('잘못된 저장소 ID·sha256·크기는 요청 없이 VALIDATION_ERROR이다', async () => {
    const fetchFn = vi.fn<HfFetchFn>();

    await expectHfHubError(
      hasHfLfsObject('owner', SHA_LOCAL, 1, { fetchFn }),
      'VALIDATION_ERROR',
    );
    for (const sha256 of ['', 'abc', 'g'.repeat(64), `${SHA_LOCAL}0`]) {
      await expectHfHubError(
        hasHfLfsObject('owner/model-GGUF', sha256, 1, { fetchFn }),
        'VALIDATION_ERROR',
      );
    }
    for (const sizeBytes of [
      -1,
      1.5,
      Number.NaN,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      await expectHfHubError(
        hasHfLfsObject('owner/model-GGUF', SHA_LOCAL, sizeBytes, { fetchFn }),
        'VALIDATION_ERROR',
      );
    }

    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe('checkHfFileUpdate', () => {
  it('내용 해시가 저장소 파일과 같으면 최신이고, 같은 이름의 다른 파일이 있어도 LFS를 묻지 않는다', async () => {
    const fetchFn = createRouterFetch({
      tree: () =>
        createJsonResponse([
          treeFile('model-Q4_K_M.gguf', SHA_NEW),
          treeFile('renamed/model-v1-Q4_K_M.gguf', SHA_LOCAL.toUpperCase()),
        ]),
    });

    const result = await checkHfFileUpdate(createInput(), { fetchFn });

    expect(result).toEqual({
      installedRevision: SHA_LOCAL.slice(0, 12),
      latestRevision: SHA_LOCAL.slice(0, 12),
      hasUpdate: false,
      changedFiles: [],
      downloadSizeBytes: 0,
      undeterminedReason: null,
    });
    expect(callUrls(fetchFn)).toEqual([TREE_URL]);
  });

  it('입력 sha256이 대문자여도 소문자로 맞춰 비교하고 앞 12자도 소문자로 돌려준다', async () => {
    const fetchFn = createRouterFetch({
      tree: () => createJsonResponse([treeFile('a.gguf', SHA_LOCAL)]),
    });

    const result = await checkHfFileUpdate(
      createInput({ sha256: SHA_LOCAL.toUpperCase() }),
      { fetchFn },
    );

    expect(result.hasUpdate).toBe(false);
    expect(result.installedRevision).toBe('a1a1a1a1a1a1');
    expect(result.undeterminedReason).toBeNull();
  });

  it('같은 이름의 파일 내용이 다르고 LFS 이력에 로컬 파일이 있으면 새 버전이다', async () => {
    const fetchFn = createRouterFetch({
      tree: () =>
        createJsonResponse([
          treeFile('model-Q4_K_M.gguf', SHA_NEW, 5_000),
          treeFile('model-Q8_0.gguf', SHA_OTHER, 9_000),
        ]),
      batch: () => lfsFoundResponse(SHA_LOCAL, 4_000),
    });

    const result = await checkHfFileUpdate(createInput(), {
      fetchFn,
      token: 'hf_fake_token_for_test',
    });

    expect(result).toEqual({
      installedRevision: SHA_LOCAL.slice(0, 12),
      latestRevision: SHA_NEW.slice(0, 12),
      hasUpdate: true,
      changedFiles: [{ fileName: 'model-Q4_K_M.gguf', sizeBytes: 5_000 }],
      downloadSizeBytes: 5_000,
      undeterminedReason: null,
    });
    expect(callUrls(fetchFn)).toEqual([TREE_URL, BATCH_URL]);
    const [, treeInit] = fetchFn.mock.calls[0];
    const [, batchInit] = fetchFn.mock.calls[1];
    expect(treeInit?.method).toBe('GET');
    expect(batchInit?.method).toBe('POST');
    expect(JSON.parse(String(batchInit?.body))).toEqual({
      operation: 'download',
      transfers: ['basic'],
      objects: [{ oid: SHA_LOCAL, size: 4_000 }],
    });
    for (const [, init] of fetchFn.mock.calls) {
      expect(new Headers(init?.headers).get('Authorization')).toBe(
        'Bearer hf_fake_token_for_test',
      );
    }
  });

  it('파일 이름이 바뀌었어도 같은 양자화의 파일이 하나면 그것을 후계로 본다', async () => {
    const fetchFn = createRouterFetch({
      tree: () =>
        createJsonResponse([
          treeFile('model-v2-Q4_K_M.gguf', SHA_NEW, 6_000),
          treeFile('model-v2-Q4_0.gguf', SHA_OTHER, 3_000),
        ]),
      batch: () => lfsFoundResponse(SHA_LOCAL, 4_000),
    });

    const result = await checkHfFileUpdate(
      createInput({ fileName: 'model-v1-Q4_K_M.gguf' }),
      { fetchFn },
    );

    expect(result.hasUpdate).toBe(true);
    expect(result.changedFiles).toEqual([
      { fileName: 'model-v2-Q4_K_M.gguf', sizeBytes: 6_000 },
    ]);
  });

  it('후계 후보가 둘 이상이면 LFS를 묻지 않고 file_not_matched이다', async () => {
    const fetchFn = createRouterFetch({
      tree: () =>
        createJsonResponse([
          treeFile('a/model-Q4_K_M.gguf', SHA_NEW),
          treeFile('b/model-Q4_K_M.gguf', SHA_OTHER),
        ]),
    });

    const result = await checkHfFileUpdate(createInput(), { fetchFn });

    expect(result).toEqual({
      installedRevision: SHA_LOCAL.slice(0, 12),
      latestRevision: null,
      hasUpdate: false,
      changedFiles: [],
      downloadSizeBytes: 0,
      undeterminedReason: 'file_not_matched',
    });
    expect(callUrls(fetchFn)).toEqual([TREE_URL]);
  });

  it('후계 파일이 없거나 LFS 해시가 없는 파일이면 file_not_matched이다', async () => {
    const noSuccessor = createRouterFetch({
      tree: () => createJsonResponse([treeFile('model-Q8_0.gguf', SHA_NEW)]),
    });
    const noHash = createRouterFetch({
      tree: () => createJsonResponse([treeFile('model-Q4_K_M.gguf', null)]),
    });

    const noSuccessorResult = await checkHfFileUpdate(createInput(), {
      fetchFn: noSuccessor,
    });
    const noHashResult = await checkHfFileUpdate(createInput(), {
      fetchFn: noHash,
    });

    expect(noSuccessorResult.undeterminedReason).toBe('file_not_matched');
    expect(noHashResult.undeterminedReason).toBe('file_not_matched');
    expect(noSuccessor).toHaveBeenCalledTimes(1);
    expect(noHash).toHaveBeenCalledTimes(1);
  });

  it('양자화를 모르면 같은 이름 파일만 후계로 보고, 없으면 file_not_matched이다', async () => {
    const fetchFn = createRouterFetch({
      tree: () =>
        createJsonResponse([treeFile('model-v2-Q4_K_M.gguf', SHA_NEW)]),
    });

    const result = await checkHfFileUpdate(
      createInput({ quantization: null }),
      {
        fetchFn,
      },
    );

    expect(result.undeterminedReason).toBe('file_not_matched');
  });

  it('로컬 파일이 이 저장소에 올라온 적이 없으면(LFS 404) 같은 이름이어도 file_not_matched이다', async () => {
    const fetchFn = createRouterFetch({
      tree: () =>
        createJsonResponse([treeFile('model-Q4_K_M.gguf', SHA_NEW, 5_000)]),
      batch: () => lfsMissingResponse(SHA_LOCAL, 4_000),
    });

    const result = await checkHfFileUpdate(createInput(), { fetchFn });

    expect(result).toEqual({
      installedRevision: SHA_LOCAL.slice(0, 12),
      latestRevision: null,
      hasUpdate: false,
      changedFiles: [],
      downloadSizeBytes: 0,
      undeterminedReason: 'file_not_matched',
    });
    expect(callUrls(fetchFn)).toEqual([TREE_URL, BATCH_URL]);
  });

  it('소유자가 옛 LFS 파일을 지웠어도(LFS 410) 이 저장소 출신이므로 새 버전이다', async () => {
    const fetchFn = createRouterFetch({
      tree: () =>
        createJsonResponse([treeFile('model-Q4_K_M.gguf', SHA_NEW, 5_000)]),
      batch: () => lfsObjectErrorResponse(SHA_LOCAL, 410),
    });

    const result = await checkHfFileUpdate(createInput(), { fetchFn });

    expect(result.hasUpdate).toBe(true);
    expect(result.latestRevision).toBe(SHA_NEW.slice(0, 12));
    expect(result.undeterminedReason).toBeNull();
  });

  it('LFS가 다시 물어도 같은 객체 오류(422 등)를 주면 오류 대신 file_not_matched이다', async () => {
    const fetchFn = createRouterFetch({
      tree: () =>
        createJsonResponse([treeFile('model-Q4_K_M.gguf', SHA_NEW, 5_000)]),
      batch: () => lfsObjectErrorResponse(SHA_LOCAL, 422),
    });

    const result = await checkHfFileUpdate(createInput(), { fetchFn });

    expect(result.hasUpdate).toBe(false);
    expect(result.undeterminedReason).toBe('file_not_matched');
  });

  it('분할 GGUF는 등록한 조각으로 판정하고, 받을 파일은 같은 이름의 조각 전체와 그 크기 합이다', async () => {
    const fetchFn = createRouterFetch({
      tree: () =>
        createJsonResponse([
          treeFile('model-Q4_K_M-00001-of-00003.gguf', SHA_OTHER, 100),
          treeFile('model-Q4_K_M-00002-of-00003.gguf', SHA_NEW, 200),
          treeFile('model-Q4_K_M-00003-of-00003.gguf', SHA_OTHER, 300),
          treeFile('model-Q8_0-00001-of-00002.gguf', SHA_OTHER, 900),
        ]),
      batch: () => lfsFoundResponse(SHA_LOCAL, 4_000),
    });

    const result = await checkHfFileUpdate(
      createInput({ fileName: 'model-Q4_K_M-00002-of-00003.gguf' }),
      { fetchFn },
    );

    expect(result).toEqual({
      installedRevision: SHA_LOCAL.slice(0, 12),
      latestRevision: SHA_NEW.slice(0, 12),
      hasUpdate: true,
      changedFiles: [
        { fileName: 'model-Q4_K_M-00001-of-00003.gguf', sizeBytes: 100 },
        { fileName: 'model-Q4_K_M-00002-of-00003.gguf', sizeBytes: 200 },
        { fileName: 'model-Q4_K_M-00003-of-00003.gguf', sizeBytes: 300 },
      ],
      downloadSizeBytes: 600,
      undeterminedReason: null,
    });
  });

  it('목록이 잘렸으면 후계 파일을 단정하지 않고 file_not_matched이다', async () => {
    const fetchFn = createRouterFetch({
      tree: () =>
        createJsonResponse([treeFile('model-Q4_K_M.gguf', SHA_NEW)], 200, {
          Link: '<https://evil.example.test/next>; rel="next"',
        }),
    });

    const result = await checkHfFileUpdate(createInput(), { fetchFn });

    expect(result.undeterminedReason).toBe('file_not_matched');
    expect(result.hasUpdate).toBe(false);
    expect(callUrls(fetchFn)).toEqual([TREE_URL]);
  });

  it('목록이 잘렸어도 이미 본 파일에 같은 내용이 있으면 최신이다', async () => {
    const fetchFn = createRouterFetch({
      tree: () =>
        createJsonResponse([treeFile('old-name.gguf', SHA_LOCAL)], 200, {
          Link: '<https://evil.example.test/next>; rel="next"',
        }),
    });

    const result = await checkHfFileUpdate(createInput(), { fetchFn });

    expect(result.hasUpdate).toBe(false);
    expect(result.undeterminedReason).toBeNull();
    expect(result.latestRevision).toBe(SHA_LOCAL.slice(0, 12));
  });

  it.each([401, 403, 404])(
    '트리 조회가 HTTP %i이면 오류가 아니라 source_not_found이다',
    async (status) => {
      const fetchFn = createRouterFetch({
        tree: () => createJsonResponse({ error: 'nope' }, status),
      });

      const result = await checkHfFileUpdate(createInput(), { fetchFn });

      expect(result).toEqual({
        installedRevision: SHA_LOCAL.slice(0, 12),
        latestRevision: null,
        hasUpdate: false,
        changedFiles: [],
        downloadSizeBytes: 0,
        undeterminedReason: 'source_not_found',
      });
    },
  );

  it('LFS batch가 HTTP 401이어도 source_not_found이다', async () => {
    const fetchFn = createRouterFetch({
      tree: () => createJsonResponse([treeFile('model-Q4_K_M.gguf', SHA_NEW)]),
      batch: () => createJsonResponse({ error: 'Unauthorized' }, 401),
    });

    const result = await checkHfFileUpdate(createInput(), { fetchFn });

    expect(result.undeterminedReason).toBe('source_not_found');
    expect(result.hasUpdate).toBe(false);
  });

  it('HTTP 429이면 UPSTREAM_RATE_LIMITED와 Retry-After 초를 던진다', async () => {
    const fetchFn = createRouterFetch({
      tree: () =>
        createJsonResponse({ error: 'rate limit' }, 429, {
          'Retry-After': '120',
        }),
    });

    const error = await expectHfHubError(
      checkHfFileUpdate(createInput(), { fetchFn }),
      'UPSTREAM_RATE_LIMITED',
    );

    expect(error.statusCode).toBe(429);
    expect(error.retryAfterSec).toBe(120);
  });

  it('LFS batch가 429여도 UPSTREAM_RATE_LIMITED이다', async () => {
    const fetchFn = createRouterFetch({
      tree: () => createJsonResponse([treeFile('model-Q4_K_M.gguf', SHA_NEW)]),
      batch: () => createJsonResponse({}, 429),
    });

    const error = await expectHfHubError(
      checkHfFileUpdate(createInput(), { fetchFn }),
      'UPSTREAM_RATE_LIMITED',
    );

    expect(error.retryAfterSec).toBeUndefined();
  });

  it('Retry-After가 숫자가 아니면 undefined, 날짜면 남은 초(지났으면 0)로 읽는다', async () => {
    const fixedNowMs = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(fixedNowMs);
    try {
      const retryAfterOf = async (
        header: string,
      ): Promise<number | undefined> => {
        const fetchFn = createRouterFetch({
          tree: () => createJsonResponse({}, 429, { 'Retry-After': header }),
        });
        const error = await expectHfHubError(
          checkHfFileUpdate(createInput(), { fetchFn }),
          'UPSTREAM_RATE_LIMITED',
        );
        return error.retryAfterSec;
      };

      expect(await retryAfterOf('invalid-value')).toBeUndefined();
      expect(await retryAfterOf('12.5')).toBeUndefined();
      expect(await retryAfterOf('-10')).toBeUndefined();
      expect(
        await retryAfterOf(new Date(fixedNowMs + 60_000).toUTCString()),
      ).toBe(60);
      expect(await retryAfterOf('Wed, 21 Oct 2015 07:28:00 GMT')).toBe(0);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('5xx·연결 실패·JSON이 아닌 본문은 NETWORK_UNAVAILABLE이다', async () => {
    const serverError = createRouterFetch({
      tree: () => createJsonResponse({ error: 'bad gateway' }, 502),
    });
    const serverErr = await expectHfHubError(
      checkHfFileUpdate(createInput(), { fetchFn: serverError }),
      'NETWORK_UNAVAILABLE',
    );
    expect(serverErr.statusCode).toBe(502);

    const batchError = createRouterFetch({
      tree: () => createJsonResponse([treeFile('model-Q4_K_M.gguf', SHA_NEW)]),
      batch: () => createJsonResponse({}, 503),
    });
    const batchErr = await expectHfHubError(
      checkHfFileUpdate(createInput(), { fetchFn: batchError }),
      'NETWORK_UNAVAILABLE',
    );
    expect(batchErr.statusCode).toBe(503);

    const networkFail = vi.fn<HfFetchFn>(async () => {
      throw new TypeError('fetch failed');
    });
    await expectHfHubError(
      checkHfFileUpdate(createInput(), { fetchFn: networkFail }),
      'NETWORK_UNAVAILABLE',
    );

    const invalidJson = vi.fn<HfFetchFn>(
      async () => new Response('not-json', { status: 200 }),
    );
    await expectHfHubError(
      checkHfFileUpdate(createInput(), { fetchFn: invalidJson }),
      'NETWORK_UNAVAILABLE',
    );
  });

  it('토큰은 오류 메시지에 드러나지 않는다', async () => {
    const secretToken = 'hf_super_secret_token_12345';
    const fetchFn = createRouterFetch({
      tree: () => createJsonResponse({}, 500),
    });

    const error = await expectHfHubError(
      checkHfFileUpdate(createInput(), { fetchFn, token: secretToken }),
      'NETWORK_UNAVAILABLE',
    );

    expect(error.message).not.toContain(secretToken);
  });

  it('잘못된 입력은 요청 없이 VALIDATION_ERROR이다', async () => {
    const fetchFn = vi.fn<HfFetchFn>();
    const invalidInputs: Array<Partial<HfFileUpdateInput>> = [
      { repoId: '' },
      { repoId: 'owner' },
      { repoId: 'owner/repo/extra' },
      { repoId: '../repo' },
      { repoId: 'owner/..' },
      { repoId: 'owner/my repo' },
      { repoId: ' owner/repo' },
      { sha256: '' },
      { sha256: 'abc123' },
      { sha256: 'z'.repeat(64) },
      { sha256: `${SHA_LOCAL}00` },
      { sizeBytes: -1 },
      { sizeBytes: 1.5 },
    ];

    for (const overrides of invalidInputs) {
      await expectHfHubError(
        checkHfFileUpdate(createInput(overrides), { fetchFn }),
        'VALIDATION_ERROR',
      );
    }

    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe('요청 시간 제한과 중단', () => {
  const updateTreeBody = [treeFile('model-Q4_K_M.gguf', SHA_NEW, 5_000)];

  it('제한 시간은 요청마다 따로 적용해서, 전체가 길어도 각 요청이 제때 끝나면 성공한다', async () => {
    vi.useFakeTimers();
    try {
      const respondAfter = (delayMs: number, response: () => Response) =>
        new Promise<Response>((resolve) => {
          setTimeout(() => {
            resolve(response());
          }, delayMs);
        });
      const fetchFn = createRouterFetch({
        tree: () => respondAfter(70, () => createJsonResponse(updateTreeBody)),
        batch: () => respondAfter(70, () => lfsFoundResponse(SHA_LOCAL, 4_000)),
      });

      const promise = checkHfFileUpdate(createInput(), {
        fetchFn,
        timeoutMs: 100,
      });
      await vi.advanceTimersByTimeAsync(70);
      await vi.advanceTimersByTimeAsync(70);

      await expect(promise).resolves.toMatchObject({ hasUpdate: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('요청 하나가 제한 시간을 넘기면 시간 초과 NETWORK_UNAVAILABLE이다', async () => {
    const hangingFetch = vi.fn<HfFetchFn>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        }),
    );

    const error = await expectHfHubError(
      checkHfFileUpdate(createInput(), {
        fetchFn: hangingFetch,
        timeoutMs: 15,
      }),
      'NETWORK_UNAVAILABLE',
    );

    expect(error.message).toContain('시간이 초과');
  });

  it('signal을 무시하고 멈춰 있는 fetch도 제한 시간에 끝낸다', async () => {
    const stuckFetch = vi.fn<HfFetchFn>(() => new Promise<Response>(() => {}));

    const error = await expectHfHubError(
      checkHfFileUpdate(createInput(), { fetchFn: stuckFetch, timeoutMs: 15 }),
      'NETWORK_UNAVAILABLE',
    );

    expect(error.message).toContain('시간이 초과');
  });

  it('LFS batch 요청이 멈춰도 그 요청의 제한 시간에 끝난다', async () => {
    const fetchFn = createRouterFetch({
      tree: () => createJsonResponse(updateTreeBody),
      batch: () => new Promise<Response>(() => {}),
    });

    const error = await expectHfHubError(
      checkHfFileUpdate(createInput(), { fetchFn, timeoutMs: 30 }),
      'NETWORK_UNAVAILABLE',
    );

    expect(error.message).toContain('시간이 초과');
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('헤더를 받은 뒤 본문 읽기가 멈춰도 제한 시간에 끝낸다', async () => {
    const delayedBodyFetch = vi.fn<HfFetchFn>(async () => {
      const response = new Response(null, { status: 200 });
      response.json = () => new Promise<never>(() => {});
      return response;
    });

    const error = await expectHfHubError(
      checkHfFileUpdate(createInput(), {
        fetchFn: delayedBodyFetch,
        timeoutMs: 15,
      }),
      'NETWORK_UNAVAILABLE',
    );

    expect(error.message).toContain('시간이 초과');
  });

  it('이미 중단된 signal이면 요청하지 않고 중단 오류를 던진다', async () => {
    const fetchFn = vi.fn<HfFetchFn>();
    const controller = new AbortController();
    controller.abort();

    const error = await expectHfHubError(
      checkHfFileUpdate(createInput(), { fetchFn, signal: controller.signal }),
      'NETWORK_UNAVAILABLE',
    );

    expect(error.message).toContain('중단');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('요청 중에 signal이 중단되면 fetch가 멈춰 있어도 바로 끝낸다', async () => {
    const stuckFetch = vi.fn<HfFetchFn>(() => new Promise<Response>(() => {}));
    const controller = new AbortController();
    setTimeout(() => {
      controller.abort();
    }, 10);

    const error = await expectHfHubError(
      checkHfFileUpdate(createInput(), {
        fetchFn: stuckFetch,
        signal: controller.signal,
      }),
      'NETWORK_UNAVAILABLE',
    );

    expect(error.message).toContain('중단');
  });

  it('본문을 읽는 도중 signal이 중단되면 중단 오류를 던진다', async () => {
    const controller = new AbortController();
    const abortingBodyFetch = vi.fn<HfFetchFn>(async () => {
      const response = new Response(null, { status: 200 });
      response.json = () =>
        new Promise<never>((_resolve, reject) => {
          controller.signal.addEventListener(
            'abort',
            () => {
              reject(new Error('stream aborted'));
            },
            { once: true },
          );
          setTimeout(() => {
            controller.abort();
          }, 5);
        });
      return response;
    });

    const error = await expectHfHubError(
      checkHfFileUpdate(createInput(), {
        fetchFn: abortingBodyFetch,
        signal: controller.signal,
      }),
      'NETWORK_UNAVAILABLE',
    );

    expect(error.message).toContain('중단');
  });
});

describe('fetchHfModelCardInfo', () => {
  const INFO_URL = `${HF_HUB_BASE_URL}/api/models/owner/model`;
  const README_URL = `${HF_HUB_BASE_URL}/owner/model/raw/main/README.md`;

  function routes(
    table: Record<string, () => Response | Promise<Response>>,
  ): HfFetchFn {
    return async (url) => {
      const handler = table[url];
      if (!handler) throw new Error(`예상하지 못한 주소: ${url}`);
      return handler();
    };
  }

  it('config.architectures 첫 값과 README 원문을 돌려준다', async () => {
    const fetchFn = vi.fn(
      routes({
        [INFO_URL]: () =>
          createJsonResponse({
            config: {
              architectures: ['Qwen3ForCausalLM'],
              model_type: 'qwen3',
            },
          }),
        [README_URL]: () => new Response('# 모델\n본문', { status: 200 }),
      }),
    );

    await expect(
      fetchHfModelCardInfo('owner/model', { fetchFn }),
    ).resolves.toEqual({
      architecture: 'Qwen3ForCausalLM',
      readme: '# 모델\n본문',
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('architectures가 없으면 model_type, 둘 다 없으면 null', async () => {
    const withType = await fetchHfModelCardInfo('owner/model', {
      fetchFn: routes({
        [INFO_URL]: () =>
          createJsonResponse({ config: { model_type: 'gemma3' } }),
        [README_URL]: () => new Response('x'),
      }),
    });
    expect(withType.architecture).toBe('gemma3');

    const none = await fetchHfModelCardInfo('owner/model', {
      fetchFn: routes({
        [INFO_URL]: () => createJsonResponse({ id: 'owner/model' }),
        [README_URL]: () => new Response('x'),
      }),
    });
    expect(none.architecture).toBeNull();
  });

  it.each([401, 403, 404])(
    '저장소·README를 볼 수 없으면(HTTP %i) 그 값만 null',
    async (status) => {
      await expect(
        fetchHfModelCardInfo('owner/model', {
          fetchFn: routes({
            [INFO_URL]: () => createJsonResponse({ error: 'x' }, status),
            [README_URL]: () => new Response('x', { status }),
          }),
        }),
      ).resolves.toEqual({ architecture: null, readme: null });
    },
  );

  it('한도 초과는 UPSTREAM_RATE_LIMITED로 던진다', async () => {
    const error = await fetchHfModelCardInfo('owner/model', {
      fetchFn: routes({
        [INFO_URL]: () => createJsonResponse({}),
        [README_URL]: () => new Response('', { status: 429 }),
      }),
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HfHubError);
    expect(error).toMatchObject({ code: 'UPSTREAM_RATE_LIMITED' });
  });

  it('연결 실패·서버 오류는 NETWORK_UNAVAILABLE로 던진다', async () => {
    for (const fetchFn of [
      routes({
        [INFO_URL]: () => {
          throw new TypeError('fetch failed');
        },
        [README_URL]: () => new Response('x'),
      }),
      routes({
        [INFO_URL]: () => createJsonResponse({}),
        [README_URL]: () => new Response('x', { status: 500 }),
      }),
    ]) {
      await expect(
        fetchHfModelCardInfo('owner/model', { fetchFn }),
      ).rejects.toMatchObject({ code: 'NETWORK_UNAVAILABLE' });
    }
  });

  it('저장소 ID 형식이 틀리면 요청하지 않고 VALIDATION_ERROR', async () => {
    const fetchFn = vi.fn<HfFetchFn>();

    await expect(
      fetchHfModelCardInfo('not-a-repo', { fetchFn }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
