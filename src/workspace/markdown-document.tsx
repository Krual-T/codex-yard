import { ChevronDown } from 'lucide-react';
import { useMemo } from 'react';
import { stringify } from 'yaml';
import { splitMarkdownFrontmatter } from './markdown-frontmatter.ts';
import { MessageBody } from './message-body.tsx';

function MetadataValue({ value, field, depth = 0 }: { value: unknown; field: string; depth?: number }) {
  if (depth > 8) return <pre>{stringify(value, { lineWidth: 0 })}</pre>;
  if (Array.isArray(value)) return value.length ? <ul>{value.map((item, index) =>
    <li key={index}><MetadataValue value={item} field={field} depth={depth + 1} /></li>)}</ul> : <span>[]</span>;
  if (value instanceof Map) return <dl>{[...value].map(([key, item], index) => <div key={index}>
    <dt>{String(key)}</dt><dd><MetadataValue value={item} field={String(key)} depth={depth + 1} /></dd>
  </div>)}</dl>;
  if (typeof value === 'boolean') return <input type="checkbox" checked={value} disabled aria-label={field} />;
  if (typeof value !== 'string') return <span>{value === null ? 'null' : String(value)}</span>;
  // Explicit property destinations share the document's host and link handling.
  const link = /^(?:resource|path|url|link)$/i.test(field) && /^(?:https?:\/\/|file:\/\/|\.?\.?\/|[^\s]+\.m(?:d|arkdown)(?:#.*)?$)/i.test(value)
    && !/[\n<>]/.test(value);
  return <MessageBody text={link ? `[${value.replace(/[\\[\]]/g, '\\$&')}](<${value}>)` : value} />;
}

export default function MarkdownDocument({ text }: { text: string }) {
  const { body, metadata } = useMemo(() => splitMarkdownFrontmatter(text), [text]);
  return <>
    {metadata && (metadata.invalid || metadata.fields.length > 0) && <details className="yard-source-file-metadata">
      <summary><ChevronDown size={14} aria-hidden="true" />元数据 <span>{metadata.invalid ? '格式待修正' : metadata.fields.length + ' 项'}</span></summary>
      <section aria-label="Metadata">
        {metadata.invalid ? <><p role="status">无法解析元数据，已保留原文。</p><pre>{metadata.raw}</pre></> :
          <dl>{metadata.fields.map(({ key, value }, index) => <div key={index}><dt>{key}</dt><dd><MetadataValue value={value} field={key} /></dd></div>)}</dl>}
      </section>
    </details>}
    <MessageBody text={body} />
  </>;
}
