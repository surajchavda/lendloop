"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useMe } from "@/components/AppShell";
import { LoanCard, type LoanView } from "@/components/loan";
import { Badge, Button, Card, EmptyState, ErrorText, Loading, PageHeader, SectionTitle } from "@/components/ui";
import { api } from "@/convex/_generated/api";
import { allDelivered } from "@/lib/automation-health";
import { formatTime, timeAgo } from "@/lib/format";
import { useAction, useNow } from "@/lib/hooks";

type Lender = FunctionReturnType<typeof api.admin.listLenders>[number];
type Health = FunctionReturnType<typeof api.admin.automationHealth>;

export default function AdminPage() {
  const me = useMe();
  // The queries below also reject non-admins on the server; this only avoids
  // firing requests that are certain to fail.
  if (me.role !== "admin") {
    return <EmptyState title="Admins only" hint="You do not have access to this page." />;
  }
  return <AdminDashboard />;
}

function AdminDashboard() {
  const loans = useQuery(api.admin.listLoans, {});
  const lenders = useQuery(api.admin.listLenders, {});
  const health = useQuery(api.admin.automationHealth, {});
  const now = useNow();

  return (
    <>
      <PageHeader
        title="Admin"
        description="All loans, lender trust and automation health. To remove a listing, use Remove listing on the Browse page."
      />

      <SectionTitle>Automation</SectionTitle>
      {health === undefined ? <Loading label="Loading automation health" /> : <HealthPanel health={health} now={now} />}

      <SectionTitle count={lenders?.length}>Lenders</SectionTitle>
      {lenders === undefined ? (
        <Loading label="Loading lenders" />
      ) : lenders.length === 0 ? (
        <EmptyState title="Nobody has listed a tool yet" />
      ) : (
        <ul className="space-y-2">
          {lenders.map((lender) => (
            <li key={lender._id}>
              <LenderRow lender={lender} />
            </li>
          ))}
        </ul>
      )}

      <SectionTitle count={loans?.length}>All loans</SectionTitle>
      {loans === undefined ? (
        <Loading label="Loading loans" />
      ) : loans.length === 0 ? (
        <EmptyState title="No loans yet" />
      ) : (
        <ul className="space-y-3">
          {loans.map((loan) => (
            <li key={loan._id}>
              <AdminLoanCard loan={loan} now={now} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Read-only: admins view every loan, but only the lender acts on it. */
function AdminLoanCard({ loan, now }: { loan: LoanView; now: number }) {
  return <LoanCard loan={loan} now={now} people={`${loan.ownerName} lends to ${loan.borrowerName}`} />;
}

function LenderRow({ lender }: { lender: Lender }) {
  const setTrusted = useAction(useMutation(api.admin.setTrustedLender));
  return (
    <Card className="flex flex-wrap items-center justify-between gap-3 !py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{lender.displayName}</span>
        <span className="text-sm text-stone-500">
          {lender.listings} {lender.listings === 1 ? "listing" : "listings"}
        </span>
        {lender.trustedLender && <Badge tone="green">Trusted Lender</Badge>}
      </div>
      <div className="flex items-center gap-3">
        <ErrorText message={setTrusted.error} />
        <Button
          variant="secondary"
          disabled={setTrusted.pending}
          onClick={() => setTrusted.run({ userId: lender._id, trusted: !lender.trustedLender })}
        >
          {lender.trustedLender ? "Remove Trusted Lender" : "Mark as Trusted Lender"}
        </Button>
      </div>
    </Card>
  );
}

function HealthPanel({ health, now }: { health: Health; now: number }) {
  const retry = useAction(useMutation(api.admin.retryDelivery));
  const needsAttention =
    health.failedDeliveries.length > 0 || health.workflowErrors.length > 0 || health.stuckDeliveries > 0;

  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2">
        {needsAttention && <Badge tone="red">Needs attention</Badge>}
        {allDelivered(health) && <Badge tone="green">All notifications delivered</Badge>}
        {health.pendingDeliveries > 0 && <Badge tone="amber">{health.pendingDeliveries} in progress</Badge>}
        {health.stuckDeliveries > 0 && (
          <Badge tone="red">{health.stuckDeliveries} stuck, retrying within 5 minutes</Badge>
        )}
      </div>

      {health.retryingDeliveries.length > 0 && (
        <div className="mt-4">
          <h3 className="text-sm font-medium">Notifications being retried</h3>
          <ul className="mt-2 divide-y divide-stone-100 text-sm">
            {health.retryingDeliveries.map((delivery) => (
              <li key={delivery._id} className="py-2">
                <p className="font-mono text-xs text-stone-500">{delivery.event}</p>
                <p className="break-words text-stone-700">{delivery.lastError}</p>
                <p className="text-xs text-stone-500">
                  {delivery.attempts} of {delivery.maxAttempts} attempts failed
                  {delivery.nextAttemptAt && ` · next try at ${formatTime(delivery.nextAttemptAt)}`}
                </p>
              </li>
            ))}
          </ul>
        </div>
      )}

      {health.failedDeliveries.length > 0 && (
        <div className="mt-4">
          <h3 className="text-sm font-medium">Notifications that could not be delivered</h3>
          <ul className="mt-2 divide-y divide-stone-100 text-sm">
            {health.failedDeliveries.map((delivery) => (
              <li key={delivery._id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="font-mono text-xs text-stone-500">{delivery.event}</p>
                  <p className="break-words text-stone-700">
                    {delivery.lastError} · {delivery.attempts} {delivery.attempts === 1 ? "attempt" : "attempts"} ·{" "}
                    {timeAgo(delivery.createdAt, now)}
                  </p>
                </div>
                <Button variant="secondary" disabled={retry.pending} onClick={() => retry.run({ outboxId: delivery._id })}>
                  Retry
                </Button>
              </li>
            ))}
          </ul>
          <ErrorText message={retry.error} />
        </div>
      )}

      {health.workflowErrors.length > 0 && (
        <div className="mt-4">
          <h3 className="text-sm font-medium">Failed n8n runs</h3>
          <ul className="mt-2 divide-y divide-stone-100 text-sm">
            {health.workflowErrors.map((error) => (
              <li key={error._id} className="py-2">
                <p className="font-medium text-stone-800">
                  {error.workflowName}
                  {error.nodeName && <span className="font-normal text-stone-500"> · {error.nodeName}</span>}
                </p>
                <p className="break-words text-stone-700">{error.message}</p>
                <p className="text-xs text-stone-500">{timeAgo(error.reportedAt, now)}</p>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
