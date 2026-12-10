import { useState } from "react";
import { CheckIcon, CodeIcon, CopyIcon } from "./Icons.jsx";

const SQL_KEYWORDS = new Set([
  "SELECT", "FROM", "WHERE", "GROUP", "BY", "ORDER", "LIMIT", "OFFSET", "AS",
  "JOIN", "INNER", "LEFT", "RIGHT", "OUTER", "CROSS", "ON", "AND", "OR", "NOT",
  "IN", "IS", "NULL", "DESC", "ASC", "DISTINCT", "HAVING", "CASE", "WHEN",
  "THEN", "ELSE", "END", "UNION", "ALL", "WITH", "OVER", "PARTITION", "BETWEEN",
  "LIKE", "EXISTS", "CAST", "CREATE", "TABLE", "INSERT", "UPDATE", "DELETE",
]);

const SQL_FUNCTIONS = new Set([
  "SUM", "AVG", "COUNT", "MIN", "MAX", "ROUND", "COALESCE", "IFNULL",
  "NULLIF", "STRFTIME", "DATE", "DATETIME", "LOWER", "UPPER", "TRIM", "LENGTH",
]);

export default function SqlCodeBlock({ code, label = "SQL", language = "sql" }) {
  const [copied, setCopied] = useState(false);

  if (!code) return null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard failures in restricted contexts
    }
  };

  const isSql = language.toLowerCase() === "sql";
  const tokens = isSql
    ? code.split(/('[^']*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g)
    : null;

  return (
    <div className="code-card">
      <div className="code-toolbar">
        <span className="code-lang">
          <CodeIcon size={13} />
          <span>{label}</span>
        </span>
        <button
          type="button"
          className={`copy-btn ${copied ? "is-copied" : ""}`}
          onClick={handleCopy}
          aria-label={`Copy ${label}`}
        >
          {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre className="code-block">
        <code>
          {isSql && tokens
            ? tokens.map((tok, idx) => {
                if (!tok) return null;
                if (tok.startsWith("'") && tok.endsWith("'")) {
                  return <span key={idx} className="tok-str">{tok}</span>;
                }
                if (/^\d+(?:\.\d+)?$/.test(tok)) {
                  return <span key={idx} className="tok-num">{tok}</span>;
                }
                const upper = tok.toUpperCase();
                if (SQL_KEYWORDS.has(upper)) {
                  return <span key={idx} className="tok-kw">{tok}</span>;
                }
                if (SQL_FUNCTIONS.has(upper)) {
                  return <span key={idx} className="tok-fn">{tok}</span>;
                }
                return tok;
              })
            : code}
        </code>
      </pre>
    </div>
  );
}
