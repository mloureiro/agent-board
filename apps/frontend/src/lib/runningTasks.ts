import { isSafeTaskId } from '@agent-board/shared';

const REFUSAL = /^Tasks are still running: (.+?)( and more)?\. Wait for them to finish, then rotate\.$/;

/** The task ids a rotation was refused for, from the board's message; null for any other message. */
export function parseRunningTasks(message: string): { ids: string[]; more: boolean } | null {
  const match = REFUSAL.exec(message);
  if (match?.[1] === undefined) return null;
  const ids = match[1].split(', ');
  if (!ids.every(isSafeTaskId)) return null;
  return { ids, more: match[2] !== undefined };
}
