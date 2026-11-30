import { compareVersions, type StoredKeys } from '@agent-board/shared';
import { Alert, Anchor, Button, Group, Paper, PasswordInput, Stack, Text, Title } from '@mantine/core';
import { modals } from '@mantine/modals';
import { IconAlertTriangle } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { beginRotation, KeyError, type RotationDeps } from '@agent-board/shared/ui';
import { useKeys } from '../../crypto/KeyContext';
import { useRotationHandoff } from '../../crypto/RotationContext';
import { NewPassphraseFields, useNewPassphrase } from '../../crypto/NewPassphraseFields';
import { createKeySetup, openDataKey } from '../../crypto/unlocker';
import { useSubmit } from '../../crypto/useSubmit';
import { trpcTransport } from '../../lib/plainTrpc';
import { parseRunningTasks } from '../../lib/runningTasks';
import { useRawTRPCClient, useTRPC } from '../../lib/trpc';

const ROTATION_CLI = '0.43.0';

function Failure({ message }: { message: string }) {
  const running = parseRunningTasks(message);
  if (running === null)
    return (
      <Text c="red" size="sm">
        {message}
      </Text>
    );
  return (
    <Text c="red" size="sm">
      Wait for these runs to end:{' '}
      {running.ids.map((id, index) => (
        <span key={id}>
          {index > 0 && ', '}
          <Anchor component={Link} to={`/t/${id}`} size="sm">
            {id}
          </Anchor>
        </span>
      ))}
      {running.more && ' and more'}
    </Text>
  );
}

export function RotateDataKey() {
  const trpc = useTRPC();
  const client = useRawTRPCClient();
  const queryClient = useQueryClient();
  const keys = useKeys();
  const handoff = useRotationHandoff();
  const machines = useQuery(trpc.machines.list.queryOptions());
  const [current, setCurrent] = useState('');
  const next = useNewPassphrase();
  const ready = current !== '' && next.valid;
  const deps = useMemo<RotationDeps | null>(
    () =>
      keys === null
        ? null
        : { transport: trpcTransport(client), unlocker: { openDataKey, createKeySetup }, owner: keys.owner },
    [client, keys],
  );
  const active = (machines.data ?? []).filter((machine) => !machine.revokedAt);
  const onShared = active.filter((machine) => machine.key == null);
  const needUpdate = active.filter(
    (machine) =>
      machine.key?.state === 'granted' &&
      (machine.clientVersion == null || compareVersions(machine.clientVersion, ROTATION_CLI) < 0),
  );
  const { busy, error, submit } = useSubmit(async () => {
    const stored = await queryClient.fetchQuery({ ...trpc.keys.get.queryOptions(), staleTime: 0 });
    if (keys === null || deps === null || stored === null || handoff === null)
      throw new KeyError('The key is not available. Reload the page.');
    const held: StoredKeys = { ...stored, keyId: keys.keyId };
    const session = await beginRotation(deps, {
      stored: held,
      currentPassphrase: current,
      newPassphrase: next.passphrase,
    });
    setCurrent('');
    next.reset();
    handoff.adopt(session);
  }, ready);

  return (
    <Paper withBorder p="md">
      <Stack>
        <div>
          <Title order={5}>Rotate data key</Title>
          <Text size="sm" c="dimmed">
            Makes a new key, re-encrypts the whole board with it and gives it to every approved machine. Revoked
            machines and anything that copied the old key lose access to what follows. Machines pause until it ends.
            Needs a new passphrase, and gives you a new recovery key.
          </Text>
        </div>
        {onShared.length > 0 && (
          <Alert color="yellow" icon={<IconAlertTriangle size={18} />}>
            <Text size="sm">
              These machines run on the shared data key and stop after the rotation:{' '}
              {onShared.map((machine) => machine.shown).join(', ')}. Enrol them first.
            </Text>
          </Alert>
        )}
        {needUpdate.length > 0 && (
          <Alert color="yellow" icon={<IconAlertTriangle size={18} />}>
            <Text size="sm">
              These machines run a CLI older than {ROTATION_CLI}, which cannot take the new key and stays stopped after
              the rotation: {needUpdate.map((machine) => machine.shown).join(', ')}. Run board self-update on them
              first.
            </Text>
          </Alert>
        )}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!ready || busy) return;
            modals.openConfirmModal({
              title: 'Rotate now?',
              children: <Text size="sm">Nothing can run until it finishes.</Text>,
              labels: { confirm: 'Rotate', cancel: 'Cancel' },
              confirmProps: { color: 'red' },
              onConfirm: () => void submit(),
            });
          }}
        >
          <Stack maw={360}>
            <PasswordInput
              label="Current passphrase"
              value={current}
              onChange={(event) => setCurrent(event.currentTarget.value)}
              autoComplete="current-password"
            />
            <NewPassphraseFields state={next} />
            <Group>
              <Button type="submit" color="red" disabled={!ready} loading={busy}>
                Rotate data key
              </Button>
            </Group>
            {error && <Failure message={error} />}
          </Stack>
        </form>
      </Stack>
    </Paper>
  );
}
