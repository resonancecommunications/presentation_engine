"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import type { Me } from "@/lib/types";
import { SyncBadge } from "./SyncBadge";

const ME_KEY = "resonance.me";

const MeContext = createContext<Me | null>(null);
export const useMe = () => useContext(MeContext);

/** Authenticated page frame: loads the current user (redirects to /login on 401). */
export function AppShell({ children }: { children: React.ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const pathname = usePathname();

  useEffect(() => {
    api<{ user: Me }>("/api/auth/me")
      .then((r) => {
        setMe(r.user);
        try {
          localStorage.setItem(ME_KEY, JSON.stringify(r.user));
        } catch {
          /* ignore */
        }
      })
      .catch((err) => {
        // Offline: keep working as the last signed-in user (401s still redirect to login).
        if (err instanceof ApiError && err.status === 401) return;
        try {
          const cached = localStorage.getItem(ME_KEY);
          if (cached) setMe(JSON.parse(cached) as Me);
        } catch {
          /* ignore */
        }
      });
    // Offline support: cache the app shell (production builds only; dev uses HMR).
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
  }, []);

  async function logout() {
    await api("/api/auth/logout", { method: "POST" }).catch(() => {});
    try {
      localStorage.removeItem(ME_KEY);
    } catch {
      /* ignore */
    }
    window.location.href = "/login";
  }

  if (!me) return <div className="center-screen muted">Loading…</div>;

  const link = (href: string, label: string) => (
    <Link href={href} className={pathname.startsWith(href) ? "active" : ""}>
      {label}
    </Link>
  );

  return (
    <MeContext.Provider value={me}>
      <header className="topbar">
        <Link href="/events" className="brand">
          RESONANCE
        </Link>
        <nav>
          {link("/events", "Events")}
          {me.role === "admin" && link("/admin/users", "Users")}
          {me.role === "admin" && link("/admin/devices", "Devices")}
        </nav>
        <SyncBadge />
        <Link href="/account" className="who">{me.name}</Link>
        <button className="btn-ghost btn-sm" onClick={logout}>
          Sign out
        </button>
      </header>
      <main className="container">{children}</main>
    </MeContext.Provider>
  );
}
