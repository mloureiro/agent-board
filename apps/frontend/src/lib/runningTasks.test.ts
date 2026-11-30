import { describe, expect, it } from 'vitest';
import { parseRunningTasks } from './runningTasks';

describe('parseRunningTasks', () => {
  it('reads the ids the board names', () => {
    expect(parseRunningTasks('Tasks are still running: ab-1, ab-2. Wait for them to finish, then rotate.')).toEqual({
      ids: ['ab-1', 'ab-2'],
      more: false,
    });
  });

  it('says when the board named only some of them', () => {
    expect(parseRunningTasks('Tasks are still running: ab-1 and more. Wait for them to finish, then rotate.')).toEqual({
      ids: ['ab-1'],
      more: true,
    });
  });

  it('refuses another message and ids that are not task ids', () => {
    expect(parseRunningTasks('Wrong passphrase or recovery key.')).toBeNull();
    expect(parseRunningTasks('Tasks are still running: ../x. Wait for them to finish, then rotate.')).toBeNull();
  });
});
