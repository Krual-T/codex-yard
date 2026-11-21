import { useMemo } from 'react';
import { splitMarkdownFrontmatter } from './markdown-frontmatter.ts';
import { MessageBody } from './message-body.tsx';

export default function MarkdownDocument({ text }: { text: string }) {
  const { body, metadata } = useMemo(() => splitMarkdownFrontmatter(text), [text]);
  return <>
    {metadata && (metadata.invalid || metadata.fields.length > 0) && <section className="yard-source-file-metadata" aria-label="Metadata">
      <h2>Metadata</h2>
      {metadata.invalid ? <><p role="status">无法解析元数据，已保留原文。</p><pre>{metadata.raw}</pre></> :
        <dl>{metadata.fields.map(({ key, value }, index) => <div key={index}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>}
    </section>}
    <MessageBody text={body} />
  </>;
}
