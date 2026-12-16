import { useState, type FormEvent } from "react";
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

function Home() {
  const { contractor, logout } = useAuth();
  return (
    <div>
      <h1>Invoice Automation</h1>
      <p>Welcome, {contractor?.name}</p>
      <button onClick={logout}>Log out</button>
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
