/**
 * Start-up and shutdown state for one server process.
 *
 * Before this, SIGTERM killed the process where it stood: requests in flight
 * were cut, a job half-way through was abandoned, and the database saw its
 * connections vanish. Now a signal starts an orderly stop, and anything that
 * needs stopping registers itself with `onShutdown`.
 */
import type { Server } from 'node:http';
import { logger } from './logger';

/** How long requests in flight get before the process stops anyway. */
const GRACE_MS = Number(process.env.SHUTDOWN_GRACE_MS) > 0 ? Number(process.env.SHUTDOWN_GRACE_MS) : 15_000;

type Stop = () => unknown;

class Lifecycle {
  private stops: Array<{ name: string; stop: Stop }> = [];
  private stopping = false;

  /** True from the moment a stop was requested. */
  get shuttingDown(): boolean {
    return this.stopping;
  }

  /** Register something to stop. Runs in reverse order of registration. */
  onShutdown(name: string, stop: Stop): void {
    this.stops.push({ name, stop });
  }

  /** Stop everything registered. Safe to call twice. */
  async shutdown(server?: Server, reason = 'requested'): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    logger.info(`Shutting down (${reason})`);
    if (server) {
      await new Promise<void>((resolve) => {
        // Long-lived streams (live notifications) never finish by themselves.
        const force = setTimeout(() => { server.closeAllConnections?.(); }, Math.max(1000, GRACE_MS - 3000));
        force.unref();
        server.close(() => { clearTimeout(force); resolve(); });
        server.closeIdleConnections?.();
      });
    }
    for (const { name, stop } of [...this.stops].reverse()) {
      try {
        await stop();
      } catch (err: any) {
        logger.error(`Shutdown step "${name}" failed: ${err?.message ?? err}`);
      }
    }
  }

  /** Stop on SIGTERM and SIGINT, and give up waiting after the grace period. */
  install(server: Server): void {
    const handle = (signal: string) => {
      const hard = setTimeout(() => {
        logger.error(`Shutdown did not finish in ${GRACE_MS}ms; exiting`);
        process.exit(1);
      }, GRACE_MS);
      hard.unref();
      this.shutdown(server, signal).then(() => process.exit(0));
    };
    process.once('SIGTERM', () => handle('SIGTERM'));
    process.once('SIGINT', () => handle('SIGINT'));
  }
}

export const lifecycle = new Lifecycle();
