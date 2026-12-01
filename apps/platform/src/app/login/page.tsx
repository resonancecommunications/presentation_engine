"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { AlertCircle, ArrowRight } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { Wordmark } from "@/components/ui";

function LoginForm() {
  const params = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/login", { body: { email, password } });
      const next = params.get("next");
      // Only allow same-site relative redirects.
      window.location.href = next && next.startsWith("/") && !next.startsWith("//") ? next : "/events";
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form className="stack-lg" onSubmit={submit}>
      <div className="stack-sm">
        <h1>Sign In</h1>
        <p className="muted">Welcome back. Sign in to run your events.</p>
      </div>
      {error && (
        <div className="error" role="alert">
          <AlertCircle />
          <span>{error}</span>
        </div>
      )}
      <div className="stack">
        <label>
          Email
          <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label>
          Password
          <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
      </div>
      <button className="btn-primary btn-lg btn-block" disabled={busy}>
        {busy ? "Signing In…" : "Sign In"}
        {!busy && <ArrowRight />}
      </button>
    </form>
  );
}

export default function LoginPage() {
  return (
    <div className="auth">
      <section className="auth-brand">
        <Wordmark />
        <div className="tagline">
          <h2>
            Every cue, <em>on time.</em>
          </h2>
          <p>Plan the program, prepare every file and run the show from one place, even when the venue loses internet.</p>
        </div>
        <span className="xsmall" style={{ color: "rgb(255 255 255 / .45)" }}>
          Resonance Communications
        </span>
        <svg className="auth-rings" viewBox="0 0 520 520" fill="none" aria-hidden="true">
          {[60, 120, 180, 240].map((r, i) => (
            <circle key={r} cx="260" cy="260" r={r} stroke="#01d2b2" strokeOpacity={0.5 - i * 0.1} strokeWidth="1.5" />
          ))}
          <circle cx="260" cy="260" r="14" fill="#01d2b2" />
        </svg>
      </section>
      <section className="auth-form">
        <Suspense>
          <LoginForm />
        </Suspense>
      </section>
    </div>
  );
}
