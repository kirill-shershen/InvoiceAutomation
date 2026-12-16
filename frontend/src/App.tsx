import { useState, useEffect, useRef, useCallback, type FormEvent, type DragEvent } from "react";
import { Routes, Route, Link, useNavigate } from "react-router-dom";
import { useAuth, RequireAuth } from "./auth";

function Signup() {
  const { signup } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState("");

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    const fd = new FormData(e.currentTarget);
    const password = fd.get("password") as string;
    if (password !== fd.get("confirm")) {
      setError("Passwords do not match");
      return;
    }
    try {
      await signup(
        fd.get("email") as string,
        fd.get("name") as string,
        password,
      );
      navigate("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Signup failed");
    }
  }

  return (
    <form onSubmit={handleSubmit}>
      <h1>Sign up</h1>
      {error && <p style={{ color: "red" }}>{error}</p>}
      <div>
        <label>
          Email
          <input name="email" type="email" required />
        </label>
      </div>
      <div>
        <label>
          Name
          <input name="name" required />
        </label>
      </div>
      <div>
        <label>
          Password
          <input name="password" type="password" required />
        </label>
      </div>
      <div>
        <label>
          Confirm password
          <input name="confirm" type="password" required />
        </label>
      </div>
      <button type="submit">Sign up</button>
      <p>
        Already have an account? <Link to="/login">Log in</Link>
      </p>
    </form>
  );
}

function Login() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState("");

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    const fd = new FormData(e.currentTarget);
    try {
      await login(fd.get("email") as string, fd.get("password") as string);
      navigate("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Login failed");
    }
  }

  return (
    <form onSubmit={handleSubmit}>
      <h1>Log in</h1>
      {error && <p style={{ color: "red" }}>{error}</p>}
      <div>
        <label>
          Email
          <input name="email" type="email" required />
        </label>
      </div>
      <div>
        <label>
          Password
          <input name="password" type="password" required />
        </label>
      </div>
      <button type="submit">Log in</button>
      <p>
        No account? <Link to="/signup">Sign up</Link>
      </p>
    </form>
  );
}

interface ExtractionData {
  id: number;
  document_id: number;
  status: string;
  extracted_data: Record<string, unknown> | null;
  created_at: string;
}

interface Doc {
  id: number;
  filename: string;
  content_type: string;
  uploaded_at: string;
  extraction_status: string | null;
}

const ACCEPTED_TYPES = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);
const ACCEPTED_EXTENSIONS = [".pdf", ".docx"];

