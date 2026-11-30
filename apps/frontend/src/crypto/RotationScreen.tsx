import type { KeyRotationState, Keys, StoredKeys } from '@agent-board/shared';
import { Alert, Button, Center, Group, Paper, PasswordInput, Progress, Stack, Text, Title } from '@mantine/core';
import { IconAlertTriangle, IconKey } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  isRotationLockHeld,
  KeyError,
  resumeRotation,
  ROTATION_TABLES,
  runRotation,
  type RotationDeps,
  type RotationProgress,
  type RotationSession,
  type UiRotationTable,
} from '@agent-board/shared/ui';
import { trpcTransport } from '../lib/plainTrpc';
import { useRawTRPCClient, useTRPC } from '../lib/trpc';
import { RecoveryKeyPanel } from './RecoveryKeyPanel';
import { createKeySetup, openDataKey, unlockKeys } from './unlocker';
import { messageOf, useSubmit } from './useSubmit';

export const FOLLOW_POLL_MS = 2_000;

const TABLE_NAME: Record<UiRotationTable, string> = {
  task: 'Tasks',
  schedule: 'Schedules',
  note: 'Notes',
  task_pr: 'Pull requests',
  machine: 'Machines',
  shared_agents: 'Shared agents',
  link_rules: 'Link rules',
  title_rules: 'Title rules',
  transcript_event: 'Transcripts',
};

export interface RotationFinished {
  keys: Keys;
  /** Set only when this tab began the rotation; a resumed one cannot show it. */
  recoveryKey: string | null;
  unreadable: number;
  withoutGrant: string[];
}

interface Props {
  owner: string;
  /** What `keys.get` last answered. */
  stored: StoredKeys | null | undefined;
  /** The keys this browser holds for the board's current key id. */
  oldKeys: Keys | null;
  /** The rotation the Settings page began in this tab. */
  adopted: RotationSession | null;
  finished: RotationFinished | null;
  onFinished: (finished: RotationFinished) => void;
  /** Stores the new keys and returns to the board. */
  onOpen: (keys: Keys) => Promise<void>;
}

type Run =
  | { kind: 'running' }
  | { kind: 'pausing' }
  | { kind: 'paused' }
  | { kind: 'busy' }
  | { kind: 'error'; message: string };

const count = (value: number): string => value.toLocaleString('en');

const isOpen = (stored: StoredKeys | null | undefined): stored is StoredKeys & { rotation: KeyRotationState } =>
  stored != null && stored.rotation !== null;

function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Center mih="100vh" p="md">
      <Paper withBorder p="xl" maw={480} w="100%">
        <Stack>
          <Group gap="xs" wrap="nowrap">
            <IconKey size={22} />
            <Title order={3}>{title}</Title>
          </Group>
          {children}
        </Stack>
      </Paper>
    </Center>
  );
}

function progressLine(progress: RotationProgress | null): string {
  if (progress === null) return 'Starting…';
  if (progress.phase === 'granting') return 'Giving the new key to your machines…';
  if (progress.phase === 'committing') return 'Switching the board to the new key…';
  if (progress.table === null) return 'Starting…';
  return `${TABLE_NAME[progress.table]}: ${count(progress.tableRows)} of ${count(progress.tableTotal)} rows`;
}

function progressValue(progress: RotationProgress | null): number {
  if (progress === null) return 0;
  if (progress.phase !== 'resealing') return 100;
  if (progress.total === 0) return (progress.tablesDone / progress.tablesTotal) * 100;
  return (progress.rows / progress.total) * 100;
}

function RunningView({
  progress,
  pausing,
  onPause,
}: {
  progress: RotationProgress | null;
  pausing: boolean;
  onPause: () => void;
}) {
  return (
    <Frame title="Rotating your board’s key">
      <Progress value={progressValue(progress)} animated={!pausing} aria-label="Rotation progress" />
      <Text size="sm">{pausing ? 'Pausing after this batch…' : progressLine(progress)}</Text>
      <Text size="sm" c="dimmed">
        Machines resume when this ends.
      </Text>
      <Group>
        <Button variant="default" onClick={onPause} disabled={pausing}>
          Pause
        </Button>
      </Group>
    </Frame>
  );
}

function PausedView({ onResume }: { onResume: () => void }) {
  return (
    <Frame title="Rotating your board’s key">
      <Text size="sm">Paused. Machines stay stopped until the rotation ends.</Text>
      <Group>
        <Button onClick={onResume}>Resume</Button>
      </Group>
    </Frame>
  );
}

function ErrorView({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <Frame title="Rotating your board’s key">
      <Alert color="red" icon={<IconAlertTriangle size={18} />} title="The rotation stopped">
        <Text size="sm">{message}</Text>
      </Alert>
      <Text size="sm" c="dimmed">
        What was re-encrypted so far is kept. Retry carries on from there.
      </Text>
      <Group>
        <Button onClick={onRetry}>Retry</Button>
      </Group>
    </Frame>
  );
}

