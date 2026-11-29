import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const workflow = await readFile(new URL('../workflows/pr-ai-review.yml', import.meta.url), 'utf8');

function automaticEnableExpression() {
  const review = workflow.match(/  review:\n([\s\S]*?)(?=\n  [a-zA-Z_-]+:|\n?$)/)?.[1];
  assert.ok(review, 'review job exists');
  const condition = review.match(/^    if: (.+)$/m)?.[1];
  assert.ok(condition, 'review job has a condition');
  const match = condition.match(/vars\.HESTIA_PR_AI_REVIEW_ENABLED\s*(!=|==)\s*'([^']+)'/);
  assert.ok(match, 'automatic-review predicate is present');
  return {operator: match[1], value: match[2]};
}

test('automatic review policy is enabled unless the explicit false kill switch is set', () => {
  const {operator, value} = automaticEnableExpression();
  const enabled = variable => operator === '!=' ? variable !== value : variable === value;
  assert.equal(enabled(undefined), true);
  assert.equal(enabled('true'), true);
  assert.equal(enabled('false'), false);
  assert.equal(operator, '!=');
  assert.equal(value, 'false');
});

test('paid manual dispatch remains explicit and provider-free dispatch defaults false', () => {
  const review = workflow.match(/  review:\n([\s\S]*?)(?=\n  [a-zA-Z_-]+:|\n?$)/)?.[1] ?? '';
  assert.match(review, /github\.event_name == 'workflow_dispatch' && inputs\.paid_smoke == true/);
  assert.match(workflow, /      paid_smoke:\n[\s\S]*?\n        default: false\n        type: boolean/);
});

test('review job retains narrow permissions and uses the secret only for the review step', () => {
  assert.match(workflow, /permissions:\n  contents: read/);
  assert.doesNotMatch(workflow, /\b(contents|pull-requests|issues):\s*(write|read-all)/);
  assert.equal((workflow.match(/secrets\.HESTIA_CODEX_KEY/g) ?? []).length, 1);
  assert.match(workflow, /OPENAI_API_KEY: \$\{\{ secrets\.HESTIA_CODEX_KEY \}\}/);
});
