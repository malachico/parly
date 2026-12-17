// One runnable check for when ⌘K → Create a team must close a panel first (PR #1075 review). Run: node --import tsx lib/panelClosing.check.ts
import assert from 'node:assert';
import { openNewTeam, panelCoversCanvas } from './panelClosing';
import { wsHref } from './routes';

const root = wsHref('w1');
assert.equal(panelCoversCanvas('w1', root, null, false), false, 'workspace root: cards visible, just scroll');
assert.equal(panelCoversCanvas('w1', `${root}/c/abc`, null, false), true, 'open conversation hides the cards: navigate back first');
assert.equal(panelCoversCanvas('w1', root, 'connect', false), true, '?panel= hides the cards too');
assert.equal(panelCoversCanvas('w1', `${root}/c/abc`, null, true), false, 'a closing panel already un-hid the cards');
console.log('panelClosing ok');

// The ⌘K entry point itself: with a panel covering the cards it must go home and defer the scroll, not scroll into a hidden list.
const calls: string[] = [];
let deferred: (() => void) | null = null;
const run = (covered: boolean) => openNewTeam({ covered, scroll: () => calls.push('scroll'), goHome: () => calls.push('home'), defer: (fn) => { deferred = fn; } });
run(true);
assert.deepEqual(calls, ['home'], 'covered: navigate home, no scroll yet');
assert.ok(deferred, 'covered: scroll is deferred until the cards show');
(deferred as () => void)();
assert.deepEqual(calls, ['home', 'scroll'], 'deferred scroll runs once shown');
calls.length = 0; deferred = null;
run(false);
assert.deepEqual(calls, ['scroll'], 'not covered: just scroll');
assert.equal(deferred, null, 'not covered: nothing deferred');
console.log('openNewTeam ok');
