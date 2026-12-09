import express, { Router } from 'express';
import { rawBody } from '../lib/rawBody.js';
import type { TelegramBridge } from './bridge.js';

/** Telegram's webhook (POST /telegram/webhook). Mount it before any JSON parser. */
export function telegramRouter(telegram: TelegramBridge): Router {
  const router = Router();
  router.post('/telegram/webhook', express.raw({ type: '*/*', limit: '1mb' }), (req, res, next) => {
    telegram
      .receive(rawBody(req), req.header('x-telegram-bot-api-secret-token'))
      .then(({ status, body }) => res.status(status).json(body), next);
  });
  return router;
}