function FollowView({ rotation }: { rotation: KeyRotationState | null }) {
  const done = rotation?.done.length ?? 0;
  return (
    <Frame title="Your board’s key is being rotated">
      <Text size="sm">It is running in another tab.</Text>
      <Progress value={(done / ROTATION_TABLES.length) * 100} aria-label="Rotation progress" />
      <Text size="sm" c="dimmed">
        {done} of {ROTATION_TABLES.length} tables done. Machines resume when this ends.
      </Text>
    </Frame>
  );
}

function ContinueView({
  deps,
  stored,
  oldKeys,
  onSession,
}: {
  deps: RotationDeps;
  stored: StoredKeys & { rotation: KeyRotationState };
  oldKeys: Keys | null;
  onSession: (session: RotationSession) => void;
}) {
  const [oldPassphrase, setOldPassphrase] = useState('');
  const [newPassphrase, setNewPassphrase] = useState('');
  const ready = newPassphrase !== '' && (oldKeys !== null || oldPassphrase !== '');
  const { busy, error, submit } = useSubmit(async () => {
    const held =
      oldKeys ??
      (await unlockKeys({
        owner: deps.owner,
        stored,
        secret: { kind: 'passphrase', passphrase: oldPassphrase },
      }));
    onSession(
      await resumeRotation(deps, {
        stored,
        oldKeys: held,
        secret: { kind: 'passphrase', passphrase: newPassphrase },
      }),
    );
  }, ready);
  return (
    <Frame title="Your board’s key is being rotated">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Stack>
          <Text size="sm">
            {oldKeys === null
              ? 'Unlock with your old passphrase first, then continue with the new one.'
              : 'Enter your new passphrase to continue.'}
          </Text>
          {oldKeys === null && (
            <PasswordInput
              label="Old passphrase"
              value={oldPassphrase}
              onChange={(event) => setOldPassphrase(event.currentTarget.value)}
              autoComplete="current-password"
              data-autofocus
            />
          )}
          <PasswordInput
            label="New passphrase"
            value={newPassphrase}
            onChange={(event) => setNewPassphrase(event.currentTarget.value)}
            error={error}
            autoComplete="current-password"
            data-autofocus={oldKeys !== null || undefined}
          />
          <Button type="submit" disabled={!ready} loading={busy}>
            Continue
          </Button>
        </Stack>
      </form>
    </Frame>
  );
}

function NewRecoveryKey({
  finished,
  onCreated,
}: {
  finished: RotationFinished;
  onCreated: (recoveryKey: string) => void;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const replaceSlots = useMutation(trpc.keys.replaceSlots.mutationOptions());
  const [passphrase, setPassphrase] = useState('');
  const { busy, error, submit } = useSubmit(async () => {
    const stored = await queryClient.fetchQuery({ ...trpc.keys.get.queryOptions(), staleTime: 0 });
    if (stored === null) throw new KeyError('No key is set up for this account.');
    const dataKey = await openDataKey(stored.slots, { kind: 'passphrase', passphrase });
    try {
      const made = await createKeySetup({ owner: finished.keys.owner, passphrase, dataKey });
      if (made.keys.keyId !== finished.keys.keyId || made.keys.keyId !== stored.keyId)
        throw new KeyError('This key does not match the one the board rotated to.');
      await replaceSlots.mutateAsync({ keyId: made.keys.keyId, slots: made.setup.slots });
      onCreated(made.recoveryKey);
    } finally {
      dataKey.fill(0);
    }
  }, passphrase !== '');
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Stack>
        <Text size="sm">No recovery key was shown for this rotation. Enter your new passphrase to make one.</Text>
        <PasswordInput
          label="New passphrase"
          value={passphrase}
          onChange={(event) => setPassphrase(event.currentTarget.value)}
          error={error}
          autoComplete="current-password"
          data-autofocus
        />
        <Button type="submit" disabled={passphrase === ''} loading={busy}>
          Create recovery key
        </Button>
      </Stack>
    </form>
  );
}

function DoneView({ finished, onOpen }: { finished: RotationFinished; onOpen: (keys: Keys) => Promise<void> }) {
  const [created, setCreated] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const recoveryKey = finished.recoveryKey ?? created;
  const open = () => {
    setOpening(true);
    void onOpen(finished.keys).finally(() => setOpening(false));
  };
  return (
    <Frame title="Your board’s key was rotated">
      <Text size="sm">
        The board is encrypted with a new key. The old passphrase and recovery key no longer open it, and your machines
        that were approved have the new key.
      </Text>
      {finished.withoutGrant.length > 0 && (
        <Alert color="yellow" icon={<IconAlertTriangle size={18} />}>
          <Text size="sm">
            These machines did not get the new key and ask for it again: {finished.withoutGrant.join(', ')}. Approve
            them in Settings › Machines.
          </Text>
        </Alert>
      )}
      {finished.unreadable > 0 && (
        <Alert color="yellow" icon={<IconAlertTriangle size={18} />}>
          <Text size="sm">
            {count(finished.unreadable)} stored values did not open with the old key and were left as they were.
          </Text>
        </Alert>
      )}
      {recoveryKey === null ? (
        <NewRecoveryKey finished={finished} onCreated={setCreated} />
      ) : (
        <RecoveryKeyPanel recoveryKey={recoveryKey} actionLabel="Open board" loading={opening} onConfirm={open} />
      )}
    </Frame>
  );
}

