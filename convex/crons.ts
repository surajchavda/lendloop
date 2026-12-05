import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.daily(
  "purge expired nonces",
  { hourUTC: 3, minuteUTC: 0 },
  internal.automation.purgeExpiredNonces,
);

crons.interval(
  "requeue stuck webhook deliveries",
  { minutes: 5 },
  internal.notifications.requeueStuck,
);

export default crons;
