import { useRef, useState } from "react";
import { uploadDatabase } from "../api.js";
import { AlertIcon, CheckIcon, CloseIcon, DatabaseIcon, KeyIcon, UploadIcon } from "./Icons.jsx";

const ALLOWED_EXTS = [".db", ".sqlite", ".sqlite3"];
const MAX_SIZE_BYTES = 50 * 1024 * 1024;

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function DbUploadModal({ isOpen, onClose, onSuccess }) {
  const [selectedFile, setSelectedFile] = useState(null);
  const [apiKey, setApiKey] = useState("");
  const [dragActive, setDragActive] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const fileInputRef = useRef(null);

  if (!isOpen) return null;

  const validateAndSetFile = (file) => {
    setError("");
    if (!file) return;
    const lower = (file.name || "").toLowerCase();
    const hasValidExt = ALLOWED_EXTS.some((ext) => lower.endsWith(ext));
    if (!hasValidExt) {
      setSelectedFile(null);
      setError(`Unsupported database format. Allowed: ${ALLOWED_EXTS.join(", ")}`);
      return;
    }
    if (file.size > MAX_SIZE_BYTES) {
      setSelectedFile(null);
      setError("File exceeds the 50 MB maximum upload size.");
      return;
    }
    setSelectedFile(file);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer?.files?.[0];
    validateAndSetFile(file);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!selectedFile || uploading) return;
    setUploading(true);
    setError("");

    try {
      const result = await uploadDatabase(selectedFile, apiKey);
      onSuccess({
        fileId: result.file_id,
        filename: result.filename || selectedFile.name,
        status: result.status || "uploaded",
      });
      setSelectedFile(null);
      onClose();
    } catch (err) {
      setError(err.message || "Failed to upload database.");
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="db-upload-title">
      <div className="modal-card">
        <div className="modal-header">
          <div className="modal-title-group">
            <span className="modal-icon">
              <DatabaseIcon size={17} />
            </span>
            <div>
              <h2 id="db-upload-title">Connect SQLite Database</h2>
              <p>Upload a `.db`, `.sqlite`, or `.sqlite3` file (max 50 MB) for this session.</p>
            </div>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={uploading}
            aria-label="Close database upload dialog"
          >
            <CloseIcon size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="modal-body">
          <div
            className={`dropzone ${dragActive ? "is-drag" : ""} ${selectedFile ? "has-file" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".db,.sqlite,.sqlite3"
              className="sr-only"
              onChange={(e) => validateAndSetFile(e.target.files?.[0])}
            />
            <div className="dropzone-icon">
              {selectedFile ? <CheckIcon size={18} /> : <UploadIcon size={18} />}
            </div>
            {selectedFile ? (
              <div className="dropzone-text">
                <strong>{selectedFile.name}</strong>
                <span>{formatBytes(selectedFile.size)} &middot; Click to replace file</span>
              </div>
            ) : (
              <div className="dropzone-text">
                <strong>Click to select or drag and drop a SQLite file</strong>
                <span>Validated via SQLite header before creating a session</span>
              </div>
            )}
          </div>

          <label className="field-group">
            <span className="field-label">
              <KeyIcon size={13} />
              <span>Upload API Key (optional `X-API-Key` header)</span>
            </span>
            <input
              type="password"
              className="text-input"
              placeholder="Enter UPLOAD_API_KEY if configured on server"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              disabled={uploading}
              autoComplete="off"
            />
          </label>

          {error && (
            <div className="error-box" role="alert">
              <span className="error-icon">
                <AlertIcon size={14} />
              </span>
              <div>
                <strong>Upload failed</strong>
                <p>{error}</p>
              </div>
            </div>
          )}

          <div className="modal-footer">
            <button type="button" className="btn-secondary" onClick={onClose} disabled={uploading}>
              Cancel
            </button>
            <button type="submit" className="btn-primary" disabled={!selectedFile || uploading}>
              {uploading ? "Uploading..." : "Upload & Activate Session"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