function Working({ owner, stored, oldKeys, adopted, onFinished }: Omit<Props, 'finished' | 'onOpen'>) {
  const trpc = useTRPC();
  const client = useRawTRPCClient();
  const deps = useMemo<RotationDeps>(
    () => ({ transport: trpcTransport(client), unlocker: { openDataKey, createKeySetup }, owner }),
    [client, owner],
  );
  const [resumed, setResumed] = useState<RotationSession | null>(null);
  const session = resumed ?? adopted;
  const [run, setRun] = useState<Run>({ kind: 'running' });
  const [progress, setProgress] = useState<RotationProgress | null>(null);
  const controller = useRef<AbortController | null>(null);
  const started = useRef<RotationSession | null>(null);

  const queryClient = useQueryClient();
  const start = useCallback(
    async (target: RotationSession) => {
      const abort = new AbortController();
      controller.current = abort;
      setRun({ kind: 'running' });
      try {
        const outcome = await runRotation(deps, target, {
          signal: abort.signal,
          onProgress: (next) => {
            controller.current = abort;
            setProgress(next);
            setRun((current) =>
              current.kind === 'busy' || current.kind === 'running' ? { kind: 'running' } : current,
            );
          },
        });
        if (outcome.status === 'done')
          onFinished({
            keys: outcome.keys,
            recoveryKey: outcome.recoveryKey,
            unreadable: outcome.unreadable,
            withoutGrant: outcome.withoutGrant,
          });
        else if (outcome.status === 'paused') setRun({ kind: 'paused' });
        else setRun({ kind: 'busy' });
      } catch (error) {
        setRun({ kind: 'error', message: messageOf(error) });
      }
    },
    [deps, onFinished],
  );

  useEffect(() => {
    if (session === null || started.current === session) return;
    started.current = session;
    void start(session);
  }, [session, start]);

  const lockWatch = session === null && isOpen(stored);
  const lockHeld = useQuery({
    queryKey: ['key-rotation-lock'],
    queryFn: isRotationLockHeld,
    refetchInterval: FOLLOW_POLL_MS,
    gcTime: 0,
    enabled: lockWatch,
  });
  const [lockSeenHeld, setLockSeenHeld] = useState(false);
  if (lockWatch && lockHeld.data === true && !lockSeenHeld) setLockSeenHeld(true);
  const settling = lockWatch && lockSeenHeld && lockHeld.data === false;
  useEffect(() => {
    if (!settling) return;
    let live = true;
    queryClient
      .fetchQuery({ ...trpc.keys.get.queryOptions(), staleTime: 0 })
      .catch(() => undefined)
      .finally(() => {
        if (live) setLockSeenHeld(false);
      });
    return () => {
      live = false;
    };
  }, [settling, queryClient, trpc]);
  const following = useQuery({
    ...trpc.keys.get.queryOptions(),
    refetchInterval: FOLLOW_POLL_MS,
    enabled: run.kind === 'busy' || (lockWatch && lockHeld.data === true),
  });
  useEffect(() => {
    if (run.kind !== 'busy') return;
    const timer = setInterval(() => {
      void (async () => {
        if (await isRotationLockHeld()) return;
        const latest = await queryClient.fetchQuery({ ...trpc.keys.get.queryOptions(), staleTime: 0 });
        if (latest?.rotation != null) setRun({ kind: 'paused' });
      })().catch(() => undefined);
    }, FOLLOW_POLL_MS);
    return () => clearInterval(timer);
  }, [run.kind, queryClient, trpc]);

  if (session === null) {
    if (!isOpen(stored) || lockHeld.data === undefined || settling)
      return (
        <Frame title="Your board’s key is being rotated">
          <Text size="sm">Loading…</Text>
        </Frame>
      );
    if (lockHeld.data) return <FollowView rotation={following.data?.rotation ?? stored.rotation} />;
    return <ContinueView deps={deps} stored={stored} oldKeys={oldKeys} onSession={setResumed} />;
  }
  if (run.kind === 'busy') return <FollowView rotation={following.data?.rotation ?? stored?.rotation ?? null} />;
  if (run.kind === 'paused') return <PausedView onResume={() => void start(session)} />;
  if (run.kind === 'error') return <ErrorView message={run.message} onRetry={() => void start(session)} />;
  return (
    <RunningView
      progress={progress}
      pausing={run.kind === 'pausing'}
      onPause={() => {
        setRun({ kind: 'pausing' });
        controller.current?.abort();
      }}
    />
  );
}

/**
 * The key gate while a data-key rotation is open, in every tab: progress and Pause in the tab that runs it, the new passphrase
 * in a tab that has to take it over, a follower in a tab another one runs, and at the end the new recovery key.
 */
export function RotationScreen({ finished, onOpen, ...rest }: Props) {
  if (finished !== null) return <DoneView finished={finished} onOpen={onOpen} />;
  return <Working {...rest} />;
}
