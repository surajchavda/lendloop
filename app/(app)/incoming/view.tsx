"use client";

import { useMutation, useQuery } from "convex/react";
import { LoanCard, type LoanView } from "@/components/loan";
import { Button, EmptyState, ErrorText, Loading, PageHeader, SectionTitle } from "@/components/ui";
import { api } from "@/convex/_generated/api";
import { useAction, useNow } from "@/lib/hooks";

export default function IncomingPage() {
  const loans = useQuery(api.loans.incoming, {});
  const now = useNow();

  if (loans === undefined) {
    return (
      <>
        <Header />
        <Loading label="Loading incoming requests" />
      </>
    );
  }

  const waiting = loans.filter((l) => l.status === "pending");
  const out = loans.filter((l) => l.status === "approved");
  const history = loans.filter((l) => l.status !== "pending" && l.status !== "approved");

  return (
    <>
      <Header />
      {loans.length === 0 ? (
        <EmptyState title="No requests yet" hint="When a neighbour asks to borrow one of your tools, it shows up here." />
      ) : (
        <>
          <Section title="Needs your answer" loans={waiting} now={now} empty="Nothing is waiting for you." />
          <Section title="Approved and on loan" loans={out} now={now} empty="Nothing is out at the moment." />
          {history.length > 0 && <Section title="History" loans={history} now={now} empty="" />}
        </>
      )}
    </>
  );
}

function Header() {
  return <PageHeader title="Incoming requests" description="Requests from neighbours for your tools." />;
}

function Section({ title, loans, now, empty }: { title: string; loans: LoanView[]; now: number; empty: string }) {
  return (
    <section>
      <SectionTitle count={loans.length}>{title}</SectionTitle>
      {loans.length === 0 ? (
        <p className="text-sm text-stone-500">{empty}</p>
      ) : (
        <ul className="space-y-3">
          {loans.map((loan) => (
            <li key={loan._id}>
              <IncomingCard loan={loan} now={now} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function IncomingCard({ loan, now }: { loan: LoanView; now: number }) {
  const decide = useAction(useMutation(api.loans.decide));
  const markReturned = useAction(useMutation(api.loans.markReturned));
  const busy = decide.pending || markReturned.pending;

  return (
    <LoanCard
      loan={loan}
      now={now}
      people={`requested by ${loan.borrowerName}`}
      actions={
        loan.status === "pending" ? (
          <>
            <Button disabled={busy} onClick={() => decide.run({ loanId: loan._id, decision: "approved" })}>
              Approve
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => decide.run({ loanId: loan._id, decision: "declined" })}>
              Decline
            </Button>
          </>
        ) : loan.status === "approved" ? (
          <Button variant="secondary" disabled={busy} onClick={() => markReturned.run({ loanId: loan._id })}>
            Mark as returned
          </Button>
        ) : undefined
      }
      error={<ErrorText message={decide.error ?? markReturned.error} />}
    />
  );
}
