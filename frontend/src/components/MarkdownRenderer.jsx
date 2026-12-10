import SqlCodeBlock from "./SqlCodeBlock.jsx";

function renderInline(text, keyPrefix = "in") {
  if (!text) return null;

  // Match inline code, links, bold, or italic tokens
  const pattern = /(`[^`\n]+`|\[[^\]]+\]\(https?:\/\/[^\s)]+\)|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g;
  const parts = text.split(pattern);

  return parts.map((part, idx) => {
    if (!part) return null;
    const key = `${keyPrefix}-${idx}`;

    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      return (
        <code key={key} className="md-inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }

    const linkMatch = part.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
    if (linkMatch) {
      return (
        <a
          key={key}
          href={linkMatch[2]}
          target="_blank"
          rel="noopener noreferrer"
          className="md-link"
        >
          {linkMatch[1]}
        </a>
      );
    }

    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={key}>{part.slice(2, -2)}</strong>;
    }

    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
      return <em key={key}>{part.slice(1, -1)}</em>;
    }

    return part;
  });
}

function parseMarkdownBlocks(rawText, isStreaming) {
  const text = String(rawText || "");
  const blocks = [];

  // Split by fenced code blocks, handling an unclosed fence gracefully while streaming
  const lines = text.split(/\r?\n/);
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fenceMatch = line.match(/^```([A-Za-z0-9_-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || "code";
      const codeLines = [];
      i += 1;
      let closed = false;
      while (i < lines.length) {
        if (/^```\s*$/.test(lines[i])) {
          closed = true;
          i += 1;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }
      blocks.push({
        type: "code",
        lang,
        code: codeLines.join("\n"),
        incomplete: !closed && isStreaming,
      });
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line.trim())) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    // Headings
    const headingMatch = line.match(/^(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      blocks.push({
        type: "heading",
        level: headingMatch[1].length,
        text: headingMatch[2],
      });
      i += 1;
      continue;
    }

    // Blockquote
    if (line.startsWith(">")) {
      const quoteLines = [];
      while (i < lines.length && lines[i].startsWith(">")) {
        quoteLines.push(lines[i].replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push({ type: "blockquote", text: quoteLines.join("\n") });
      continue;
    }

    // Markdown table (header + separator)
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      /^\s*\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(lines[i + 1])
    ) {
      const splitRow = (rowLine) =>
        rowLine
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim());

      const headers = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(splitRow(lines[i]));
        i += 1;
      }
      blocks.push({ type: "table", headers, rows });
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ""));
        i += 1;
      }
      blocks.push({ type: "ul", items });
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ""));
        i += 1;
      }
      blocks.push({ type: "ol", items });
      continue;
    }

    // Paragraph
    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i]) &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !lines[i].startsWith(">") &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push({ type: "p", text: paraLines.join(" ") });
  }

  return blocks;
}

export default function MarkdownRenderer({ content, isStreaming = false }) {
  const blocks = parseMarkdownBlocks(content, isStreaming);

  if (blocks.length === 0 && isStreaming) {
    return (
      <div className="md-prose">
        <span className="cursor-blink" aria-label="Generating response" />
      </div>
    );
  }

  return (
    <div className="md-prose">
      {blocks.map((block, idx) => {
        const isLast = idx === blocks.length - 1;
        const cursor = isLast && isStreaming ? <span className="cursor-blink" aria-hidden="true" /> : null;

        switch (block.type) {
          case "heading": {
            const Tag = `h${Math.min(Math.max(block.level, 1), 4)}`;
            return (
              <Tag key={idx} className={`md-h md-h${block.level}`}>
                {renderInline(block.text, `h-${idx}`)}
                {cursor}
              </Tag>
            );
          }

          case "code":
            return (
              <div key={idx} className="md-code-wrap">
                <SqlCodeBlock
                  code={block.code}
                  label={block.lang.toUpperCase()}
                  language={block.lang}
                />
                {cursor}
              </div>
            );

          case "blockquote":
            return (
              <blockquote key={idx} className="md-quote">
                {renderInline(block.text, `q-${idx}`)}
                {cursor}
              </blockquote>
            );

          case "ul":
            return (
              <ul key={idx} className="md-list">
                {block.items.map((item, j) => (
                  <li key={j}>
                    {renderInline(item, `ul-${idx}-${j}`)}
                    {isLast && j === block.items.length - 1 ? cursor : null}
                  </li>
                ))}
              </ul>
            );

          case "ol":
            return (
              <ol key={idx} className="md-list md-ol">
                {block.items.map((item, j) => (
                  <li key={j}>
                    {renderInline(item, `ol-${idx}-${j}`)}
                    {isLast && j === block.items.length - 1 ? cursor : null}
                  </li>
                ))}
              </ol>
            );

          case "table":
            return (
              <div key={idx} className="table-scroll md-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      {block.headers.map((h, j) => (
                        <th key={j}>{renderInline(h, `th-${idx}-${j}`)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rIdx) => (
                      <tr key={rIdx}>
                        {block.headers.map((_, cIdx) => (
                          <td key={cIdx}>{renderInline(row[cIdx] || "", `td-${idx}-${rIdx}-${cIdx}`)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );

          case "hr":
            return <hr key={idx} className="md-hr" />;

          case "p":
          default:
            return (
              <p key={idx} className="md-p">
                {renderInline(block.text, `p-${idx}`)}
                {cursor}
              </p>
            );
        }
      })}
    </div>
  );
}
