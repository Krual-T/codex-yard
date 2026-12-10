import { lazy, Suspense } from 'react';
import { loadMessageReader } from './load-message-reader.ts';
import { MessageMarkdown } from './message-markdown.tsx';

type MessageBodyProps = { text: string; streaming?: boolean; user?: boolean; onFollowup?: (text: string) => void };

function PlainMessage({ text }: { text: string }) {
  return <p className="_Paragraph_1fgd0_2" dir="auto">{text}</p>;
}

const Markdown = lazy(async () => {
  try {
    const { lexMessage, lexUserMessage } = await loadMessageReader();
    return { default: ({ text, streaming = false, user, onFollowup }: MessageBodyProps) =>
      <MessageMarkdown text={text} lex={user ? lexUserMessage : lexMessage} streaming={streaming} onFollowup={onFollowup} /> };
  } catch { return { default: PlainMessage }; }
});
export function MessageBody({ text, streaming = false, user, onFollowup }: MessageBodyProps) {
  const plain = <PlainMessage text={text} />;
  return <div className="yard-source-message-markdown _MarkdownRoot_1fgd0_2" data-markdown-text-style={user ? 'user-message' : 'assistant-message'} dir="auto">
    <Suspense fallback={plain}><Markdown text={text} streaming={streaming} user={user} onFollowup={onFollowup} /></Suspense>
  </div>;
}
