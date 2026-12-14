import Markdown from 'react-markdown';
import type { ReactNode } from 'react';
import remarkGfm from 'remark-gfm';
import type { ModelCard, ModelId } from '../../../shared/ipc';
import { formatContext } from '../../format';
import { useModelCard } from '../../hooks/use-model-card';
import { isHfImage, resolveReadmeUrl } from './readme-url';

const dash = <span className="muted">-</span>;

// F1-11 모델 카드 탭: 구성 정보, 설치된 경우 Ollama 정보, Hugging Face README
export function ModelCardView({ modelId }: { modelId: ModelId }) {
  const { card, error, retry } = useModelCard(modelId);

  if (error)
    return (
      <p className="form-error" role="alert">
        {error}{' '}
        <button type="button" className="link-btn" onClick={retry}>
          다시 시도
        </button>
      </p>
    );
  if (!card) return <p className="muted">모델 카드를 불러오는 중…</p>;

  return (
    <div className="model-detail">
      {card.offline && (
        <p className="rec-fallback" role="note">
          {card.fetchedAt
            ? `오프라인이라 저장된 정보를 보여 줘요 (${new Date(card.fetchedAt).toLocaleString()}에 받음).`
            : '오프라인이라 Hugging Face 정보를 받지 못했어요. 앱에 들어 있는 기본 정보만 보여 줘요.'}
        </p>
      )}
      {card.hfUrl && (
        <p>
          <a href={card.hfUrl} target="_blank" rel="noreferrer">
            Hugging Face에서 보기 ({card.hfRepoId})
          </a>
        </p>
      )}

      <h4>구성</h4>
      <dl className="trace-list">
        <Row label="구조">{card.config.architecture ?? dash}</Row>
        <Row label="파라미터">{card.config.paramsB}B</Row>
        <Row label="레이어 수">{card.config.numLayers}</Row>
        <Row label="KV 헤드 수">{card.config.numKvHeads}</Row>
        <Row label="헤드 크기">{card.config.headDim}</Row>
        <Row label="최대 문맥 길이">
          {formatContext(card.config.maxContext)}
        </Row>
        <Row label="라이선스">{card.config.license}</Row>
      </dl>

      <OllamaInfo ollama={card.ollama} />

      <h4>README</h4>
      {card.readme ? (
        <Readme text={card.readme} hfUrl={card.hfUrl} />
      ) : (
        <p className="muted">
          {card.offline
            ? '오프라인이라 README를 볼 수 없어요.'
            : '이 모델은 Hugging Face README가 없어요.'}
        </p>
      )}
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="trace-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function OllamaInfo({ ollama }: { ollama: ModelCard['ollama'] }) {
  if (!ollama)
    return (
      <p className="muted">
        설치하지 않았거나 Ollama가 꺼져 있어 내 PC의 실행 정보는 없어요.
      </p>
    );
  const options = Object.entries(ollama.defaultOptions);
  return (
    <>
      <h4>내 PC에 설치된 모델 ({ollama.ollamaTag})</h4>
      <dl className="trace-list">
        <Row label="파라미터 (Ollama 표기)">{ollama.parameterSize ?? dash}</Row>
        <Row label="양자화">{ollama.quantization ?? dash}</Row>
        {options.map(([key, value]) => (
          <Row key={key} label={`기본 옵션 ${key}`}>
            {Array.isArray(value) ? value.join(', ') : String(value)}
          </Row>
        ))}
      </dl>
      {ollama.template && (
        <details>
          <summary>프롬프트 템플릿</summary>
          <pre className="model-card-pre">{ollama.template}</pre>
        </details>
      )}
    </>
  );
}

// Hugging Face README 맨 앞의 메타데이터(--- 로 감싼 YAML)는 본문이 아니라서 뺀다
export function stripFrontMatter(text: string): string {
  return text.replace(/^﻿?---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, '');
}

// README는 신뢰할 수 없는 외부 글이다. 원본 HTML은 그리지 않고(skipHtml), 이미지는 Hugging Face 도메인만,
// 링크는 새 창 요청으로 보내 Main이 기본 브라우저(shell.openExternal)로 연다(12장 보안)
export function Readme({
  text,
  hfUrl,
}: {
  text: string;
  hfUrl: string | null;
}) {
  return (
    <div className="msg-markdown model-card-readme">
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          a: ({ href, children }) => {
            const url = href ? resolveReadmeUrl(href, hfUrl, 'blob') : null;
            return url ? (
              <a href={url.href} target="_blank" rel="noreferrer">
                {children}
              </a>
            ) : (
              <span>{children}</span>
            );
          },
          img: ({ src, alt }) => {
            const url =
              typeof src === 'string'
                ? resolveReadmeUrl(src, hfUrl, 'resolve')
                : null;
            return url && isHfImage(url) ? (
              <img src={url.href} alt={alt ?? ''} loading="lazy" />
            ) : alt ? (
              <span className="muted">[이미지: {alt}]</span>
            ) : null;
          },
        }}
      >
        {stripFrontMatter(text)}
      </Markdown>
    </div>
  );
}
