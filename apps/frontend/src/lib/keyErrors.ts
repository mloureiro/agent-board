import { KEY_ROTATION_REFUSAL } from '@agent-board/shared';
import { TRPCClientError } from '@trpc/client';

interface ErrorData {
  code?: string;
  upgrade?: unknown;
}

const dataOf = (error: unknown): ErrorData | undefined =>
  error instanceof TRPCClientError ? ((error.data as ErrorData | null | undefined) ?? undefined) : undefined;

/** A write the board refused because a data-key rotation is open. */
export function isKeyRotationRefusal(error: unknown): boolean {
  return (
    error instanceof TRPCClientError &&
    dataOf(error)?.code === 'PRECONDITION_FAILED' &&
    error.message === KEY_ROTATION_REFUSAL
  );
}

/** The board's key is no longer the one the request was made for. A too-old UI answers the same code with `upgrade`. */
export function isKeyChanged(error: unknown): boolean {
  const data = dataOf(error);
  return data?.code === 'PRECONDITION_FAILED' && data.upgrade === undefined && !isKeyRotationRefusal(error);
}
