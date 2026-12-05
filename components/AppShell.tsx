"use client";

import { UserButton, useUser } from "@clerk/nextjs";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { api } from "@/convex/_generated/api";
import { errorMessage } from "@/lib/format";
import { Badge, Loading, Logo } from "./ui";

type Me = NonNullable<ReturnType<typeof useQuery<typeof api.users.me>>>;

const MeContext = createContext<Me | null>(null);

/** The signed-in member. Only usable inside the authenticated shell. */
export function useMe(): Me {
  const me = useContext(MeContext);
  if (!me) throw new Error("useMe must be used inside AppShell");
  return me;
}

const NAV = [
  { href: "/board", label: "Browse" },
  { href: "/listings", label: "My listings" },
  { href: "/requests", label: "My requests" },
  { href: "/incoming", label: "Incoming" },
];

export function AppShell({ children }: { children: ReactNode }) {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const { user, isLoaded: userLoaded } = useUser();
  const ensureUser = useMutation(api.users.ensure);
  const me = useQuery(api.users.me, isAuthenticated ? {} : "skip");
  const [setupError, setSetupError] = useState<string | null>(null);

  // First visit after sign-in: create (or refresh) the member's row in Convex.
  useEffect(() => {
    if (!isAuthenticated || !userLoaded) return;
    ensureUser({ firstName: user?.firstName ?? undefined }).catch((e) => setSetupError(errorMessage(e)));
  }, [isAuthenticated, userLoaded, user?.firstName, ensureUser]);

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 border-b border-stone-200 bg-white/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between gap-4 px-4">
          <Link href="/board" aria-label="LendLoop home">
            <Logo />
          </Link>
          <div className="flex items-center gap-3">
            {me?.trustedLender && <Badge tone="green">Trusted Lender</Badge>}
            {me?.role === "admin" && <Badge tone="blue">Admin</Badge>}
            <UserButton />
          </div>
        </div>
        {me && <Nav isAdmin={me.role === "admin"} />}
      </header>

      <main className="mx-auto max-w-5xl px-4 py-6 sm:py-8">
        {me ? (
          <MeContext.Provider value={me}>{children}</MeContext.Provider>
        ) : setupError || (!isLoading && !isAuthenticated) ? (
          <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            <p className="font-medium">We could not load your account.</p>
            <p className="mt-1">
              {setupError ??
                "You are signed in, but the data service could not verify your session. Please reload the page."}
            </p>
          </div>
        ) : (
          <Loading label="Loading your account" />
        )}
      </main>
    </div>
  );
}

function Nav({ isAdmin }: { isAdmin: boolean }) {
  const pathname = usePathname();
  const incoming = useQuery(api.loans.incoming, {});
  const waiting = incoming?.filter((loan) => loan.status === "pending").length ?? 0;
  const links = isAdmin ? [...NAV, { href: "/admin", label: "Admin" }] : NAV;

  return (
    <nav aria-label="Main" className="mx-auto max-w-5xl overflow-x-auto px-1 sm:px-2">
      <ul className="flex min-w-max gap-0 sm:gap-1">
        {links.map((link) => {
          const active = pathname === link.href;
          return (
            <li key={link.href}>
              <Link
                href={link.href}
                aria-current={active ? "page" : undefined}
                className={`flex h-11 items-center gap-1.5 border-b-2 px-2 text-sm sm:px-3 font-medium ${
                  active
                    ? "border-brand text-brand"
                    : "border-transparent text-stone-600 hover:text-stone-900"
                }`}
              >
                {link.label}
                {link.href === "/incoming" && waiting > 0 && (
                  <span className="rounded-full bg-amber-500 px-1.5 text-xs font-semibold text-white" aria-label={`${waiting} waiting`}>
                    {waiting}
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
