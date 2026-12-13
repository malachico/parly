import { timingSafeEqual } from 'node:crypto';
import express, { Router } from 'express';
import { cleanActivityText } from '../chat/activity.js';
import type { ChatService } from '../chat/chatService.js';
import { tokenHash } from '../chat/push.js';
import type { PushQueue } from '../chat/queue.js';
import { readPush, RUNNING } from './taskEvent.js';

export { readPush };

/** How often the backstop GetTask runs while pushes come in (Pusher's max). */
const BACKSTOP_EVERY_MS = 60_000;

function sameToken(given: string, storedHash: string): boolean {
  const a = Buffer.from(tokenHash(given), 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * POST /a2a/callback/:forwardId: an endpoint's pushed task update (#861 A12). Public, but each forward has its own
 * token (X-A2A-Notification-Token), of which only the hash is stored: a wrong one is a 401 and writes nothing. A
 * running task's status text becomes the agent's activity (rate-limited by Activity.renew, which leaves the run's
 * ask and deadline alone); a finished one has the Pusher fetch and post the answer now, rather than at the backstop.
 */
export function a2aCallbackRouter(chat: ChatService, queue: PushQueue): Router {
  const router = Router();
  router.post('/a2a/callback/:forwardId', express.json({ limit: '64kb' }), async (req, res, next) => {
    try {
      const activity = chat.activity;
      if (!activity || !(await activity.on())) return void res.status(404).json({ error: 'not_found' });
      const forwardId = String(req.params.forwardId);
      const token = req.header('x-a2a-notification-token') ?? '';
      const forward = /^[0-9a-f]{32}$/.test(forwardId) ? await chat.store.forward(forwardId) : undefined;
      if (!forward || !token || !sameToken(token, forward.tokenHash)) return void res.status(401).json({ error: 'unauthorized' });
      if (forward.state === 'done' || Date.now() > forward.untilMs) return void res.status(200).json({ ok: true });
      const push = readPush(req.body);
      if (!push.taskId || !(await chat.store.bindForwardTask(forwardId, push.taskId))) return void res.status(404).json({ error: 'not_found' });
      if (!push.state || RUNNING.has(push.state)) {
        await activity.renew(forward.agentId, forward.conversationId, { text: push.text ? cleanActivityText(push.text) : undefined, runId: forward.messageId });
      } else if (await chat.store.markForwardFinal(forwardId)) {
        // Done (or failed, or needs input): fetch it now, once; the poll posts the answer and closes the forward.
        // Repeats get a 200 and nothing else: the backstop poll covers a fetch that fails.
        await queue.enqueue(
          {
            agentId: forward.agentId,
            conversationId: forward.conversationId,
            poll: { taskId: push.taskId, messageId: forward.messageId, until: forward.untilMs, every: BACKSTOP_EVERY_MS, forwardId },
          },
          0,
        );
      }
      res.status(200).json({ ok: true });
    } catch (err) {
      next(err);
    }
  });
  return router;
}
