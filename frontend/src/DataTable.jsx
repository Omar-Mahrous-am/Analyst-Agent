const MAX_ROWS = 200;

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

  return (
    <div className="table-section">
      <div className="table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              {columns.map((col) => (
                <th key={col}>{col}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i}>
                {columns.map((col) => {
                  const val = row[col];
                  return (
                    <td key={col}>
                      {val === null || val === undefined
                        ? "—"
                        : typeof val === "object"
                        ? JSON.stringify(val)
                        : String(val)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {total > MAX_ROWS && (
        <p className="muted-note">
          Showing {rows.length} of {total} rows
        </p>
      )}
    </div>
  );
}
