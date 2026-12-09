import express, { Router } from 'express';
import { rawBody } from '../lib/rawBody.js';
import type { SlackBridge } from './bridge.js';

/** Slack's webhooks (POST /slack/commands, /slack/interactions, /slack/events). Mount before any JSON parser: Slack signs the raw body. */
export function slackRouter(slack: SlackBridge): Router {
  const router = Router();
  // Slash commands and interactions are signed the same way, over the raw form body.
  for (const [path, handle] of [['/slack/commands', slack.command], ['/slack/interactions', slack.interaction]] as const) {
    router.post(path, express.raw({ type: '*/*', limit: '1mb' }), (req, res, next) => {
      handle
        .call(slack, rawBody(req), req.header('x-slack-request-timestamp'), req.header('x-slack-signature'))
        .then(({ status, body }) => (body === '' ? res.status(status).end() : res.status(status).json(body)), next);
    });
  }
  router.post('/slack/events', express.raw({ type: '*/*', limit: '1mb' }), (req, res, next) => {
    slack
      .receive(rawBody(req), req.header('x-slack-request-timestamp'), req.header('x-slack-signature'))
      .then(({ status, body }) => res.status(status).json(body), next);
  });
  return router;
}
