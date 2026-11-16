"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Clapperboard } from "lucide-react";
import { useMe } from "@/components/AppShell";
import { PageHeader } from "@/components/ui";
import { TransitionVideo } from "@/components/TransitionVideo";
import { api, errorMessage } from "@/lib/api";
import type { TransitionVideoInfo } from "@/lib/types";

/** Administrators: the default transition video played on screen between program items. */
export default function BrandingPage() {
  const me = useMe();
  const [video, setVideo] = useState<TransitionVideoInfo | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setVideo((await api<{ transition: TransitionVideoInfo | null }>("/api/transitions/default")).transition);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (me?.role !== "admin") return <div className="error">Administrator access required.</div>;
  return (
    <div className="stack-lg">
      <PageHeader title="Branding" subtitle="What every event looks like on screen." />
      {error && (
        <div className="error" role="alert">
          <AlertCircle />
          <span>{error}</span>
        </div>
      )}
      <section className="card stack" style={{ maxWidth: 760 }}>
        <div className="card-head">
          <h3>
            <Clapperboard className="card-title-icon" /> Transition between items
          </h3>
        </div>
        <p className="text-2 small">
          Plays full screen on the presentation computer when the program moves to another item, while the next file opens underneath. Keep it short (2–5 seconds). Each event uses this
          default unless it has its own video or turns transitions off (event → Presentation tab). MP4, MOV or WebM, up to 200 MB.
        </p>
        {video !== undefined && (
          <TransitionVideo
            video={video}
            previewUrl={video ? `/api/transitions/${video.id}/content` : null}
            uploadUrl="/api/transitions/default"
            canEdit
            onUploaded={load}
            onRemove={async () => {
              await api("/api/transitions/default", { method: "DELETE" });
              await load();
            }}
            onError={setError}
          />
        )}
      </section>
    </div>
  );
}
