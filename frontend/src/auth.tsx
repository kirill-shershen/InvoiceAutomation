import {
  createContext,
  useContext,
  useState,
  useCallback,
  type ReactNode,
} from "react";
import { Navigate } from "react-router-dom";

interface Contractor {
  id: number;
  email: string;
  name: string;
}

interface AuthContextValue {
  contractor: Contractor | null;
  token: string | null;
  signup: (email: string, name: string, password: string) => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function loadStored(): { token: string; contractor: Contractor } | null {
  const token = localStorage.getItem("token");
  const raw = localStorage.getItem("contractor");
  if (!token || !raw) return null;
  try {
    return { token, contractor: JSON.parse(raw) };
  } catch {
    return null;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState(loadStored);

  const handleAuth = useCallback(
    async (url: string, body: Record<string, string>) => {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Request failed (${res.status})`);
      }
      const data = await res.json();
      localStorage.setItem("token", data.token);
      localStorage.setItem("contractor", JSON.stringify(data.contractor));
      setState({ token: data.token, contractor: data.contractor });
    },
    [],
  );

  const signup = useCallback(
    (email: string, name: string, password: string) =>
      handleAuth("/api/auth/signup", { email, name, password }),
    [handleAuth],
  );

  const login = useCallback(
    (email: string, password: string) =>
      handleAuth("/api/auth/login", { email, password }),
    [handleAuth],
  );

  const logout = useCallback(() => {
    localStorage.removeItem("token");
    localStorage.removeItem("contractor");
    setState(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        contractor: state?.contractor ?? null,
        token: state?.token ?? null,
        signup,
        login,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const { token } = useAuth();
  if (!token) return <Navigate to="/login" replace />;
  return children;
}
