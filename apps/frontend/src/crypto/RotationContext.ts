import type { RotationSession } from '@agent-board/shared/ui';
import { createContext, useContext } from 'react';

export interface RotationHandoff {
  /** Gives the key gate the rotation this page just opened, so the gate can run it and show it on every route. */
  adopt: (session: RotationSession) => void;
}

export const RotationContext = createContext<RotationHandoff | null>(null);

export function useRotationHandoff(): RotationHandoff | null {
  return useContext(RotationContext);
}
