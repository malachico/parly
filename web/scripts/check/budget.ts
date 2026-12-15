import assert from 'node:assert/strict';
import { meterColor } from '../../lib/labels';

// Usage and budget bars: accent below 80%, amber from 80%, red at 100%.
assert.equal(meterColor(79), 'bg-[var(--accent)]');
assert.equal(meterColor(80), 'bg-amber-500');
assert.equal(meterColor(99), 'bg-amber-500');
assert.equal(meterColor(100), 'bg-[var(--bad-fg)]');
