"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { Me } from "@/lib/types";

const MeContext = createContext<Me | null>(null);
export const useMe = () => useContext(MeContext);

/** Authenticated page frame: loads the current user (redirects to /login on 401). */
export function AppShell({ children }: { children: React.ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const pathname = usePathname();

  useEffect(() => {
    api<{ user: Me }>("/api/auth/me").then((r) => setMe(r.user)).catch(() => {});
  }, []);

  async function logout() {
    await api("/api/auth/logout", { method: "POST" }).catch(() => {});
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
        <Link href="/account" className="who">{me.name}</Link>
        <button className="btn-ghost btn-sm" onClick={logout}>
          Sign out
        </button>
      </header>
      <main className="container">{children}</main>
    </MeContext.Provider>
  );
}
