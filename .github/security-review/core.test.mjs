import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewThreatModel } from './core.mjs';

const revision = 'a'.repeat(40);
test('threat-model local verification needs no provider and links only immutable validated revision', async () => {
  const result = await reviewThreatModel({text:'Authorization is checked at each boundary.',revision,paid:false});
  assert.match(result, /local verification only/);
  assert.match(result, new RegExp(`blob/${revision}/docs/security-review-context\\.md`));
  assert.match(result, /No provider assessment/);
  assert.doesNotMatch(result, /No findings in/);
});
test('threat context rejects empty, oversized, and invalid revisions', async () => {
  for (const input of [
    {text:'',revision,paid:false},
    {text:'x'.repeat(8193),revision,paid:false},
    {text:'safe',revision:'not-a-sha',paid:false},
  ]) await assert.rejects(reviewThreatModel(input));
});
test('threat context preserves exact source line numbering through projection', async () => {
  const result = await reviewThreatModel({text:'first line\nsecond line\n',revision,paid:false});
  assert.match(result, /local verification only/);
  assert.doesNotMatch(result, /second line/);
});
