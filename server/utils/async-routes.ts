/**
 * Express 4 does not notice when an async handler rejects: the promise is
 * dropped, no response is written and the caller waits until its own timeout.
 * A handler that awaits a query with no try/catch around it therefore turns
 * any database error into a hung request.
 *
 * `forwardAsyncErrors` wraps every handler registered through the app's
 * routing methods so a rejection is passed to `next`, where the final error
 * handler (`answerUnhandledError`) answers 500 in JSON and reports it.
 *
 * Handlers that catch their own errors are unaffected.
 */
import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import { isUnlinkablePath, reportRouteError } from './route-error';
import { logger } from './logger';

const ROUTING_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'all'] as const;

/** Wrap one handler. Error handlers (four parameters) and non-functions pass through untouched. */
export function forwardRejection<T>(handler: T): T {
  if (typeof handler !== 'function' || handler.length >= 4) return handler;
  const wrapped: RequestHandler = function (this: unknown, req, res, next) {
    try {
      const result = (handler as unknown as RequestHandler).call(this, req, res, next) as unknown;
      if (result && typeof (result as Promise<unknown>).catch === 'function') {
        (result as Promise<unknown>).catch(next);
      }
    } catch (err) {
      next(err);
    }
  };
  return wrapped as unknown as T;
}

/** Call once, before any route is registered. */
export function forwardAsyncErrors(app: Express): void {
  for (const method of ROUTING_METHODS) {
    const original = (app as any)[method] as (...args: unknown[]) => unknown;
    (app as any)[method] = function (this: unknown, ...args: unknown[]) {
      // app.get('setting') with a single argument reads a setting; it has no handlers.
      return original.apply(this, args.map((arg) => (Array.isArray(arg) ? arg.map(forwardRejection) : forwardRejection(arg))));
    };
  }
}

/**
 * The final error handler. A client error (a malformed body, an oversized
 * upload) keeps its status and message. Anything else is a 500 with a fixed
 * message: an error's own text can carry query parameters and is for the log,
 * not for the caller. On the anonymous-voting and panel paths
 * `reportRouteError` only counts the failure and writes nothing.
 */
export function answerUnhandledError(err: any, req: Request, res: Response, _next: NextFunction): void {
  const declared = Number(err?.status ?? err?.statusCode);
  const status = declared >= 400 && declared < 500 ? declared : err?.name === 'MulterError' ? 400 : 500;
  if (status === 500) {
    reportRouteError(req, err);
  } else if (!isUnlinkablePath(req.path)) {
    logger.warn(`${req.method} ${req.path} ${status}: ${err?.message ?? err}`, { method: req.method, path: req.path, status });
  }
  if (res.headersSent) return;
  res.status(status).json({ message: status === 500 ? 'Internal Server Error' : (err?.message || 'Bad request') });
}
