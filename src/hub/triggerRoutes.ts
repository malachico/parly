import express, { Router } from 'express';
import type { HubConfig } from '../config.js';
import { rawBody, rawJson } from '../lib/rawBody.js';
import { verifyComposioSignature } from './composio.js';
import type { TriggerService } from './triggerService.js';
import { verifyGitHubSignature } from './triggers.js';

/** Composio's trigger events (POST /composio/events). Mount it before any JSON parser: the signature covers the raw body. */
export function composioWebhookRouter(triggerService: TriggerService, secret: string): Router {
  const router = Router();
  router.post('/composio/events', express.raw({ type: '*/*', limit: '2mb' }), (req, res, next) => {
    const raw = rawBody(req);
    const ok = verifyComposioSignature(raw, { id: req.header('webhook-id'), timestamp: req.header('webhook-timestamp'), signature: req.header('webhook-signature') }, secret);
    if (!ok) return void res.status(401).json({ error: 'bad signature' });
    const event = rawJson<Record<string, unknown>>(raw, res);
    if (event === undefined) return;
    triggerService.onComposioEvent(event).then((outcome) => res.json({ ok: true, outcome }), next);
  });
  return router;
}

/** The GitHub App webhook (POST /webhooks/github). Mount it before any JSON parser: the signature covers the raw body. */
export function githubWebhookRouter(triggerService: TriggerService, config: HubConfig): Router {
  const router = Router();
  router.post('/webhooks/github', express.raw({ type: '*/*', limit: '5mb' }), (req, res, next) => {
    const secret = config.githubWebhookSecret ?? '';
    const raw = rawBody(req);
    if (!verifyGitHubSignature(raw, req.header('x-hub-signature-256'), secret)) return void res.status(401).json({ error: 'bad signature' });
    const payload = rawJson<Record<string, unknown>>(raw, res);
    if (payload === undefined) return;
    triggerService
      .onGitHubEvent({ event: req.header('x-github-event'), deliveryId: req.header('x-github-delivery'), payload })
      .then((outcome) => res.json({ ok: true, outcome }), next);
  });
  return router;
}
