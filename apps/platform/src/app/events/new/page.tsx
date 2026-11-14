"use client";

import { useMemo } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api";
import { EventForm, toPayload, valuesFromEvent } from "@/components/EventForm";
import { useMe } from "@/components/AppShell";
import type { EventRow } from "@/lib/types";

export default function NewEventPage() {
  const router = useRouter();
  const me = useMe();
  const initial = useMemo(() => ({ ...valuesFromEvent(), coordinatorId: me?.id ?? "" }), [me]);

  return (
    <div className="stack" style={{ maxWidth: 760 }}>
      <h1>New event</h1>
      <div className="card">
        <EventForm
          initial={initial}
          submitLabel="Create event"
          onSubmit={async (v) => {
            const { event } = await api<{ event: EventRow }>("/api/events", { body: toPayload(v) });
            router.push(`/events/${event.id}`);
          }}
        />
      </div>
    </div>
  );
}
