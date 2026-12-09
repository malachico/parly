import express, { Router } from 'express';
import { rawBody, rawJson } from '../lib/rawBody.js';
import { type Billing, verifyPaddleSignature } from './billing.js';

/** Paddle's webhook (POST /billing/paddle). Mount it before any JSON parser: the signature covers the raw body. */
export function paddleWebhookRouter(billing: Billing, secret: string): Router {
  const router = Router();
  router.post('/billing/paddle', express.raw({ type: '*/*', limit: '1mb' }), (req, res, next) => {
    const raw = rawBody(req);
    if (!verifyPaddleSignature(raw, req.header('paddle-signature'), secret)) return void res.status(401).json({ error: 'bad signature' });
    const event = rawJson<Parameters<Billing['handle']>[0]>(raw, res);
    if (event === undefined) return;
    billing
      .handle(event)
      .then((outcome) => res.json({ ok: true, outcome }), next);
  });
  return router;
}
