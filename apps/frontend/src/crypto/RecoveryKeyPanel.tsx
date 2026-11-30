import { Alert, Button, Checkbox, Code, CopyButton, Group, Stack, Text, TextInput } from '@mantine/core';
import { IconAlertTriangle, IconCheck, IconCopy } from '@tabler/icons-react';
import { useState } from 'react';
import { recoveryGroups, sameRecoveryText } from '@agent-board/shared/ui';

// Which groups of the recovery key the person types back (1-based), to show they have a copy they can read.
const CONFIRM_GROUPS = [3, 11] as const;

interface Props {
  recoveryKey: string;
  actionLabel: string;
  loading?: boolean;
  onConfirm: () => void;
}

/** The recovery key shown once, with the check that the person has a copy they can read before the action is offered. */
export function RecoveryKeyPanel({ recoveryKey, actionLabel, loading = false, onConfirm }: Props) {
  const groups = recoveryGroups(recoveryKey);
  const [typed, setTyped] = useState<string[]>(CONFIRM_GROUPS.map(() => ''));
  const [saved, setSaved] = useState(false);
  const confirmed = CONFIRM_GROUPS.every((group, index) =>
    sameRecoveryText(typed[index] ?? '', groups[group - 1] ?? ''),
  );
  return (
    <Stack>
      <Alert color="orange" icon={<IconAlertTriangle size={18} />} title="Your recovery key, shown once">
        <Text size="sm">
          If you forget your passphrase, this is the only way back in. Write it down or save it in a password manager
          now: it is not stored anywhere and cannot be shown again.{' '}
          <b>If you lose both the passphrase and the recovery key, your board cannot be read by anyone, ever.</b> There
          is no reset.
        </Text>
      </Alert>
      <Group gap="xs" wrap="nowrap" align="flex-start">
        <Code block data-testid="recovery-key" style={{ flex: 1, fontSize: 16, lineHeight: 1.8, userSelect: 'all' }}>
          {recoveryKey}
        </Code>
        <CopyButton value={recoveryKey}>
          {({ copied, copy }) => (
            <Button
              variant="default"
              onClick={copy}
              leftSection={copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
            >
              {copied ? 'Copied' : 'Copy'}
            </Button>
          )}
        </CopyButton>
      </Group>
      <Text size="sm">
        To check you have it, type groups {CONFIRM_GROUPS.join(' and ')} from your copy (groups are separated by
        dashes).
      </Text>
      <Group grow>
        {CONFIRM_GROUPS.map((group, index) => (
          <TextInput
            key={group}
            label={`Group ${group}`}
            value={typed[index]}
            onChange={(event) => setTyped(typed.map((value, i) => (i === index ? event.currentTarget.value : value)))}
            autoComplete="off"
            styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)' } }}
          />
        ))}
      </Group>
      <Checkbox
        checked={saved}
        onChange={(event) => setSaved(event.currentTarget.checked)}
        label="I have stored the recovery key somewhere safe."
      />
      <Button onClick={onConfirm} disabled={!confirmed || !saved} loading={loading}>
        {actionLabel}
      </Button>
    </Stack>
  );
}
