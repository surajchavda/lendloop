import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";

// Only the landing page is public. Everything else requires a Clerk session.
// This is a convenience for navigation, not the security boundary: every
// Convex function checks identity and ownership again on the server.
const isPublicRoute = createRouteMatcher(["/"]);

export default clerkMiddleware(async (auth, request) => {
  if (!isPublicRoute(request)) await auth.protect();
});

export const config = {
  matcher: [
    // Skip Next.js internals and static files.
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