function Home() {
  const { contractor, token, logout } = useAuth();
  const [docs, setDocs] = useState<Doc[]>([]);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [extracting, setExtracting] = useState<number | null>(null);
  const [viewExtraction, setViewExtraction] = useState<ExtractionData | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const headers = useCallback(
    () => ({ Authorization: `Bearer ${token}` }),
    [token],
  );

  useEffect(() => {
    fetch("/api/documents", { headers: headers() })
      .then((r) => {
        if (r.status === 401) { logout(); return []; }
        return r.json();
      })
      .then(setDocs)
      .catch(() => {});
  }, [headers, logout]);

  async function upload(file: File) {
    setError("");
    const ext = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
    if (!ACCEPTED_EXTENSIONS.includes(ext)) {
      setError("Unsupported file type. Please upload a PDF or DOCX file.");
      return;
    }
    setUploading(true);
    const fd = new FormData();
    fd.append("file", file);
    try {
      const res = await fetch("/api/documents/upload", {
        method: "POST",
        headers: headers(),
        body: fd,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Upload failed (${res.status})`);
      }
      const doc: Doc = await res.json();
      setDocs((prev) => [doc, ...prev]);
      if (fileRef.current) fileRef.current.value = "";
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  }

  async function extractDoc(docId: number) {
    setError("");
    setExtracting(docId);
    try {
      const res = await fetch(`/api/documents/${docId}/extract`, {
        method: "POST",
        headers: headers(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Extraction failed (${res.status})`);
      }
      setDocs((prev) =>
        prev.map((d) => (d.id === docId ? { ...d, extraction_status: "pending" } : d)),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Extraction failed");
    } finally {
      setExtracting(null);
    }
  }

  async function showExtraction(docId: number) {
    if (viewExtraction?.document_id === docId) {
      setViewExtraction(null);
      return;
    }
    const res = await fetch(`/api/documents/${docId}/extraction`, {
      headers: headers(),
    });
    if (res.ok) {
      setViewExtraction(await res.json());
    }
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) upload(file);
  }

  function onFileChange(e: FormEvent<HTMLInputElement>) {
    const file = e.currentTarget.files?.[0];
    if (file) upload(file);
  }

  return (
    <div>
      <h1>Invoice Automation</h1>
      <p>Welcome, {contractor?.name}</p>
      <button onClick={logout}>Log out</button>

      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        style={{
          border: `2px dashed ${dragging ? "#2563eb" : "#ccc"}`,
          borderRadius: 8,
          padding: 24,
          textAlign: "center",
          marginTop: 24,
          background: dragging ? "#eff6ff" : undefined,
        }}
      >
        <p>Drag a PDF or DOCX file here, or choose one below</p>
        <input
          ref={fileRef}
          type="file"
          accept=".pdf,.docx"
          onChange={onFileChange}
        />
        {uploading && <p>Uploading…</p>}
        {error && <p style={{ color: "red" }}>{error}</p>}
      </div>

      {docs.length > 0 && (
        <table style={{ marginTop: 24, width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th style={{ textAlign: "left", borderBottom: "1px solid #ccc", padding: 8 }}>Filename</th>
              <th style={{ textAlign: "left", borderBottom: "1px solid #ccc", padding: 8 }}>Type</th>
              <th style={{ textAlign: "left", borderBottom: "1px solid #ccc", padding: 8 }}>Uploaded</th>
              <th style={{ textAlign: "left", borderBottom: "1px solid #ccc", padding: 8 }}>Extraction</th>
            </tr>
          </thead>
          <tbody>
            {docs.map((d) => (
              <tr key={d.id}>
                <td style={{ padding: 8, borderBottom: "1px solid #eee" }}>{d.filename}</td>
                <td style={{ padding: 8, borderBottom: "1px solid #eee" }}>{d.content_type}</td>
                <td style={{ padding: 8, borderBottom: "1px solid #eee" }}>
                  {new Date(d.uploaded_at).toLocaleString()}
                </td>
                <td style={{ padding: 8, borderBottom: "1px solid #eee" }}>
                  {extracting === d.id ? (
                    <span>Extracting…</span>
                  ) : d.extraction_status === "pending" ? (
                    <button onClick={() => showExtraction(d.id)}>
                      {viewExtraction?.document_id === d.id ? "Hide" : "View"} extraction
                    </button>
                  ) : d.extraction_status === "failed" ? (
                    <span style={{ color: "red" }}>Failed</span>
                  ) : (
                    <button onClick={() => extractDoc(d.id)}>Extract</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {viewExtraction?.extracted_data && (
        <div style={{ marginTop: 24, padding: 16, border: "1px solid #ccc", borderRadius: 8 }}>
          <h3>Extracted data</h3>
          {viewExtraction.extracted_data.customer && (
            <div>
              <h4>Customer</h4>
              <p>
                {(viewExtraction.extracted_data.customer as Record<string, string>).name}
                {" — "}
                {(viewExtraction.extracted_data.customer as Record<string, string>).email}
              </p>
              <p>{(viewExtraction.extracted_data.customer as Record<string, string>).address}</p>
            </div>
          )}
          {viewExtraction.extracted_data.sender && (
            <div>
              <h4>Sender</h4>
              <p>
                {(viewExtraction.extracted_data.sender as Record<string, string>).name}
                {" — "}
                {(viewExtraction.extracted_data.sender as Record<string, string>).email}
              </p>
            </div>
          )}
          {Array.isArray(viewExtraction.extracted_data.line_items) && (
            <div>
              <h4>Line items</h4>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr>
                    <th style={{ textAlign: "left", padding: 4, borderBottom: "1px solid #ccc" }}>Description</th>
                    <th style={{ textAlign: "right", padding: 4, borderBottom: "1px solid #ccc" }}>Qty</th>
                    <th style={{ textAlign: "right", padding: 4, borderBottom: "1px solid #ccc" }}>Unit price</th>
                  </tr>
                </thead>
                <tbody>
                  {(viewExtraction.extracted_data.line_items as Array<Record<string, unknown>>).map(
                    (item, i) => (
                      <tr key={i}>
                        <td style={{ padding: 4, borderBottom: "1px solid #eee" }}>{String(item.description)}</td>
                        <td style={{ padding: 4, borderBottom: "1px solid #eee", textAlign: "right" }}>{String(item.quantity)}</td>
                        <td style={{ padding: 4, borderBottom: "1px solid #eee", textAlign: "right" }}>{String(item.unit_price)}</td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </div>
          )}
          {viewExtraction.extracted_data.payment_terms && (
            <p><strong>Payment terms:</strong> {String(viewExtraction.extracted_data.payment_terms)}</p>
          )}
          {viewExtraction.extracted_data.currency && (
            <p><strong>Currency:</strong> {String(viewExtraction.extracted_data.currency)}</p>
          )}
          {viewExtraction.extracted_data.contract_reference && (
            <p><strong>Contract ref:</strong> {String(viewExtraction.extracted_data.contract_reference)}</p>
          )}
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <Routes>
      <Route path="/signup" element={<Signup />} />
      <Route path="/login" element={<Login />} />
      <Route
        path="/"
        element={
          <RequireAuth>
            <Home />
          </RequireAuth>
        }
      />
    </Routes>
  );
}
