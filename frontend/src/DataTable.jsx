import { useState } from "react";
import { CheckIcon, DownloadIcon } from "./components/Icons.jsx";

const MAX_ROWS = 200;

function formatValue(val) {
  if (val === null || val === undefined) return "—";
  if (typeof val === "number") {
    if (Number.isInteger(val)) return val.toLocaleString();
    return val.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }
  if (typeof val === "object") return JSON.stringify(val);
  return String(val);
}

function escapeCsvCell(val) {
  if (val === null || val === undefined) return "";
  const str = typeof val === "object" ? JSON.stringify(val) : String(val);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export default function DataTable({ data, filenamePrefix = "query-results" }) {
  const [exported, setExported] = useState(false);

  if (data === null || data === undefined) return null;

  if (!Array.isArray(data)) {
    return (
      <pre className="code-block">
        {typeof data === "string" ? data : JSON.stringify(data, null, 2)}
      </pre>
    );
  }

  if (data.length === 0) {
    return (
      <div className="empty-table-state">
        Query executed successfully and returned 0 rows.
      </div>
    );
  }

  if (typeof data[0] !== "object" || data[0] === null || Array.isArray(data[0])) {
    return <pre className="code-block">{JSON.stringify(data, null, 2)}</pre>;
  }

  const columns = Object.keys(data[0]);
  const total = data.length;
  const rows = data.slice(0, MAX_ROWS);

  const numericCols = new Set(
    columns.filter((col) => {
      const sample = rows.find((r) => r[col] !== null && r[col] !== undefined)?.[col];
      return typeof sample === "number" && !/(^id$|_id$)/i.test(col);
    })
  );

  const handleExportCsv = () => {
    const header = columns.map(escapeCsvCell).join(",");
    const body = data
      .map((row) => columns.map((col) => escapeCsvCell(row[col])).join(","))
      .join("\n");
    const csv = `${header}\n${body}`;
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${filenamePrefix}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setExported(true);
    setTimeout(() => setExported(false), 1600);
  };

  return (
    <div className="table-section">
      <div className="table-meta-bar">
        <div className="table-meta-left">
          <span className="table-meta-pill">
            {total.toLocaleString()} {total === 1 ? "row" : "rows"} &middot; {columns.length}{" "}
            {columns.length === 1 ? "column" : "columns"}
          </span>
          {total > MAX_ROWS && (
            <span className="table-meta-note">Showing first {rows.length} rows</span>
          )}
        </div>
        <button
          type="button"
          className="table-export-btn"
          onClick={handleExportCsv}
          title="Download full table as CSV"
        >
          {exported ? <CheckIcon size={13} /> : <DownloadIcon size={13} />}
          <span>{exported ? "Exported" : "Export CSV"}</span>
        </button>
      </div>

      <div className="table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              {columns.map((col) => (
                <th key={col} className={numericCols.has(col) ? "num-col" : ""}>
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i}>
                {columns.map((col) => {
                  const val = row[col];
                  const isNull = val === null || val === undefined;
                  return (
                    <td
                      key={col}
                      className={`${numericCols.has(col) ? "num-col" : ""} ${
                        isNull ? "null-cell" : ""
                      }`}
                    >
                      {formatValue(val)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
