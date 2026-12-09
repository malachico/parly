import type { Request, Response } from 'express';

/** A webhook's body as express.raw left it, untouched: signatures are checked over these exact bytes. */
export function rawBody(req: Request): Buffer {
  return Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
}

/** The signed body parsed as JSON, or undefined once a 400 has been sent. */
export function rawJson<T>(raw: Buffer, res: Response): T | undefined {
  try {
    return JSON.parse(raw.toString('utf8')) as T;
  } catch {
    res.status(400).json({ error: 'invalid json' });
    return undefined;
  }
}
