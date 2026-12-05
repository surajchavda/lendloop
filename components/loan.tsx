"use client";

import type { FunctionReturnType } from "convex/server";
import type { ReactNode } from "react";
import type { api } from "@/convex/_generated/api";
import { formatDay, formatRange, timeAgo } from "@/lib/format";
import { Badge, Card } from "./ui";

export type LoanView = FunctionReturnType<typeof api.loans.mine>[number];

const NOTIFICATION_LABELS: Record<string, string> = {
  "request.created": "Lender notified of the request",
  "request.approved": "Borrower notified of the approval",
  "request.declined": "Borrower notified of the decline",
  "request.cancelled": "Lender notified of the cancellation",
  "loan.returned": "Borrower notified of the return",
  "listing.removed": "Borrower notified that the listing was removed",
};

function activityLabel(entry: LoanView["activity"][number]): string {
  if (entry.kind === "reminder") {
    return entry.status === "sent" ? "Overdue reminder sent" : "Overdue reminder failed";
  }
  return entry.status === "sent"
    ? (NOTIFICATION_LABELS[entry.event] ?? "Notification sent")
    : "Notification could not be delivered";
}

export function StatusBadge({ loan }: { loan: LoanView }) {
  if (loan.isOverdue) return <Badge tone="red">Overdue since {formatDay(loan.endDate)}</Badge>;
  switch (loan.status) {
    case "pending":
      return <Badge tone="amber">Waiting for answer</Badge>;
    case "approved":
      return <Badge tone="green">Approved</Badge>;
    case "declined":
      return <Badge tone="neutral">Declined</Badge>;
    case "cancelled":
      return <Badge tone="neutral">Cancelled</Badge>;
    case "returned":
      return <Badge tone="blue">Returned</Badge>;
  }
}

/** What automation did for this loan, e.g. "Overdue reminder sent · 2 days ago". */
export function ActivityList({ loan, now }: { loan: LoanView; now: number }) {
  if (loan.activity.length === 0) return null;
  return (
    <ul className="mt-3 space-y-1 border-t border-stone-100 pt-3 text-xs text-stone-500" aria-label="Automation activity">
      {loan.activity.map((entry) => (
        <li key={`${entry.kind}-${entry.event}-${entry.occurredAt}`} className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className={`size-1.5 shrink-0 rounded-full ${entry.status === "sent" ? "bg-emerald-500" : "bg-red-500"}`}
          />
          <span>
            {activityLabel(entry)} · {timeAgo(entry.occurredAt, now)}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function LoanCard({
  loan,
  now,
  people,
  actions,
  error,
}: {
  loan: LoanView;
  now: number;
  people: string;
  actions?: ReactNode;
  error?: ReactNode;
}) {
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h3 className="font-medium">{loan.toolName}</h3>
          <p className="mt-0.5 text-sm text-stone-600">
            {formatRange(loan.startDate, loan.endDate)} · {people}
          </p>
        </div>
        <StatusBadge loan={loan} />
      </div>
      {actions && <div className="mt-3 flex flex-wrap gap-2">{actions}</div>}
      {error}
      <ActivityList loan={loan} now={now} />
    </Card>
  );
}
