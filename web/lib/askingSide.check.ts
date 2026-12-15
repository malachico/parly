// Run: node --import tsx lib/askingSide.check.ts
import assert from 'node:assert';
import { askingSide } from './labels';

assert.equal(askingSide({ data: [null, { asking: 'a' }] }), 'a');
assert.equal(askingSide({ data: [{ other: 1 }] }), undefined);
assert.equal(askingSide({}), undefined);
console.log('askingSide ok');
