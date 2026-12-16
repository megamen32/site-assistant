import assert from 'node:assert/strict';
import { actionFor, eventSource, outcome } from '../web/actions.ts';

const defaults = { mode: 'do', confirm: false, submit: false, initial: null, value: null };
for (const [facts, expected] of [
  [{ role: 'text', initial: '', value: 'new' }, 'apply'],
  [{ role: 'text', initial: 'old', value: '' }, 'confirm'],
  [{ role: 'text', initial: 'old', value: 'new' }, 'confirm'],
  [{ role: 'check', initial: false, value: false }, 'skip'],
  [{ role: 'button', submit: true }, 'confirm'],
  [{ role: 'button', confirm: false }, 'apply'],
  [{ role: 'link', confirm: true }, 'confirm'],
  [{ role: 'button', submit: true, mode: 'show' }, 'guide'],
])
  assert.equal(actionFor({ ...defaults, ...facts }), expected);

assert.equal(eventSource({ issued: true, trusted: true }), null);
assert.equal(eventSource({ issued: false, trusted: true }), 'human');
assert.equal(eventSource({ issued: false, trusted: false }), 'unknown');
assert.equal(outcome({ clicked: true, checks: [true] }), 'unknown');
assert.equal(outcome({ clicked: false, checks: [] }), 'failed');
assert.equal(outcome({ clicked: false, checks: [true, false] }), 'failed');
assert.equal(outcome({ clicked: false, checks: [true, true] }), 'verified');
