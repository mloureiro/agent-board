import { machineKeyFingerprint } from '@agent-board/shared';
import { useQuery } from '@tanstack/react-query';

/** The fingerprint of a machine's public key, computed here from the key itself: the board never supplies one. */
export function useMachineFingerprint(publicKey: string) {
  return useQuery({
    queryKey: ['machine-key-fingerprint', publicKey],
    queryFn: () => machineKeyFingerprint(publicKey),
    staleTime: Infinity,
    retry: false,
  });
}
