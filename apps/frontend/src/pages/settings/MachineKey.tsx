import { Badge, Code, Text, Tooltip } from '@mantine/core';
import type { Machine } from '@agent-board/shared/ui';
import { useMachineFingerprint } from '../../lib/useMachineFingerprint';

const WHOLE = { flexShrink: 0 } as const;

export function MachineKeyBadge({ machine }: { machine: Machine }) {
  const state = machine.key?.state;
  if (machine.revokedAt) return null;
  if (state === 'pending')
    return (
      <Badge size="xs" color="yellow" variant="light" style={WHOLE}>
        waiting for key
      </Badge>
    );
  if (state === 'rejected')
    return (
      <Badge size="xs" color="gray" variant="light" style={WHOLE}>
        key rejected
      </Badge>
    );
  if (state === 'granted')
    return (
      <Badge size="xs" color="teal" variant="light" style={WHOLE}>
        own key
      </Badge>
    );
  return (
    <Tooltip label="Runs on the shared data key. Run board key enrol on it.">
      <Badge size="xs" color="gray" variant="outline" style={WHOLE}>
        shared key
      </Badge>
    </Tooltip>
  );
}

export function MachineFingerprint({ publicKey, large }: { publicKey: string; large?: boolean }) {
  const fingerprint = useMachineFingerprint(publicKey);
  if (fingerprint.isError)
    return (
      <Text size="xs" c="red">
        This request does not carry a valid public key.
      </Text>
    );
  return large ? (
    <Code block fz="lg" ta="center" style={{ whiteSpace: 'nowrap' }}>
      {fingerprint.data ?? '…'}
    </Code>
  ) : (
    <Code style={{ whiteSpace: 'nowrap' }}>{fingerprint.data ?? '…'}</Code>
  );
}
