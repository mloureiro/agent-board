import {
  ActionIcon,
  Alert,
  Anchor,
  Badge,
  Button,
  Code,
  CopyButton,
  Group,
  Paper,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
  Tooltip,
} from '@mantine/core';
import { decodeDataKey, INVALID_VALUE, isSafeMachineName, MACHINE_NAME_RULE } from '@agent-board/shared';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { IconCheck, IconCopy, IconKey } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { KeyError, type Machine } from '@agent-board/shared/ui';
import { exportDataKey } from '../../crypto/unlocker';
import { useKeys } from '../../crypto/KeyContext';
import { PassphraseModal } from '../../crypto/PassphraseModal';
import { CLIENT_COLOR, clientText } from '../../lib/clientStatus';
import { isConflict } from '../../lib/conflict';
import { isKeyChanged } from '../../lib/keyErrors';
import { sealMachineKeyGrant } from '../../lib/machineKeyGrant';
import { MachineUsageLines } from '../../components/MachineUsageLines';
import { QueryStatus } from '../../components/QueryStatus';
import { ago } from '../../lib/time';
import { useTRPC } from '../../lib/trpc';
import { useNow } from '../../lib/useNow';
import { asHeld } from './asHeld';
import { MachineFingerprint, MachineKeyBadge } from './MachineKey';

const KEY_CHANGED_MESSAGE = 'The board’s key changed. Unlock again, then approve.';

interface Enrolment {
  name: string;
  token: string | null;
  dataKey: string | null;
}

interface Approval {
  name: string;
  shown: string;
  publicKey: string;
}

const envLines = ({ token, dataKey }: Enrolment): string[] => [
  ...(token === null ? [] : [`AGENT_BOARD_TOKEN=${token}`]),
  ...(dataKey === null ? [] : [`AGENT_BOARD_DATA_KEY=${dataKey}`]),
];

const pendingRequest = (machine: Machine): { publicKey: string } | null =>
  machine.key?.state === 'pending' && !machine.revokedAt && machine.shown !== INVALID_VALUE
    ? { publicKey: machine.key.publicKey }
    : null;

