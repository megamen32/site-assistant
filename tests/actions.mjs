import assert from 'node:assert/strict';
import { maySkipPrompt } from '../web/host.ts';
import { actionFor, eventSource, outcome } from '../web/actions.ts';
import { summarize } from '../web/diagnostics.ts';

const sample = summarize(
  {
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'private' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,private' } },
        ],
      },
    ],
    tools: [{ function: { name: 'inspect' } }],
  },
  {
    choices: [
      {
        message: {
          tool_calls: [
            { function: { name: 'inspect', arguments: '{"steps":[{"id":7,"value":"private"}]}' } },
          ],
        },
      },
    ],
  },
  200,
  'op',
  35,
);
assert.equal(sample.call.images, 1);
assert.deepEqual(sample.call.requested, ['inspect']);
assert.match(sample.fields.arguments, /#7 \(string\)/);
assert.doesNotMatch(JSON.stringify(sample), /private|base64/);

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

for (const [siteHost, guided, approval, expected] of [
  [false, false, 'auto', true],
  [false, true, 'auto', false],
  [false, false, 'always', false],
  [true, false, 'auto', false],
  [true, false, 'standard', false],
  [true, true, 'auto', false],
])
  assert.equal(maySkipPrompt(siteHost, guided, approval), expected);
