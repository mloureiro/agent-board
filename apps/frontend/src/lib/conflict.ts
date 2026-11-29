import { TRPCClientError } from '@trpc/client';

export function isConflict(error: unknown): boolean {
  return error instanceof TRPCClientError && (error.data as { code?: string } | null | undefined)?.code === 'CONFLICT';
}