function Machines() {
  const trpc = useTRPC();
  const machines = useQuery(trpc.machines.list.queryOptions());
  const now = useNow(30_000);
  const advertised = useQuery(trpc.machines.advertisedCli.queryOptions());
  const issue = useMutation(trpc.machines.issue.mutationOptions());
  const revoke = useMutation(trpc.machines.revoke.mutationOptions());
  const keys = useKeys();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const storedKeys = useQuery(trpc.keys.get.queryOptions());
  const legacyKeyOffered = storedKeys.data != null && storedKeys.data.index == null;
  const [name, setName] = useState('');
  const [issued, setIssued] = useState<Enrolment | null>(null);
  const [legacyFor, setLegacyFor] = useState<string | null>(null);
  const [approving, setApproving] = useState<Approval | null>(null);
  const grantKey = useMutation({ ...trpc.machines.grantKey.mutationOptions(), meta: { conflictHandled: true } });
  const rejectKey = useMutation(trpc.machines.rejectKey.mutationOptions());
  const machineName = name.trim();
  const nameError = machineName !== '' && !isSafeMachineName(machineName) ? `Use ${MACHINE_NAME_RULE}` : undefined;

  const showLegacyKey = async (passphrase: string) => {
    const stored = await queryClient.fetchQuery(trpc.keys.get.queryOptions());
    if (!legacyFor || !keys || !stored) throw new KeyError('The key is not available. Reload the page.');
    const dataKey = await exportDataKey({ owner: keys.owner, stored: asHeld(stored, keys), passphrase });
    setIssued({ name: legacyFor, token: null, dataKey });
    setLegacyFor(null);
  };
  const approve = async (passphrase: string) => {
    const stored = await queryClient.fetchQuery(trpc.keys.get.queryOptions());
    if (!approving || !keys || !stored) throw new KeyError('The key is not available. Reload the page.');
    const dataKey = decodeDataKey(await exportDataKey({ owner: keys.owner, stored: asHeld(stored, keys), passphrase }));
    try {
      const sealed = await sealMachineKeyGrant({
        keys,
        dataKey,
        machine: approving.name,
        publicKey: approving.publicKey,
      });
      await grantKey.mutateAsync({ name: approving.name, publicKey: approving.publicKey, ...sealed });
    } catch (error) {
      if (isKeyChanged(error)) {
        void queryClient.invalidateQueries({ queryKey: trpc.keys.get.queryOptions().queryKey });
        throw new KeyError(KEY_CHANGED_MESSAGE);
      }
      if (!isConflict(error)) throw error;
      notifications.show({ color: 'yellow', message: 'The request changed. Check the new fingerprint.' });
      void machines.refetch();
    } finally {
      dataKey.fill(0);
    }
    setApproving(null);
  };
  const create = (target: string) =>
    issue.mutate(
      { name: target },
      {
        onSuccess: ({ token }) => {
          setIssued({ name: target, token, dataKey: null });
          setName('');
        },
      },
    );
  // A new token for a machine that has one stops the old one at once.
  const issueFor = (target: string) =>
    machines.data?.some((m) => m.name === target)
      ? modals.openConfirmModal({
          title: `New token for ${target}?`,
          children: (
            <Text size="sm">
              The old token stops working at once; put the new one on {target} or its dispatcher fails.
            </Text>
          ),
          labels: { confirm: 'New token', cancel: 'Cancel' },
          confirmProps: { color: 'red' },
          onConfirm: () => create(target),
        })
      : create(target);

  return (
    <Paper withBorder p="md">
      <Stack>
        <div>
          <Title order={5}>Worker machines</Title>
          <Text size="sm" c="dimmed">
            Each machine that runs <Code>dispatch</Code> gets a token. Its name must match <Code>machine</Code> in its
            config.json (default: the host name).
            {advertised.data ? <> The newest CLI is {advertised.data}.</> : null}
          </Text>
        </div>
        {legacyFor && (
          <PassphraseModal
            title={`Data key for ${legacyFor}`}
            description={
              <>
                A machine that cannot enrol with its own key can run on the shared data key instead. It stays on that
                machine's disk and opens everything on the board. Enter your passphrase to show it.
              </>
            }
            confirmLabel="Show data key"
            onClose={() => setLegacyFor(null)}
            onSubmit={showLegacyKey}
          />
        )}
        {approving && (
          <PassphraseModal
            title={`Give ${approving.shown} its key`}
            description={
              <Stack gap="xs">
                <Text size="sm">
                  Check that {approving.shown} printed this fingerprint. If it differs, reject it: someone else asked
                  for the key.
                </Text>
                <MachineFingerprint publicKey={approving.publicKey} large />
              </Stack>
            }
            confirmLabel="Approve"
            onClose={() => setApproving(null)}
            onSubmit={approve}
          />
        )}
        {issued && (
          <Alert
            color="teal"
            icon={<IconKey size={18} />}
            title={`${issued.token === null ? 'Data key' : 'Token'} for ${issued.name}, shown once`}
            withCloseButton
            onClose={() => setIssued(null)}
          >
            <Stack gap="xs">
              {issued.token === null ? (
                <Text size="sm">
                  Put it in <Code>~/.config/agent-board/env</Code> (mode 600) on that machine. The data key opens
                  everything on the board: keep it as secret as the passphrase.
                </Text>
              ) : (
                <Text size="sm">
                  Run <Code>board init</Code> on the machine and approve the fingerprint it prints here.
                </Text>
              )}
              <Group gap="xs" wrap="nowrap">
                <Code block style={{ flex: 1, overflowX: 'auto' }}>
                  {envLines(issued).join('\n')}
                </Code>
                <CopyButton value={envLines(issued).join('\n')}>
                  {({ copied, copy }) => (
                    <Tooltip label={copied ? 'Copied' : 'Copy'}>
                      <ActionIcon variant="default" onClick={copy} size="lg">
                        {copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
                      </ActionIcon>
                    </Tooltip>
                  )}
                </CopyButton>
              </Group>
            </Stack>
          </Alert>
        )}
        <QueryStatus query={machines} what="machines" />
        <Table.ScrollContainer minWidth={640}>
          <Table>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Name</Table.Th>
                <Table.Th>CLI</Table.Th>
                <Table.Th>Last seen</Table.Th>
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {(machines.data ?? []).map((m) => {
                const request = pendingRequest(m);
                return (
                  <Table.Tr key={m.name}>
                    <Table.Td>
                      <Group gap="xs">
                        <Text size="sm">{m.shown}</Text>
                        {m.revokedAt && (
                          <Badge size="xs" color="red" variant="light">
                            revoked
                          </Badge>
                        )}
                        <MachineKeyBadge machine={m} />
                      </Group>
                      {request && <MachineFingerprint publicKey={request.publicKey} />}
                      <MachineUsageLines machine={m} now={now} />
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm" c={CLIENT_COLOR[m.clientStatus]}>
                        {clientText(m)}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm" c="dimmed">
                        {m.lastSeenAt ? ago(m.lastSeenAt) : 'never'}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <Group gap="xs" justify="flex-end">
                        {request && (
                          <>
                            <Button
                              size="xs"
                              variant="default"
                              onClick={() => setApproving({ name: m.name, shown: m.shown, ...request })}
                            >
                              Approve
                            </Button>
                            <Button
                              size="xs"
                              variant="subtle"
                              loading={rejectKey.isPending && rejectKey.variables?.name === m.name}
                              onClick={() =>
                                rejectKey.mutate(
                                  { name: m.name, ...request },
                                  { onError: () => void machines.refetch() },
                                )
                              }
                            >
                              Reject
                            </Button>
                          </>
                        )}
                        {m.shown !== INVALID_VALUE && (
                          <Button size="xs" variant="default" onClick={() => issueFor(m.name)}>
                            New token
                          </Button>
                        )}
                        {legacyKeyOffered && !m.revokedAt && m.shown !== INVALID_VALUE && (
                          <Button size="xs" variant="subtle" onClick={() => setLegacyFor(m.name)}>
                            Legacy data key
                          </Button>
                        )}
                        {!m.revokedAt && (
                          <Button
                            size="xs"
                            variant="subtle"
                            color="red"
                            onClick={() =>
                              modals.openConfirmModal({
                                title:
                                  m.shown === INVALID_VALUE ? 'Revoke this machine’s token?' : `Revoke ${m.shown}?`,
                                children: (
                                  <Stack gap="xs">
                                    <Text size="sm">Its dispatcher stops working until it gets a new token.</Text>
                                    <Text size="sm">
                                      If this machine may have been compromised, rotate the data key afterwards in{' '}
                                      <Anchor
                                        component="button"
                                        type="button"
                                        size="sm"
                                        onClick={() => {
                                          modals.closeAll();
                                          navigate('/settings/encryption');
                                        }}
                                      >
                                        Settings › Encryption
                                      </Anchor>
                                      .
                                    </Text>
                                  </Stack>
                                ),
                                labels: { confirm: 'Revoke', cancel: 'Cancel' },
                                confirmProps: { color: 'red' },
                                onConfirm: () => revoke.mutate({ name: m.name }),
                              })
                            }
                          >
                            Revoke
                          </Button>
                        )}
                      </Group>
                    </Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
        <Group align="flex-end">
          <TextInput
            label="Add a machine"
            description={`A name of ${MACHINE_NAME_RULE}`}
            placeholder="laptop"
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
            error={nameError}
            style={{ flex: 1 }}
          />
          <Button onClick={() => issueFor(machineName)} disabled={machineName === '' || nameError !== undefined}>
            Create token
          </Button>
        </Group>
      </Stack>
    </Paper>
  );
}

export function MachinesSettings() {
  return <Machines />;
}
