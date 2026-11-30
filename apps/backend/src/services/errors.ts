import { KEY_ROTATION_REFUSAL } from '@agent-board/shared';

export type AppErrorCode =
  | 'BAD_REQUEST'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'PRECONDITION_FAILED'
  | 'UNPROCESSABLE'
  | 'SERVICE_UNAVAILABLE';

/** An expected failure with a message meant for the caller. */
export class AppError extends Error {
  constructor(
    readonly code: AppErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** A machine command refused because the board's data key is being rotated; the answer carries `x-board-rotating`. */
export class RotationInProgress extends AppError {
  constructor() {
    super('SERVICE_UNAVAILABLE', KEY_ROTATION_REFUSAL);
  }
}
