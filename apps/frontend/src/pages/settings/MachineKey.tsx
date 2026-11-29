import { Badge, Code, Text, Tooltip } from '@mantine/core';
import type { Machine } from '@agent-board/shared/ui';
import { useMachineFingerprint } from '../../lib/useMachineFingerprint';

export function MachineKeyBadge({ machine }: { machine: Machine }) {
  const state = machine.key?.state;
  if (machine.revokedAt) return null;
  if (state === 'pending')
    return (
      <Badge size="xs" color="yellow" variant="light">
        waiting for key
      </Badge>
    );
  if (state === 'rejected')
    return (
      <Badge size="xs" color="gray" variant="light">
        key rejected
      </Badge>
    );
  if (state === 'granted')
    return (
      <Badge size="xs" color="teal" variant="light">
        own key
      </Badge>
    );
  return (
    <Tooltip label="Runs on the shared data key. Run board key enrol on it.">
      <Badge size="xs" color="gray" variant="outline">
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
    <Code block fz="lg" ta="center">
      {fingerprint.data ?? '…'}
    </Code>
  ) : (
    <Code>{fingerprint.data ?? '…'}</Code>
  );
}
