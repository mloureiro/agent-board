import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setEnvValue } from './env-edit.mts';

const ENV = '# credentials\nAGENT_BOARD_TOKEN=abm_t\nexport AGENT_BOARD_DATA_KEY=abk1_x\nOTHER=1\n';

test('a value replaces its own line in place and every other line stays', () => {
  assert.equal(
    setEnvValue(ENV, 'AGENT_BOARD_DATA_KEY', 'abk1_y'),
    '# credentials\nAGENT_BOARD_TOKEN=abm_t\nAGENT_BOARD_DATA_KEY=abk1_y\nOTHER=1\n',
  );
});

test('a value that is not there yet is added at the end, with or without a closing newline', () => {
  assert.equal(setEnvValue(ENV, 'NEW', 'v'), `${ENV}NEW=v\n`);
  assert.equal(setEnvValue('A=1', 'B', '2'), 'A=1\nB=2\n');
  assert.equal(setEnvValue('', 'B', '2'), 'B=2\n');
});

test('null removes the line, in any spelling, and nothing else', () => {
  assert.equal(setEnvValue(ENV, 'AGENT_BOARD_DATA_KEY', null), '# credentials\nAGENT_BOARD_TOKEN=abm_t\nOTHER=1\n');
  assert.equal(setEnvValue('A=1\nA=2\nB=3\n', 'A', null), 'B=3\n');
  assert.equal(setEnvValue('A=1\n', 'A', null), '');
  assert.equal(setEnvValue(ENV, 'AGENT_BOARD', null), ENV, 'a name that is only the start of another is not matched');
});
