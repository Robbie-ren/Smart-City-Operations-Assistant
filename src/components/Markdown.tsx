import React from "react";

/**
 * A deliberately tiny Markdown renderer for the agent's answers.
 *
 * The synthesis prompt only ever emits bold, inline code, bullets, and
 * paragraphs, so pulling in a full Markdown library would be more dependency
 * than the feature needs. Everything is rendered as React elements — no
 * dangerouslySetInnerHTML — so model output can never inject markup.
 */

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // Alternates on **bold** and `code`.
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  const parts = text.split(pattern);

  parts.forEach((part, i) => {
    if (!part) return;
    const key = `${keyPrefix}-${i}`;
    if (part.startsWith("**") && part.endsWith("**")) {
      nodes.push(<strong key={key}>{part.slice(2, -2)}</strong>);
    } else if (part.startsWith("`") && part.endsWith("`")) {
      nodes.push(<code key={key}>{part.slice(1, -1)}</code>);
    } else {
      nodes.push(<React.Fragment key={key}>{part}</React.Fragment>);
    }
  });

  return nodes;
}

export default function Markdown({ text }: { text: string }) {
  const lines = text.split("\n");
  const blocks: React.ReactNode[] = [];

  let listItems: string[] = [];
  let paragraph: string[] = [];

  const flushList = () => {
    if (listItems.length === 0) return;
    const items = listItems;
    listItems = [];
    blocks.push(
      <ul key={`ul-${blocks.length}`}>
        {items.map((item, i) => (
          <li key={i}>{renderInline(item, `li-${blocks.length}-${i}`)}</li>
        ))}
      </ul>
    );
  };

  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    const joined = paragraph.join(" ");
    paragraph = [];
    blocks.push(
      <p key={`p-${blocks.length}`}>{renderInline(joined, `p-${blocks.length}`)}</p>
    );
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    const heading = line.match(/^(#{1,6})\s+(.*)$/);

    if (bullet) {
      flushParagraph();
      listItems.push(bullet[1]);
    } else if (heading) {
      flushList();
      flushParagraph();
      blocks.push(
        <h3 key={`h-${blocks.length}`}>
          {renderInline(heading[2], `h-${blocks.length}`)}
        </h3>
      );
    } else if (line.trim() === "") {
      flushList();
      flushParagraph();
    } else {
      flushList();
      paragraph.push(line.trim());
    }
  }

  flushList();
  flushParagraph();

  return <>{blocks}</>;
}
