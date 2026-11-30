import type { Keys, StoredKeys } from '@agent-board/shared';
import type { RotationProgress, RotationSession } from '@agent-board/shared/ui';
import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { RotationScreen, type RotationFinished } from './RotationScreen';
import { createKeySetup } from './unlocker';

const driver = vi.hoisted(() => ({ run: vi.fn(), resume: vi.fn(), lockHeld: vi.fn(async () => false) }));
const replaceSlots = vi.hoisted(() => vi.fn(async (_: unknown) => null));
const board = vi.hoisted(() => ({ current: null as unknown, gate: null as Promise<void> | null }));

vi.mock('@agent-board/shared/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@agent-board/shared/ui')>()),
  runRotation: driver.run,
  resumeRotation: driver.resume,
  isRotationLockHeld: driver.lockHeld,
}));

vi.mock('../lib/trpc', () => ({
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  useRawTRPCClient: () => ({}),
  useTRPC: () => ({
    keys: {
      get: {
        queryOptions: () => ({
          queryKey: ['keys'],
          queryFn: async () => {
            await board.gate;
            return board.current;
          },
        }),
      },
      replaceSlots: { mutationOptions: () => ({ mutationFn: replaceSlots }) },
    },
  }),
}));

const PASSPHRASE = 'correct horse battery staple';
const KDF = { m: 8192, t: 1, p: 1 };
let oldKeys: Keys;
let rotated: Awaited<ReturnType<typeof createKeySetup>>;
let stored: StoredKeys & { rotation: NonNullable<StoredKeys['rotation']> };
let session: RotationSession;

const progress = (patch: Partial<RotationProgress> = {}): RotationProgress => ({
  phase: 'resealing',
  table: 'transcript_event',
  tablesDone: 8,
  tablesTotal: 9,
  tableRows: 4210,
  tableTotal: 6800,
  rows: 10,
  total: 20,
  unreadable: 0,
  ...patch,
});

beforeAll(async () => {
  const before = await createKeySetup({ owner: 'jascha', passphrase: 'the old passphrase', kdf: KDF });
  rotated = await createKeySetup({ owner: 'jascha', passphrase: PASSPHRASE, kdf: KDF });
  oldKeys = before.keys;
  stored = {
    ...before.setup,
    previousKeyId: null,
    index: null,
    rotation: {
      newKeyId: rotated.setup.keyId,
      startedAt: '2026-11-30T10:00:00.000Z',
      slots: rotated.setup.slots,
      done: ['task'],
      cursor: null,
    },
  };
  session = { oldKeys, newKeys: rotated.keys, newDataKey: new Uint8Array(32), recoveryKey: rotated.recoveryKey };
});

beforeEach(() => {
  driver.run.mockReset();
  driver.resume.mockReset();
  driver.lockHeld.mockReset();
  driver.lockHeld.mockResolvedValue(false);
  replaceSlots.mockClear();
  board.gate = null;
  board.current = { ...rotated.setup, previousKeyId: oldKeys.keyId, index: null, rotation: null };
});

const doneOutcome = (recoveryKey: string | null) => ({
  status: 'done' as const,
  keys: rotated.keys,
  recoveryKey,
  unreadable: 0,
  granted: [],
  withoutGrant: [],
});

function renderScreen(props: Partial<React.ComponentProps<typeof RotationScreen>> = {}) {
  const onFinished = vi.fn<(finished: RotationFinished) => void>();
  const onOpen = vi.fn(async (_keys: Keys) => undefined);
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient()}>
        <RotationScreen
          owner="jascha"
          stored={stored}
          oldKeys={oldKeys}
          adopted={null}
          finished={null}
          onFinished={onFinished}
          onOpen={onOpen}
          {...props}
        />
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { onFinished, onOpen };
}

