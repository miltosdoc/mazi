/**
 * Notification bus.
 *
 * `createNotification` (notifications.ts) publishes a one-line event here
 * after persisting; the SSE endpoint (routers/notifications.ts) subscribes
 * per logged-in user and pipes events to that client.
 *
 * With one server instance an in-process emitter is enough. With several, a
 * member's browser holds its stream open on one instance while the action
 * that notifies them may be handled by another. So every event is also sent
 * through PostgreSQL NOTIFY, and each instance LISTENs and re-emits what the
 * others published. No extra service: the database is already shared.
 *
 * The bridge is best-effort by design. Local delivery never waits for it, a
 * failed NOTIFY is logged and dropped, and the listener reconnects by itself.
 * A missed live event costs nothing durable: the notification is already in
 * the database and appears on the next load.
 */

import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';

export interface NotificationEvent {
  userId: number;
  type: string;
  title: string;
  message: string | null;
  proposalId: number | null;
  sortitionBodyId: number | null;
  communityId: number | null;
  actionUrl: string | null;
  createdAt: string;
}

export const NOTIFY_CHANNEL = 'mazi_notifications';
/** NOTIFY payloads are capped at 8000 bytes; stay well under it. */
const MAX_PAYLOAD_BYTES = 7000;

/** What a listener needs from a database client; node-postgres' Client fits. */
export interface ListenClient {
  connect(): Promise<unknown>;
  query(text: string): Promise<unknown>;
  on(event: 'notification', handler: (msg: { channel: string; payload?: string }) => void): unknown;
  on(event: 'error' | 'end', handler: (err?: Error) => void): unknown;
  end(): Promise<unknown>;
}

/** The wire form: the event plus which instance sent it. */
export function encodeForNotify(origin: string, event: NotificationEvent): string {
  let wire = JSON.stringify({ origin, event });
  if (Buffer.byteLength(wire) > MAX_PAYLOAD_BYTES) {
    // The message is the only unbounded field. The full text is in the
    // database; the live event only has to announce it.
    wire = JSON.stringify({ origin, event: { ...event, message: null } });
  }
  return wire;
}

export function decodeFromNotify(payload: string | undefined): { origin: string; event: NotificationEvent } | null {
  if (!payload) return null;
  try {
    const parsed = JSON.parse(payload);
    if (typeof parsed?.origin !== 'string' || typeof parsed?.event?.userId !== 'number') return null;
    return parsed;
  } catch {
    return null;
  }
}

class NotificationBus extends EventEmitter {
  /** Identifies this process, so it can ignore its own NOTIFYs. */
  readonly instanceId = randomUUID();
  private send: ((payload: string) => Promise<unknown>) | null = null;

  constructor() {
    super();
    this.setMaxListeners(0);
  }

  publish(event: NotificationEvent): void {
    this.emit(`user:${event.userId}`, event);
    if (this.send) {
      this.send(encodeForNotify(this.instanceId, event))
        .catch((err) => console.error('[notification-bus] NOTIFY failed:', err?.message ?? err));
    }
  }

  subscribe(userId: number, handler: (event: NotificationEvent) => void): () => void {
    const key = `user:${userId}`;
    this.on(key, handler);
    return () => this.off(key, handler);
  }

  /** An event another instance published. */
  receive(payload: string | undefined): void {
    const decoded = decodeFromNotify(payload);
    if (!decoded || decoded.origin === this.instanceId) return;
    this.emit(`user:${decoded.event.userId}`, decoded.event);
  }

  /**
   * Connect this instance to the others. `send` runs NOTIFY on the shared
   * pool; `makeClient` opens the one dedicated connection that LISTENs.
   * Returns a function that stops the bridge.
   */
  bridge(send: (payload: string) => Promise<unknown>, makeClient: () => ListenClient, retryMs = 5000): () => void {
    this.send = send;
    let stopped = false;
    let current: ListenClient | null = null;
    let timer: NodeJS.Timeout | null = null;

    const connect = () => {
      if (stopped) return;
      const client = makeClient();
      current = client;
      let failed = false;
      const retry = (err?: Error) => {
        if (failed || stopped) return;
        failed = true;
        if (err) console.error('[notification-bus] listener lost:', err.message);
        client.end().catch(() => {});
        timer = setTimeout(connect, retryMs);
      };
      client.on('notification', (msg) => { if (msg.channel === NOTIFY_CHANNEL) this.receive(msg.payload); });
      client.on('error', retry);
      client.on('end', () => retry());
      client.connect().then(() => client.query(`LISTEN ${NOTIFY_CHANNEL}`)).catch(retry);
    };
    connect();

    return () => {
      stopped = true;
      this.send = null;
      if (timer) clearTimeout(timer);
      current?.end().catch(() => {});
    };
  }
}

export const notificationBus = new NotificationBus();
