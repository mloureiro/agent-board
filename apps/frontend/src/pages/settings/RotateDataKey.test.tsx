import type { Keys } from '@agent-board/shared';
import { KeyError, type RotationSession } from '@agent-board/shared/ui';
import { MantineProvider } from '@mantine/core';
import { ModalsProvider } from '@mantine/modals';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TRPCClientError } from '@trpc/client';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyProvider } from '../../crypto/KeyProvider';
import { RotationContext } from '../../crypto/RotationContext';
import { createKeySetup } from '../../crypto/unlocker';
import { RotateDataKey } from './RotateDataKey';

const begin = vi.hoisted(() => vi.fn());
const adopt = vi.hoisted(() => vi.fn());
const board = vi.hoisted(() => ({ stored: null as unknown, machines: [] as unknown[] }));

vi.mock('@agent-board/shared/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@agent-board/shared/ui')>()),
  beginRotation: begin,
}));

vi.mock('../../lib/trpc', () => ({
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  useRawTRPCClient: () => ({}),
  useTRPC: () => ({
    keys: { get: { queryOptions: () => ({ queryKey: ['keys'], queryFn: async () => board.stored }) } },
    machines: { list: { queryOptions: () => ({ queryKey: ['machines'], queryFn: async () => board.machines }) } },
  }),
}));

const CURRENT = 'correct horse battery staple';
const NEXT = 'a brand new passphrase for the board';
let held: Keys;
let session: RotationSession;

beforeAll(async () => {
  const made = await createKeySetup({ owner: 'jascha', passphrase: CURRENT, kdf: { m: 8192, t: 1, p: 1 } });
  held = made.keys;
  board.stored = { ...made.setup, previousKeyId: null, index: null, rotation: null };
  session = { oldKeys: made.keys, newKeys: made.keys, newDataKey: new Uint8Array(32), recoveryKey: 'RECOVERY' };
});

beforeEach(() => {
  begin.mockReset();
  adopt.mockReset();
  board.machines = [];
});

function renderSection() {
  render(
    <MemoryRouter>
      <MantineProvider>
        <ModalsProvider>
          <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <KeyProvider keys={held} lock={async () => undefined}>
              <RotationContext.Provider value={{ adopt }}>
                <RotateDataKey />
              </RotationContext.Provider>
            </KeyProvider>
          </QueryClientProvider>
        </ModalsProvider>
      </MantineProvider>
    </MemoryRouter>,
  );
}

async function fillAndRotate() {
  await userEvent.type(await screen.findByLabelText('Current passphrase'), CURRENT);
  await userEvent.type(screen.getByLabelText('New passphrase'), NEXT);
  await userEvent.type(screen.getByLabelText('New passphrase again'), NEXT);
  await userEvent.click(screen.getByRole('button', { name: 'Rotate data key' }));
}

describe('Rotate data key', () => {
  it('lists the machines that still run on the shared data key, and none that has its own key or is revoked', async () => {
    board.machines = [
      { name: 'envy', shown: 'envy', revokedAt: null, key: null },
      { name: 'lust', shown: 'lust', revokedAt: null },
      { name: 'wrath', shown: 'wrath', revokedAt: null, key: { state: 'granted' } },
      { name: 'old', shown: 'old', revokedAt: '2026-11-01T00:00:00.000Z', key: null },
    ];
    renderSection();
    expect(
      await screen.findByText(
        /These machines run on the shared data key and stop after the rotation: envy, lust\. Enrol them first\./,
      ),
    ).toBeInTheDocument();
  });

  it('names the granted machines on a CLI below 0.43.0 or with no version, and not a current, dev or revoked one', async () => {
    const granted = { state: 'granted' };
    board.machines = [
      { name: 'old', shown: 'old', revokedAt: null, key: granted, clientVersion: '0.42.0' },
      { name: 'blank', shown: 'blank', revokedAt: null, key: granted, clientVersion: null },
      { name: 'new', shown: 'new', revokedAt: null, key: granted, clientVersion: '0.43.0' },
      { name: 'dev', shown: 'dev', revokedAt: null, key: granted, clientVersion: '0.43.0-dev' },
      { name: 'gone', shown: 'gone', revokedAt: '2026-11-01T00:00:00.000Z', key: granted, clientVersion: '0.40.0' },
      { name: 'shared', shown: 'shared', revokedAt: null, key: null, clientVersion: '0.40.0' },
    ];
    renderSection();
    expect(
      await screen.findByText(
        /These machines run a CLI older than 0\.43\.0, which cannot take the new key and stays stopped after the rotation: old, blank\. Run board self-update on them first\./,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/stop after the rotation: shared\. Enrol them first\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rotate data key' })).toBeInTheDocument();
  });

  it('shows no machine alert when every machine has its own key', async () => {
    board.machines = [
      { name: 'wrath', shown: 'wrath', revokedAt: null, key: { state: 'granted' }, clientVersion: '0.43.0' },
    ];
    renderSection();
    await screen.findByLabelText('Current passphrase');
    expect(screen.queryByText(/run on the shared data key/)).not.toBeInTheDocument();
    expect(screen.queryByText(/older than 0\.43\.0/)).not.toBeInTheDocument();
  });

  it('begins only after the confirmation, with the key this browser holds, and hands the session to the gate', async () => {
    begin.mockResolvedValue(session);
    renderSection();
    await fillAndRotate();
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Nothing can run until it finishes.')).toBeInTheDocument();
    expect(begin).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Rotate' }));
    await waitFor(() => expect(adopt).toHaveBeenCalledWith(session));
    expect(begin.mock.calls[0]?.[1]).toMatchObject({
      stored: { keyId: held.keyId },
      currentPassphrase: CURRENT,
      newPassphrase: NEXT,
    });
  });

  it('names the runs that block a rotation as links, and starts nothing', async () => {
    begin.mockRejectedValue(
      new TRPCClientError('Tasks are still running: ab-1, ab-2. Wait for them to finish, then rotate.'),
    );
    renderSection();
    await fillAndRotate();
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Rotate' }));
    expect(await screen.findByText(/Wait for these runs to end:/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'ab-1' })).toHaveAttribute('href', '/t/ab-1');
    expect(screen.getByRole('link', { name: 'ab-2' })).toHaveAttribute('href', '/t/ab-2');
    expect(adopt).not.toHaveBeenCalled();
  });

  it('shows a wrong current passphrase under the button', async () => {
    begin.mockRejectedValue(new KeyError('Wrong passphrase or recovery key.'));
    renderSection();
    await fillAndRotate();
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Rotate' }));
    expect(await screen.findByText('Wrong passphrase or recovery key.')).toBeInTheDocument();
    expect(adopt).not.toHaveBeenCalled();
  });
});
