import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

// 모델 답의 마크다운(제목·굵게·목록·코드·표)을 서식으로 보여 준다(F5 상담·해결 공통).
// 원본 HTML은 그리지 않는다(react-markdown 기본값). 앱 창이 외부 페이지·이미지를 불러오지 않도록
// 링크는 글자로, 이미지는 대체 텍스트로만 보여 준다(agent-coding-rules 3장).
export function MessageText({ text }: { text: string }) {
  return (
    <div className="msg-text msg-markdown">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ children }) => <span className="md-link">{children}</span>,
          img: ({ alt }) => (alt ? <span>[{alt}]</span> : null),
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}
