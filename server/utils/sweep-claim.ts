/**
 * Run a periodic job once per interval, however many server instances there
 * are.
 *
 * Every instance ticks its own timer. Without a claim, three instances
 * enqueue the phase-advance job three times a minute and send every reminder
 * three times. The claim is one statement: it moves `last_run_at` forward
 * only if the previous run is at least most of an interval old, and returns a
 * row only to the instance whose update won. The others see no row and skip.
 *
 * If the claim itself fails (database briefly unreachable), the sweep is
 * skipped for this tick rather than run unclaimed; the next tick tries again.
 */
import { platformRepo } from '../storage';

/** A tick may arrive slightly early; allow for timer drift between instances. */
const DRIFT = 0.9;

export async function claimSweep(name: string, intervalMs: number): Promise<boolean> {
  const minAgeSeconds = Math.max(1, Math.floor((intervalMs * DRIFT) / 1000));
  return platformRepo.claimSweep(name, minAgeSeconds);
}

/**
 * setInterval for a job that must run once across all instances. Returns the
 * timer so the caller can clear it.
 */
export function everyAcrossInstances(name: string, intervalMs: number, run: () => unknown): NodeJS.Timeout {
  return setInterval(() => {
    claimSweep(name, intervalMs)
      .then((mine) => { if (mine) return run(); })
      .catch((err) => console.error(`[sweep] ${name} skipped this tick:`, err?.message ?? err));
  }, intervalMs);
}