describe('RotationScreen', () => {
  it('runs the rotation this tab began, shows the table it is on, and hands the new keys on when it ends', async () => {
    driver.run.mockImplementation(async (_deps, _session, options) => {
      options.onProgress(progress());
      return doneOutcome(rotated.recoveryKey);
    });
    const { onFinished } = renderScreen({ adopted: session });
    await waitFor(() =>
      expect(onFinished).toHaveBeenCalledWith({
        keys: rotated.keys,
        recoveryKey: rotated.recoveryKey,
        unreadable: 0,
        withoutGrant: [],
      }),
    );
    expect(driver.run).toHaveBeenCalledTimes(1);
    expect(driver.run.mock.calls[0]?.[1]).toBe(session);
  });

  it('shows the rows done in the table being re-sealed, and stops after the batch in flight on Pause', async () => {
    let stopped: (() => void) | undefined;
    driver.run.mockImplementationOnce(
      (_deps, _session, options: { signal: AbortSignal; onProgress: (p: RotationProgress) => void }) =>
        new Promise((resolve) => {
          options.onProgress(progress());
          stopped = () => resolve({ status: 'paused', unreadable: 0 });
          options.signal.addEventListener('abort', () => stopped?.());
        }),
    );
    renderScreen({ adopted: session });
    expect(await screen.findByText('Transcripts: 4,210 of 6,800 rows')).toBeInTheDocument();
    expect(screen.getByText('Machines resume when this ends.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(await screen.findByRole('button', { name: 'Resume' })).toBeInTheDocument();
    expect(driver.run.mock.calls[0]?.[2].signal.aborted).toBe(true);
    expect(driver.run).toHaveBeenCalledTimes(1);
  });

  it('carries on with the same session when Resume is pressed after a pause', async () => {
    driver.run.mockResolvedValueOnce({ status: 'paused', unreadable: 0 });
    driver.run.mockResolvedValueOnce(doneOutcome(null));
    const { onFinished } = renderScreen({ adopted: session });
    await userEvent.click(await screen.findByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(onFinished).toHaveBeenCalled());
    expect(driver.run.mock.calls[1]?.[1]).toBe(session);
  });

  it('asks a tab with no session, as after a reload, for the new passphrase and resumes from it', async () => {
    driver.resume.mockResolvedValue(session);
    driver.run.mockResolvedValue({ status: 'paused', unreadable: 0 });
    renderScreen();
    expect(await screen.findByText('Enter your new passphrase to continue.')).toBeInTheDocument();
    expect(screen.getByText('Your board’s key is being rotated')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('New passphrase'), PASSPHRASE);
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(driver.run).toHaveBeenCalledTimes(1));
    expect(driver.resume.mock.calls[0]?.[1]).toMatchObject({
      stored,
      oldKeys,
      secret: { kind: 'passphrase', passphrase: PASSPHRASE },
    });
    expect(driver.run.mock.calls[0]?.[1]).toBe(session);
  });

  it('shows a wrong new passphrase and does not run', async () => {
    driver.resume.mockRejectedValue(new Error('Wrong passphrase or recovery key.'));
    renderScreen();
    await userEvent.type(await screen.findByLabelText('New passphrase'), 'not it');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText('Wrong passphrase or recovery key.')).toBeInTheDocument();
    expect(driver.run).not.toHaveBeenCalled();
  });

  it('opens the old key with the old passphrase before the new one, in a browser that does not hold it', async () => {
    const old = await createKeySetup({ owner: 'jascha', passphrase: 'the old passphrase', kdf: KDF });
    const held = { ...stored, keyId: old.setup.keyId, slots: old.setup.slots };
    driver.resume.mockResolvedValue(session);
    driver.run.mockResolvedValue({ status: 'paused', unreadable: 0 });
    renderScreen({ oldKeys: null, stored: held });
    expect(
      await screen.findByText('Unlock with your old passphrase first, then continue with the new one.'),
    ).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Old passphrase'), 'the old passphrase');
    await userEvent.type(screen.getByLabelText('New passphrase'), PASSPHRASE);
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(driver.resume).toHaveBeenCalled());
    expect(driver.resume.mock.calls[0]?.[1].oldKeys.keyId).toBe(old.setup.keyId);
  });

  it('only follows the progress when another tab holds the rotation', async () => {
    driver.run.mockResolvedValue({ status: 'busy' });
    driver.lockHeld.mockResolvedValue(true);
    renderScreen({ adopted: session });
    expect(await screen.findByText('It is running in another tab.')).toBeInTheDocument();
    expect(screen.getByText('1 of 9 tables done. Machines resume when this ends.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows the follower and no passphrase field in a tab with no session while another tab holds the rotation', async () => {
    driver.lockHeld.mockResolvedValue(true);
    renderScreen();
    expect(await screen.findByText('It is running in another tab.')).toBeInTheDocument();
    expect(screen.queryByLabelText('New passphrase')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('offers the passphrase form to a following tab once the other tab has paused, and starts nothing by itself', async () => {
    driver.lockHeld.mockResolvedValue(true);
    renderScreen();
    expect(await screen.findByText('It is running in another tab.')).toBeInTheDocument();
    driver.lockHeld.mockResolvedValue(false);
    expect(await screen.findByLabelText('New passphrase', undefined, { timeout: 5_000 })).toBeInTheDocument();
    expect(driver.run).not.toHaveBeenCalled();
  }, 10_000);

  it('keeps Loading until keys.get answers when the lock frees, and never shows the passphrase form meanwhile', async () => {
    driver.lockHeld.mockResolvedValue(true);
    renderScreen();
    expect(await screen.findByText('It is running in another tab.')).toBeInTheDocument();
    let answer = () => {};
    board.gate = new Promise<void>((resolve) => {
      answer = resolve;
    });
    driver.lockHeld.mockResolvedValue(false);
    expect(await screen.findByText('Loading…', undefined, { timeout: 5_000 })).toBeInTheDocument();
    expect(screen.queryByLabelText('New passphrase')).not.toBeInTheDocument();
    answer();
    expect(await screen.findByLabelText('New passphrase')).toBeInTheDocument();
  }, 10_000);

  it('does not take the rotation over when the other tab pauses, and runs only when Resume is pressed', async () => {
    driver.run.mockResolvedValueOnce({ status: 'busy' });
    driver.run.mockResolvedValueOnce(doneOutcome(null));
    driver.lockHeld.mockResolvedValue(true);
    const { onFinished } = renderScreen({ adopted: session });
    expect(await screen.findByText('It is running in another tab.')).toBeInTheDocument();
    board.current = stored;
    driver.lockHeld.mockResolvedValue(false);
    const resume = await screen.findByRole('button', { name: 'Resume' }, { timeout: 5_000 });
    expect(driver.run).toHaveBeenCalledTimes(1);
    expect(onFinished).not.toHaveBeenCalled();
    await userEvent.click(resume);
    await waitFor(() => expect(onFinished).toHaveBeenCalled());
    expect(driver.run).toHaveBeenCalledTimes(2);
  }, 10_000);

  it('shows what stopped it and carries on from the stored cursor on Retry', async () => {
    driver.run.mockRejectedValueOnce(new Error('The board did not answer'));
    driver.run.mockResolvedValueOnce(doneOutcome(rotated.recoveryKey));
    const { onFinished } = renderScreen({ adopted: session });
    expect(await screen.findByText('The board did not answer')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(onFinished).toHaveBeenCalled());
    expect(driver.run).toHaveBeenCalledTimes(2);
  });

  describe('when it is done', () => {
    const finished = (recoveryKey: string | null, patch: Partial<RotationFinished> = {}): RotationFinished => ({
      keys: rotated.keys,
      recoveryKey,
      unreadable: 0,
      withoutGrant: [],
      ...patch,
    });

    it('shows the new recovery key once and opens the board only after it is confirmed', async () => {
      const { onOpen } = renderScreen({ finished: finished(rotated.recoveryKey) });
      expect(screen.getByTestId('recovery-key')).toHaveTextContent(rotated.recoveryKey);
      const open = screen.getByRole('button', { name: 'Open board' });
      expect(open).toBeDisabled();
      const groups = rotated.recoveryKey.split('-');
      await userEvent.type(screen.getByLabelText('Group 3'), groups[2] ?? '');
      await userEvent.type(screen.getByLabelText('Group 11'), groups[10] ?? '');
      await userEvent.click(screen.getByRole('checkbox'));
      await userEvent.click(open);
      expect(onOpen).toHaveBeenCalledWith(rotated.keys);
    });

    it('names the machines that did not get the new key', () => {
      renderScreen({ finished: finished(rotated.recoveryKey, { withoutGrant: ['envy', 'lust'] }) });
      expect(screen.getByText(/did not get the new key and ask for it again: envy, lust/)).toBeInTheDocument();
    });

    it('offers a new recovery key to a tab that resumed the rotation, since it never saw the first', async () => {
      renderScreen({ finished: finished(null) });
      expect(screen.queryByTestId('recovery-key')).not.toBeInTheDocument();
      expect(
        screen.getByText('No recovery key was shown for this rotation. Enter your new passphrase to make one.'),
      ).toBeInTheDocument();
      await userEvent.type(screen.getByLabelText('New passphrase'), PASSPHRASE);
      await userEvent.click(screen.getByRole('button', { name: 'Create recovery key' }));
      const key = await screen.findByTestId('recovery-key', undefined, { timeout: 20_000 });
      expect(key.textContent).not.toBe(rotated.recoveryKey);
      expect(replaceSlots).toHaveBeenCalledTimes(1);
      const sent = replaceSlots.mock.calls[0]?.[0] as { keyId: string; slots: { kind: string }[] };
      expect(sent.keyId).toBe(rotated.setup.keyId);
      expect(sent.slots.map((slot) => slot.kind).sort()).toEqual(['passphrase', 'recovery']);
      expect(within(document.body).getByRole('button', { name: 'Open board' })).toBeInTheDocument();
    }, 30_000);
  });
});
