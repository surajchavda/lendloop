"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState, type FormEvent } from "react";
import { useMe } from "@/components/AppShell";
import { Badge, Button, Card, ConfirmButton, EmptyState, ErrorText, Field, INPUT_CLASS, Loading, PageHeader } from "@/components/ui";
import { api } from "@/convex/_generated/api";
import { CATEGORIES, CATEGORY_LABELS, CONDITION_LABELS, LIMITS, type Category } from "@/convex/lib/constants";
import { formatDay, todayUTC } from "@/lib/format";
import { useAction } from "@/lib/hooks";

type Tool = FunctionReturnType<typeof api.tools.list>[number];

export default function BoardPage() {
  const [category, setCategory] = useState<Category | null>(null);
  const tools = useQuery(api.tools.list, category ? { category } : {});

  return (
    <>
      <PageHeader title="Browse tools" description="Everything your neighbours are lending right now." />

      <div className="mb-5 flex flex-wrap gap-2" role="group" aria-label="Filter by category">
        <FilterChip active={category === null} onClick={() => setCategory(null)}>
          All
        </FilterChip>
        {CATEGORIES.map((c) => (
          <FilterChip key={c} active={category === c} onClick={() => setCategory(c)}>
            {CATEGORY_LABELS[c]}
          </FilterChip>
        ))}
      </div>

      {tools === undefined ? (
        <Loading label="Loading tools" />
      ) : tools.length === 0 ? (
        <EmptyState
          title={category ? `No ${CATEGORY_LABELS[category].toLowerCase()} listed yet` : "No tools listed yet"}
          hint="List one of yours under My listings."
        />
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2">
          {tools.map((tool) => (
            <li key={tool._id}>
              <ToolCard tool={tool} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`min-h-9 rounded-full border px-3.5 text-sm font-medium transition-colors ${
        active
          ? "border-brand bg-brand text-white"
          : "border-stone-300 bg-white text-stone-700 hover:bg-stone-50"
      }`}
    >
      {children}
    </button>
  );
}

function AvailabilityBadge({ availability }: { availability: Tool["availability"] }) {
  switch (availability.state) {
    case "available":
      return <Badge tone="green">Available</Badge>;
    case "on_loan":
      return <Badge tone="amber">On loan until {formatDay(availability.until)}</Badge>;
    case "overdue":
      return <Badge tone="red">Out, overdue</Badge>;
  }
}

function ToolCard({ tool }: { tool: Tool }) {
  const me = useMe();
  const [requesting, setRequesting] = useState(false);
  const removeTool = useAction(useMutation(api.tools.remove));

  return (
    <Card className="flex h-full flex-col">
      <div className="flex items-start justify-between gap-3">
        <h3 className="min-w-0 font-medium">{tool.name}</h3>
        <AvailabilityBadge availability={tool.availability} />
      </div>
      <p className="mt-1 text-sm text-stone-500">
        {CATEGORY_LABELS[tool.category]} · {CONDITION_LABELS[tool.condition]}
      </p>
      {tool.description && <p className="mt-2 text-sm text-stone-700">{tool.description}</p>}
      <p className="mt-3 flex flex-wrap items-center gap-2 text-sm text-stone-600">
        {tool.isMine ? "Your listing" : `Lent by ${tool.ownerName}`}
        {tool.ownerTrusted && <Badge tone="green">Trusted Lender</Badge>}
      </p>

      <div className="mt-auto pt-4">
        {requesting ? (
          <RequestForm tool={tool} onClose={() => setRequesting(false)} />
        ) : (
          <div className="flex flex-wrap gap-2">
            {!tool.isMine &&
              (tool.requestedByMe ? (
                <Badge tone="amber">You asked to borrow this</Badge>
              ) : tool.availability.state === "overdue" ? (
                // The server refuses bookings on an overdue tool, so do not offer one.
                <span className="text-sm text-stone-500">Can be requested once it is returned.</span>
              ) : (
                <Button onClick={() => setRequesting(true)}>
                  {tool.availability.state === "available" ? "Request to borrow" : "Request for later dates"}
                </Button>
              ))}
            {me.role === "admin" && !tool.isMine && (
              <ConfirmButton
                label="Remove listing"
                confirmLabel="Confirm removal"
                disabled={removeTool.pending}
                onConfirm={() => removeTool.run({ toolId: tool._id })}
              />
            )}
          </div>
        )}
        <ErrorText message={removeTool.error} />
      </div>
    </Card>
  );
}

function RequestForm({ tool, onClose }: { tool: Tool; onClose: () => void }) {
  const [today] = useState(todayUTC);
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const request = useAction(useMutation(api.loans.request));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (await request.run({ toolId: tool._id, startDate, endDate })) onClose();
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg bg-stone-50 p-3">
      <div className="grid grid-cols-2 gap-3">
        <Field label="From">
          <input
            type="date"
            required
            min={today}
            value={startDate}
            onChange={(e) => {
              setStartDate(e.target.value);
              if (e.target.value > endDate) setEndDate(e.target.value);
            }}
            className={INPUT_CLASS}
          />
        </Field>
        <Field label="Until">
          <input
            type="date"
            required
            min={startDate}
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            className={INPUT_CLASS}
          />
        </Field>
      </div>
      <p className="text-xs text-stone-500">Up to {LIMITS.maxLoanDays} days. {tool.ownerName} will approve or decline.</p>
      <ErrorText message={request.error} />
      <div className="flex gap-2">
        <Button type="submit" disabled={request.pending}>
          {request.pending ? "Sending…" : "Send request"}
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
