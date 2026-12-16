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

interface Doc {
  id: number;
  filename: string;
  content_type: string;
  uploaded_at: string;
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
  const fileRef = useRef<HTMLInputElement>(null);

  const headers = useCallback(
    () => ({ Authorization: `Bearer ${token}` }),
    [token],
  );

  useEffect(() => {
    fetch("/api/documents", { headers: headers() })
      .then((r) => r.json())
      .then(setDocs)
      .catch(() => {});
  }, [headers]);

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
              </tr>
            ))}
          </tbody>
        </table>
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
