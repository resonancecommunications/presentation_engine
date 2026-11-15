"use client";

import { useMemo } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api";
import { EventForm, toPayload, valuesFromEvent } from "@/components/EventForm";
import { useMe } from "@/components/AppShell";
import { PageHeader } from "@/components/ui";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import type { EventRow } from "@/lib/types";

export default function NewEventPage() {
  const router = useRouter();
  const me = useMe();
  const initial = useMemo(() => ({ ...valuesFromEvent(), coordinatorId: me?.id ?? "" }), [me]);

  return (
    <div style={{ maxWidth: 760 }}>
      <div className="crumbs">
        <Link href="/events">
          <ChevronLeft /> Events
        </Link>
      </div>
      <PageHeader title="New event" subtitle="Add the basics now. You can build the program and upload files next." />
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
