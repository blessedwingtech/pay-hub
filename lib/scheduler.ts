import { runRenewalsAndRemindersCheck } from "./recurring";
import { ensureWebhookRetrySweeper, processPendingWebhookRetries } from "./webhook-dispatcher";

const CHECK_INTERVAL_MS = 30 * 60 * 1000; // Every 30 minutes
const INITIAL_BOOT_DELAY_MS = 25 * 1000;  // 25 seconds after server boot

declare global {
  // eslint-disable-next-line no-var
  var __payhubSchedulerStarted: boolean | undefined;
}

/**
 * Starts the built-in 24/7 Pay-Hub background scheduler inside the Node.js runtime.
 * Automatically checks upcoming contract due dates (J-X advance reminders),
 * grace periods, suspensions, and pending outbound webhook retries.
 */
export function startPayHubBackgroundScheduler() {
  if (global.__payhubSchedulerStarted) return;
  global.__payhubSchedulerStarted = true;

  console.log(
    "[Pay-Hub Scheduler] Automatic renewals & email reminder daemon initialized (interval: 30m)."
  );

  ensureWebhookRetrySweeper();

  const initialTimer = setTimeout(() => {
    runRenewalsAndRemindersCheck()
      .then((res) =>
        console.log("[Pay-Hub Scheduler] Initial boot check completed:", JSON.stringify(res))
      )
      .catch((err) =>
        console.warn("[Pay-Hub Scheduler] Initial boot check warning:", err?.message || err)
      );

    processPendingWebhookRetries().catch(() => {});
  }, INITIAL_BOOT_DELAY_MS);

  if (typeof (initialTimer as any)?.unref === "function") {
    (initialTimer as any).unref();
  }

  const periodicTimer = setInterval(() => {
    runRenewalsAndRemindersCheck()
      .then((res) => {
        const s = res as any;
        if (
          s?.renewalEmailsSent ||
          s?.graceEmailsSent ||
          s?.suspensionEmailsSent ||
          s?.invoicesGenerated
        ) {
          console.log("[Pay-Hub Scheduler] Periodic check actions:", JSON.stringify(res));
        }
      })
      .catch((err) =>
        console.warn("[Pay-Hub Scheduler] Periodic check warning:", err?.message || err)
      );
  }, CHECK_INTERVAL_MS);

  if (typeof (periodicTimer as any)?.unref === "function") {
    (periodicTimer as any).unref();
  }
}
