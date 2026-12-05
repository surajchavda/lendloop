"use client";

import { SignInButton } from "@clerk/nextjs";
import { useConvexAuth, useQuery } from "convex/react";
import Link from "next/link";
import { api } from "@/convex/_generated/api";
import { CATEGORY_LABELS } from "@/convex/lib/constants";
import { Badge, EmptyState, Loading, Logo } from "@/components/ui";

const CTA_CLASS =
  "inline-flex min-h-11 items-center justify-center rounded-lg bg-brand px-5 text-sm font-medium text-white transition-colors hover:bg-brand-dark";

export default function LandingPage() {
  const { isAuthenticated } = useConvexAuth();
  // Public query: returns the name and category of available tools, nothing else.
  const tools = useQuery(api.tools.listPublic, {});

  return (
    <div className="min-h-screen">
      <header className="mx-auto flex h-14 max-w-3xl items-center px-4">
        <Logo />
      </header>

      <main className="mx-auto max-w-3xl px-4 pb-16">
        <section className="py-10 sm:py-16">
          <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">
            Borrow what you need.
            <br />
            <span className="text-brand">Lend what you don&apos;t.</span>
          </h1>
          <p className="mt-4 max-w-xl text-lg text-stone-600">
            LendLoop is your neighbourhood&apos;s shared tool shed. List the drill that sits in
            your cupboard, borrow the ladder you need for one afternoon.
          </p>
          <div className="mt-8">
            {isAuthenticated ? (
              <Link href="/board" className={CTA_CLASS}>
                Go to the board
              </Link>
            ) : (
              <SignInButton mode="modal" forceRedirectUrl="/board">
                <button type="button" className={CTA_CLASS}>
                  Sign in to lend or borrow
                </button>
              </SignInButton>
            )}
          </div>
        </section>

        <section aria-labelledby="available-heading">
          <h2 id="available-heading" className="mb-3 text-sm font-semibold uppercase tracking-wide text-stone-500">
            Available now
          </h2>
          {tools === undefined ? (
            <Loading label="Loading available tools" />
          ) : tools.length === 0 ? (
            <EmptyState title="No tools are listed yet" hint="Sign in and be the first to lend one." />
          ) : (
            <ul className="divide-y divide-stone-200 rounded-xl border border-stone-200 bg-white">
              {tools.map((tool) => (
                <li key={tool._id} className="flex items-center justify-between gap-3 px-4 py-3">
                  <span className="min-w-0 truncate font-medium">{tool.name}</span>
                  <Badge>{CATEGORY_LABELS[tool.category]}</Badge>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
