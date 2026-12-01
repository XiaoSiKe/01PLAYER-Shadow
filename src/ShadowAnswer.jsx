import { memo } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { cjkFriendlyStrong } from '@deepseek-ai/dsh-client-ui-primitives/src/markdown/cjkFriendlyStrong.ts';

// Match DSH's emphasis rules when Chinese punctuation touches the closing **.
function shadowEmphasis() {
  const data = this.data();
  (data.micromarkExtensions ??= []).push(cjkFriendlyStrong());
}

const plugins = [[remarkGfm, { singleTilde: false }], shadowEmphasis];
const components = {
  table: ({ children }) => (
    <div className="shadow-table-scroll"><table>{children}</table></div>
  ),
  a: ({ href, children }) => /^https?:\/\//i.test(href || '')
    ? <a href={href} target="_blank" rel="noreferrer">{children}</a>
    : <>{children}</>,
  // Reading a private conversation must not fetch model-supplied images.
  img: ({ alt }) => alt || null,
};

export default memo(function ShadowAnswer({ text }) {
  return (
    <div className="shadow-prose">
      <Markdown remarkPlugins={plugins} components={components}>{text}</Markdown>
    </div>
  );
});
