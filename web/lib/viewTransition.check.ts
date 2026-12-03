// ponytail: one runnable check for the view-transition gate. Run: node --import tsx web/lib/viewTransition.check.ts
import assert from 'node:assert/strict';
import { canStartViewTransition } from './viewTransition';

assert.equal(canStartViewTransition({ reduceMotion: true, hasApi: true }), false, 'reduced-motion skips');
assert.equal(canStartViewTransition({ reduceMotion: false, hasApi: false }), false, 'missing API skips');
assert.equal(canStartViewTransition({ reduceMotion: false, hasApi: true }), true, 'allowed when API + motion');
assert.equal(canStartViewTransition({ reduceMotion: true, hasApi: false }), false, 'both off');

console.log('viewTransition: ok');
