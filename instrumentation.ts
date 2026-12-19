export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startPayHubBackgroundScheduler } = await import("./lib/scheduler");
    startPayHubBackgroundScheduler();
  }
}
