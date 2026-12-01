"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { CalendarDays, ListChecks, LogOut, Menu as MenuIcon, MonitorSmartphone, Users } from "lucide-react";
import { USER_ROLE_LABELS } from "@resonance/shared";
import { api, ApiError } from "@/lib/api";
import type { Me } from "@/lib/types";
import { SyncBadge } from "./SyncBadge";
import { Avatar, confirmDialog, DialogHost, Wordmark } from "./ui";

const ME_KEY = "resonance.me";

const MeContext = createContext<Me | null>(null);
export const useMe = () => useContext(MeContext);

/**
 * A page can show a second side nav next to the main one (the event page
 * lists its Presentation, Devices, People and Updates there).
 */
const SubnavContext = createContext<(node: React.ReactNode) => void>(() => {});
export const useSetSubnav = () => useContext(SubnavContext);

/** A page can show a title bar across the top of the content, sticking while it scrolls. */
const TopbarContext = createContext<(node: React.ReactNode) => void>(() => {});
export const useSetTopbar = () => useContext(TopbarContext);

/** Where a page's main actions go, on the right of its title bar. */
const TopbarActionsContext = createContext<HTMLElement | null>(null);

/** Renders a page's main actions (e.g. Upload files) in the title bar, when the page has one. */
export function TopbarActions({ children }: { children: React.ReactNode }) {
  const el = useContext(TopbarActionsContext);
  return el ? createPortal(children, el) : null;
}

/**
 * A page's title, in the title bar across the top (sticky), with its main
 * actions on the right. Pages in the main nav use it so they all look the same.
 */
export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: React.ReactNode }) {
  const setTopbar = useSetTopbar();
  useEffect(() => {
    setTopbar(
      <div className="view-head" data-testid="view-title">
        <h1>{title}</h1>
        {subtitle && <span className="view-sub">{subtitle}</span>}
      </div>,
    );
  }, [setTopbar, title, subtitle]);
  useEffect(() => () => setTopbar(null), [setTopbar]);
  return actions ? <TopbarActions>{actions}</TopbarActions> : null;
}

/** Authenticated page frame: loads the current user (redirects to /login on 401). */
export function AppShell({ children }: { children: React.ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [navOpen, setNavOpen] = useState(false);
  const [subnav, setSubnav] = useState<React.ReactNode>(null);
  const [topbar, setTopbar] = useState<React.ReactNode>(null);
  const [actionsEl, setActionsEl] = useState<HTMLElement | null>(null);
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

  useEffect(() => setNavOpen(false), [pathname]);

  async function confirmLogout() {
    if (!(await confirmDialog({ title: "Sign out?", message: "You'll need your email and password to sign in again.", confirmLabel: "Sign Out" }))) return;
    await logout();
  }

  async function logout() {
    await api("/api/auth/logout", { method: "POST" }).catch(() => {});
    try {
      localStorage.removeItem(ME_KEY);
    } catch {
      /* ignore */
    }
    window.location.href = "/login";
  }

  if (!me) {
    return (
      <div className="center-screen">
        <div className="spinner" aria-label="Loading" />
      </div>
    );
  }

  const link = (href: string, label: string, icon: React.ReactNode) => (
    <Link href={href} className={pathname.startsWith(href) ? "active" : ""} title={label}>
      {icon}
      <span className="label">{label}</span>
    </Link>
  );

  return (
    <MeContext.Provider value={me}>
      <SubnavContext.Provider value={setSubnav}>
      <TopbarContext.Provider value={setTopbar}>
      <TopbarActionsContext.Provider value={actionsEl}>
      <div className={`app ${navOpen ? "nav-open" : ""} ${subnav ? "with-subnav" : ""}`}>
        <header className="mobile-bar">
          <button className="btn-ghost btn-icon" aria-label="Open navigation" onClick={() => setNavOpen(true)}>
            <MenuIcon />
          </button>
          <Wordmark href="/events" />
          <div className="grow">
            <SyncBadge testId="sync-badge-mobile" />
          </div>
        </header>
        <div className="scrim" onClick={() => setNavOpen(false)} />

        <aside className="sidebar" aria-label="Main navigation">
          <Wordmark href="/events" />
          <nav className="nav">
            <div className="nav-label eyebrow">Operations</div>
            {link("/events", "Events", <CalendarDays />)}
            {me.role !== "viewer" && link("/checklists", "Checklists", <ListChecks />)}
            {me.role === "admin" && (
              <>
                <div className="nav-label eyebrow">Administration</div>
                {link("/admin/users", "Users", <Users />)}
                {link("/admin/devices", "Devices", <MonitorSmartphone />)}
              </>
            )}
          </nav>
          <div className="sidebar-foot">
            {/* The signed-in user and the sign-out icon in one box; hovered (or focused) it becomes the Sign Out button. */}
            <button type="button" className="user-chip account-chip" onClick={() => void confirmLogout()} aria-label={`Sign out (${me.name}, ${USER_ROLE_LABELS[me.role]})`} data-testid="account-chip">
              <Avatar name={me.name} photoUrl={me.photoUrl} />
              <span className="who">
                <strong className="truncate">{me.name}</strong>
                <span>{USER_ROLE_LABELS[me.role]}</span>
              </span>
              <span className="signout-text" aria-hidden="true">
                Sign Out
              </span>
              <LogOut className="signout-icon" aria-hidden="true" />
            </button>
          </div>
        </aside>

        {subnav && <aside className="subnav">{subnav}</aside>}
        <main className="main">
          {topbar && (
            <header className="topbar">
              <div className="topbar-inner">
                <div className="topbar-title">{topbar}</div>
                <div className="topbar-actions" ref={setActionsEl} />
              </div>
            </header>
          )}
          <div className="container">{children}</div>
        </main>
      </div>
      <DialogHost />
      </TopbarActionsContext.Provider>
      </TopbarContext.Provider>
      </SubnavContext.Provider>
    </MeContext.Provider>
  );
}
