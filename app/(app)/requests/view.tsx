"use client";

import { useMutation, useQuery } from "convex/react";
import { LoanCard, type LoanView } from "@/components/loan";
import { Badge, ConfirmButton, EmptyState, ErrorText, Loading, PageHeader } from "@/components/ui";
import { api } from "@/convex/_generated/api";
import { useAction, useNow } from "@/lib/hooks";

export default function RequestsPage() {
  const loans = useQuery(api.loans.mine, {});
  const now = useNow();

  return (
    <>
      <PageHeader title="My requests" description="Tools you have asked to borrow, newest first." />
      {loans === undefined ? (
        <Loading label="Loading your requests" />
      ) : loans.length === 0 ? (
        <EmptyState title="You have not requested anything yet" hint="Find a tool under Browse and ask to borrow it." />
      ) : (
        <ul className="space-y-3">
          {loans.map((loan) => (
            <li key={loan._id}>
              <RequestCard loan={loan} now={now} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function RequestCard({ loan, now }: { loan: LoanView; now: number }) {
  const cancel = useAction(useMutation(api.loans.cancel));
  return (
    <LoanCard
      loan={loan}
      now={now}
      people={`from ${loan.ownerName}`}
      actions={
        <>
          {loan.ownerTrusted && <Badge tone="green">Trusted Lender</Badge>}
          {loan.status === "pending" && (
            <ConfirmButton
              label="Cancel request"
              confirmLabel="Confirm cancel"
              disabled={cancel.pending}
              onConfirm={() => cancel.run({ loanId: loan._id })}
            />
          )}
        </>
      }
      error={<ErrorText message={cancel.error} />}
    />
  );
}
