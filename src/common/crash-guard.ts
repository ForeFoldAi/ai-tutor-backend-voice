/**
 * One slow voice clip or timed-out request must never take down every student's session.
 * A promise nobody caught is logged here instead of killing the process (Node's default).
 * Synchronous crashes still exit: the state could be broken, so a restart is safer.
 */
export function installCrashGuard(proc: NodeJS.Process = process): void {
  proc.on("unhandledRejection", (reason) => {
    const name = (reason as { name?: string } | null)?.name || "";
    const kind = name === "TimeoutError" || name === "AbortError" ? "timed out / cancelled" : "error";
    console.warn(`[voice] uncaught promise ${kind} (server kept running): ${String(reason)}`);
  });
}
