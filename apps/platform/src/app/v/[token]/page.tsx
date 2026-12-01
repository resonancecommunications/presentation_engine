"use client";

import { use, useEffect, useState } from "react";
import { AlertCircle, ArrowRight, CalendarDays, MapPin } from "lucide-react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { fmtDate, fmtTime } from "@/lib/format";
import { Wordmark } from "@/components/ui";

interface InviteInfo {
  event: { id: string; title: string; startsAt: string; venue: string | null };
  me: { name: string; role: string } | null;
}

/**
 * Where a viewer's QR code leads. Signed in: join the event in one tap.
 * Otherwise: create a viewer account (or sign in) and land on the event.
 */
export default function ViewerInvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [closed, setClosed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ name: "", email: "", password: "" });

  useEffect(() => {
    fetch(`/api/viewer-invite/${encodeURIComponent(token)}`, { cache: "no-store", credentials: "same-origin" })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new ApiError(res.status, data.error?.code ?? "error", data.error?.message ?? "This invite is not valid");
        setInfo(data as InviteInfo);
      })
      .catch((err) => setClosed(errorMessage(err)));
  }, [token]);

  const go = (eventId: string) => (window.location.href = `/events/${eventId}`);

  async function join() {
    setBusy(true);
    setError(null);
    try {
      go((await api<{ event: { id: string } }>(`/api/viewer-invite/${encodeURIComponent(token)}/accept`, { method: "POST" })).event.id);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  async function signUp(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      go((await api<{ event: { id: string } }>(`/api/viewer-invite/${encodeURIComponent(token)}/signup`, { method: "POST", body: form })).event.id);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <div className="viewer-join stack-lg" data-testid="viewer-join">
      <Wordmark />
      {closed ? (
        <div className="card stack">
          <h1>Invite Not Valid</h1>
          <div className="error" role="alert">
            <AlertCircle />
            <span>{closed}</span>
          </div>
          <p className="muted">Ask the administrator for the event's current QR code.</p>
        </div>
      ) : !info ? (
        <div className="skeleton" style={{ height: 260 }} />
      ) : (
        <div className="card stack-lg">
          <div className="stack-sm">
            <span className="eyebrow">You're invited to follow</span>
            <h1>{info.event.title}</h1>
            <div className="meta">
              <span>
                <CalendarDays />
                {fmtDate(info.event.startsAt)} · {fmtTime(info.event.startsAt)}
              </span>
              {info.event.venue && (
                <span>
                  <MapPin />
                  {info.event.venue}
                </span>
              )}
            </div>
            <p className="muted small">See the program as it runs, the people at the event, and updates — with notifications on your phone.</p>
          </div>
          {error && (
            <div className="error" role="alert">
              <AlertCircle />
              <span>{error}</span>
            </div>
          )}
          {info.me ? (
            <div className="stack">
              <p>
                Signed in as <strong>{info.me.name}</strong>.
              </p>
              <button className="btn-primary btn-lg btn-block" disabled={busy} onClick={() => void join()}>
                {busy ? "Joining…" : "Join the Event"}
                {!busy && <ArrowRight />}
              </button>
            </div>
          ) : (
            <form className="stack" onSubmit={signUp} data-testid="viewer-signup">
              <label>
                Your name
                <input required maxLength={120} autoComplete="name" value={form.name} onChange={set("name")} />
              </label>
              <label>
                Email
                <input type="email" required autoComplete="email" value={form.email} onChange={set("email")} />
              </label>
              <label>
                Choose a password
                <input type="password" required minLength={10} autoComplete="new-password" value={form.password} onChange={set("password")} />
                <span className="hint">At least 10 characters.</span>
              </label>
              <button className="btn-primary btn-lg btn-block" disabled={busy}>
                {busy ? "Creating Your Account…" : "Create Account and Join"}
                {!busy && <ArrowRight />}
              </button>
              <p className="muted small" style={{ textAlign: "center" }}>
                Already have an account? <a href={`/login?next=${encodeURIComponent(`/v/${token}`)}`}>Sign In</a>
              </p>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
