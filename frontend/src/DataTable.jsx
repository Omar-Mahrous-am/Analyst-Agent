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

export default function DataTable({ data }) {
  if (data === null || data === undefined) return null;

  if (!Array.isArray(data)) {
    return (
      <pre className="code-block">
        {typeof data === "string" ? data : JSON.stringify(data, null, 2)}
      </pre>
    );
  }

  if (data.length === 0) {
    return <p className="muted-note">Query returned 0 rows.</p>;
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
      return typeof sample === "number" && !/id$/i.test(col);
    })
  );

  return (
    <div className="table-section">
      <div className="table-meta-bar">
        <span className="table-meta-pill">
          {total.toLocaleString()} {total === 1 ? "row" : "rows"} &middot; {columns.length}{" "}
          {columns.length === 1 ? "column" : "columns"}
        </span>
        {total > MAX_ROWS && (
          <span className="table-meta-note">Showing first {rows.length} rows</span>
        )}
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
