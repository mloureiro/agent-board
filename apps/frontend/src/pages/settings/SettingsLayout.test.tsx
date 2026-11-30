import {
  decodeDataKey,
  deriveKeys,
  generateMachineKey,
  machineKeyFingerprint,
  machineKeyRecordBinding,
  machineUsageBinding,
  parseMachineKeyRecord,
  toBase64Url,
  unwrapForMachine,
  type KeySetup,
  type Keys,
  type MachineKey,
} from '@agent-board/shared';
import { TRPCClientError } from '@trpc/client';
import { MantineProvider } from '@mantine/core';
import { ModalsProvider } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Navigate, Route, Routes } from 'react-router-dom';
import { SESSION_MARKER_KEY } from '../../lib/session';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountDeletedProvider } from '../../components/AccountDeletedProvider';
import { KeyProvider } from '../../crypto/KeyProvider';
import { createKeySetup } from '../../crypto/unlocker';
import { AccountSettings } from './AccountSettings';
import { EncryptionSettings } from './EncryptionSettings';
import { MachinesSettings } from './MachinesSettings';
import { NotificationsSettings } from './NotificationsSettings';
import { SettingsLayout } from './SettingsLayout';
import { openAs, sealerFor } from '@agent-board/shared/ui';
import { openMachines } from '@agent-board/shared/ui';

const TITLE = { field: 'title', context: 'task:abc' } as const;

const revoke = vi.hoisted(() => vi.fn(async (_: unknown) => null));
const issue = vi.hoisted(() => vi.fn(async (_: unknown) => ({ token: 'abm_secret-token' })));
const grantKey = vi.hoisted(() => vi.fn(async (_: unknown) => null));
const rejectKey = vi.hoisted(() => vi.fn(async (_: unknown) => null));
const listed = vi.hoisted(() => ({ count: 0 }));
interface MachineRow {
  key?: {
    state: 'pending' | 'granted' | 'rejected';
    publicKey: string;
    requestedAt: string;
    record: string | null;
  } | null;
  name: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
  clientVersion?: string | null;
  clientStatus?: 'current' | 'outdated' | 'incompatible' | 'unknown';
  usage?: string | null;
  usageUpdatedAt?: string | null;
}
const machines = vi.hoisted(() => ({ current: [] as MachineRow[], failure: null as Error | null }));
const stored = vi.hoisted(() => ({ current: null as unknown }));
const authConfig = vi.hoisted(() => ({
  current: { login: false } as { login: false } | { login: true; passkeys: boolean },
}));
const revision = vi.hoisted(() => ({ current: null as string | null }));
const logout = vi.hoisted(() => vi.fn(async () => undefined));
const lock = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock('../../lib/trpc', () => ({
  errorMessage: String,
  useRawTRPC: () => ({
    account: {
      summary: {
        queryOptions: () => ({
          queryKey: ['account', 'summary'],
          queryFn: async () => ({
            tasks: 1,
            schedules: 0,
            notes: 0,
            taskPrs: 0,
            machines: 0,
            sharedAgents: 0,
            linkRules: 0,
            transcriptRuns: 0,
            transcriptEvents: 0,
            running: 0,
          }),
        }),
      },
    },
  }),
  useRawTRPCClient: () => ({ auth: { logout: { mutate: logout } } }),
  useTRPC: () => ({
    auth: {
      config: { queryOptions: () => ({ queryKey: ['auth.config'], queryFn: async () => authConfig.current }) },
    },
    passkeys: {
      list: { queryOptions: () => ({ queryKey: ['passkeys'], queryFn: async () => [] }) },
      registerOptions: { mutationOptions: () => ({ mutationFn: async () => null }) },
      register: { mutationOptions: () => ({ mutationFn: async () => null }) },
      rename: { mutationOptions: () => ({ mutationFn: async () => null }) },
      remove: { mutationOptions: () => ({ mutationFn: async () => null }) },
    },
    me: {
      queryOptions: () => ({
        queryKey: ['me'],
        queryFn: async () => ({ username: 'jascha', keyId: (stored.current as KeySetup).keyId }),
      }),
    },
    revision: { queryOptions: () => ({ queryKey: ['revision'], queryFn: async () => revision.current }) },
    keys: {
      get: { queryOptions: () => ({ queryKey: ['keys'], queryFn: async () => stored.current }) },
      replaceSlots: { mutationOptions: () => ({ mutationFn: async () => null }) },
    },
    machines: {
      list: {
        queryOptions: () => ({
          queryKey: ['machines'],
          queryFn: async () => {
            listed.count += 1;
            if (machines.failure) throw machines.failure;
            return openMachines(held, machines.current as never);
          },
        }),
      },
      advertisedCli: { queryOptions: () => ({ queryKey: ['advertisedCli'], queryFn: async () => '0.7.0' }) },
      issue: { mutationOptions: () => ({ mutationFn: issue }) },
      revoke: { mutationOptions: () => ({ mutationFn: revoke }) },
      grantKey: { mutationOptions: () => ({ mutationFn: grantKey }) },
      rejectKey: { mutationOptions: () => ({ mutationFn: rejectKey }) },
    },
    agents: {
      shared: { queryOptions: () => ({ queryKey: ['agents', 'shared'], queryFn: async () => null }) },
    },
  }),
}));

const actualTrpc = await vi.importActual<typeof import('../../lib/trpc')>('../../lib/trpc');

const PASSPHRASE = 'correct horse battery staple';
let setup: KeySetup;
let held: Keys;
let sealedByBrowser: string;

function renderPage(path = '/settings/machines') {
  render(
    <MemoryRouter initialEntries={[path]}>
      <MantineProvider>
        <ModalsProvider>
          <QueryClientProvider
            client={
              new QueryClient({
                defaultOptions: { queries: { retry: false } },
                mutationCache: actualTrpc.createClients().queryClient.getMutationCache(),
              })
            }
          >
            <AccountDeletedProvider>
              <KeyProvider keys={held} lock={lock}>
                <Routes>
                  <Route path="settings" element={<SettingsLayout />}>
                    <Route index element={<Navigate to="/settings/machines" replace />} />
                    <Route path="machines" element={<MachinesSettings />} />
                    <Route path="notifications" element={<NotificationsSettings />} />
                    <Route path="encryption" element={<EncryptionSettings />} />
                    <Route path="account" element={<AccountSettings />} />
                    <Route path="*" element={<Navigate to="/settings/machines" replace />} />
                  </Route>
                </Routes>
              </KeyProvider>
            </AccountDeletedProvider>
          </QueryClientProvider>
        </ModalsProvider>
      </MantineProvider>
    </MemoryRouter>,
  );
}

const VALUE: Record<string, string> = {
  AGENT_BOARD_TOKEN: 'abm_secret-token',
  AGENT_BOARD_DATA_KEY: 'abk1_[A-Za-z0-9_-]{43}',
};

/** The value of the line `NAME=value` shown on the page. */
const shownLine = (name: string): string | undefined =>
  (document.body.textContent ?? '').match(new RegExp(`${name}=(${VALUE[name]})`))?.[1];

beforeAll(async () => {
  const made = await createKeySetup({ owner: 'jascha', passphrase: PASSPHRASE, kdf: { m: 8192, t: 1, p: 1 } });
  setup = made.setup;
  held = made.keys;
  sealedByBrowser = await sealerFor(made.keys)(TITLE, 'sealed in the browser');
});

afterEach(() => vi.restoreAllMocks());

beforeEach(() => {
  authConfig.current = { login: false };
  revision.current = null;
  logout.mockClear();
  lock.mockClear();
  issue.mockClear();
  revoke.mockClear();
  grantKey.mockReset();
  grantKey.mockResolvedValue(null);
  rejectKey.mockClear();
  listed.count = 0;
  stored.current = setup;
  machines.failure = null;
  machines.current = [
    { name: 'laptop', lastSeenAt: null, revokedAt: null, clientVersion: '0.7.0', clientStatus: 'current' },
  ];
});

async function askFor(open: string, confirm: string, passphrase: string) {
  await userEvent.click(await screen.findByRole('button', { name: open }));
  const dialog = await screen.findByRole('dialog');
  await userEvent.type(within(dialog).getByLabelText('Passphrase', { selector: 'input' }), passphrase);
  await userEvent.click(within(dialog).getByRole('button', { name: confirm }));
}

describe('a machine whose token carries a name the browser no longer accepts', () => {
  // Names used to be any 1 to 64 characters. The token still works, so it must stay revocable.
  const odd = 'old laptop (the 2019 one) with a very long and unusual name that issue once accepted';

  it('is shown as a placeholder, never as text, and can still be revoked under its raw name', async () => {
    machines.current = [{ name: odd, lastSeenAt: null, revokedAt: null }];
    renderPage();
    expect(await screen.findByText('(invalid)')).toBeInTheDocument();
    expect(screen.queryByText(odd)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New token' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Legacy data key' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).not.toContain('old laptop');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(revoke).toHaveBeenCalled());
    expect(revoke.mock.calls[0]?.[0]).toEqual({ name: odd });
  });

  it('shows a name of the shape as it is, with every action', async () => {
    renderPage();
    expect(await screen.findByText('laptop')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New token' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revoke' })).toBeInTheDocument();
  });
});

describe('after the board rotated its key', () => {
  it('no longer offers the legacy data key', async () => {
    stored.current = { ...setup, previousKeyId: null, index: held.keyId, rotation: null };
    renderPage();
    expect(await screen.findByRole('button', { name: 'New token' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Legacy data key' })).not.toBeInTheDocument();
  });
});

describe('revoking a machine', () => {
  it('suggests rotating the data key and links to it', async () => {
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText(/If this machine may have been compromised, rotate the data key afterwards in/),
    ).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Settings › Encryption' }));
    expect(await screen.findByText('Rotate data key', { selector: 'h5' })).toBeInTheDocument();
    expect(revoke).not.toHaveBeenCalled();
  });
});

describe('a machines list that does not load', () => {
  it('shows the error, not an empty table', async () => {
    machines.failure = new Error('board is locked');
    renderPage();
    expect(await screen.findByText(/Could not load machines: .*board is locked/)).toBeInTheDocument();
    expect(screen.queryByText('laptop')).not.toBeInTheDocument();
  });
});

describe('machine enrolment', () => {
  it('shows only the token, without asking for the passphrase, and points at board init', async () => {
    renderPage();
    await userEvent.type(await screen.findByLabelText('Add a machine'), 'desktop');
    await userEvent.click(screen.getByRole('button', { name: 'Create token' }));
    await screen.findByText(/shown once/);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(issue.mock.calls[0]?.[0]).toEqual({ name: 'desktop' });
    expect(shownLine('AGENT_BOARD_TOKEN')).toBe('abm_secret-token');
    expect(shownLine('AGENT_BOARD_DATA_KEY')).toBeUndefined();
    expect(screen.getByText(/approve the fingerprint it prints here/)).toBeInTheDocument();
  });

  it('refuses a name that is not a machine name', async () => {
    renderPage();
    await userEvent.type(await screen.findByLabelText('Add a machine'), 'my laptop');
    expect(await screen.findByText(/^Use 1 to 64 characters/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create token' })).toBeDisabled();
  });

  it('shows the legacy data key, which opens what the browser sealed, after the passphrase', async () => {
    renderPage();
    await askFor('Legacy data key', 'Show data key', PASSPHRASE);
    await waitFor(() => expect(shownLine('AGENT_BOARD_DATA_KEY')).toMatch(/^abk1_/));
    expect(issue).not.toHaveBeenCalled();
    expect(shownLine('AGENT_BOARD_TOKEN')).toBeUndefined();
    const machineKeys = await deriveKeys(decodeDataKey(shownLine('AGENT_BOARD_DATA_KEY') ?? ''), 'jascha');
    expect(machineKeys.keyId).toBe(setup.keyId);
    expect(await openAs(machineKeys, TITLE, sealedByBrowser)).toBe('sealed in the browser');
  });

  it('shows no legacy data key when the passphrase is wrong', async () => {
    renderPage();
    await askFor('Legacy data key', 'Show data key', 'not the passphrase');
    expect(await screen.findByText('Wrong passphrase or recovery key.')).toBeInTheDocument();
    expect(shownLine('AGENT_BOARD_DATA_KEY')).toBeUndefined();
  });

  // The board reports the slots and key id it likes. What is shown, or re-wrapped, must be the key this browser uses.
  it('shows no data key when the slots the board serves open another key than the one in use (a second key)', async () => {
    const second = await createKeySetup({ owner: 'jascha', passphrase: PASSPHRASE, kdf: { m: 8192, t: 1, p: 1 } });
    expect(second.setup.keyId).not.toBe(setup.keyId);
    stored.current = second.setup;
    renderPage();
    await askFor('Legacy data key', 'Show data key', PASSPHRASE);
    expect(await screen.findByText(/does not match the one the board is set up with/)).toBeInTheDocument();
    expect(shownLine('AGENT_BOARD_DATA_KEY')).toBeUndefined();
  });

  it('shows the key id this browser uses, not the one the board reports', async () => {
    const second = await createKeySetup({ owner: 'jascha', passphrase: PASSPHRASE, kdf: { m: 8192, t: 1, p: 1 } });
    stored.current = second.setup;
    renderPage('/settings/encryption');
    expect(await screen.findByText(held.keyId)).toBeInTheDocument();
    expect(screen.queryByText(second.setup.keyId)).not.toBeInTheDocument();
  });
});

describe('a machine asking for its own key', () => {
  let machine: MachineKey;
  const request = (publicKey: string, state: 'pending' | 'granted' | 'rejected' = 'pending') => ({
    name: 'laptop',
    lastSeenAt: null,
    revokedAt: null,
    clientVersion: '0.42.0',
    clientStatus: 'current' as const,
    key: { state, publicKey, requestedAt: '2026-11-29T10:00:00.000Z', record: null },
  });

  beforeAll(async () => {
    machine = await generateMachineKey();
  });

  it('labels each key state, and a machine with none as running on the shared key', async () => {
    machines.current = [
      request(machine.publicKey, 'granted'),
      { ...request(machine.publicKey, 'rejected'), name: 'desktop' },
      { name: 'old', lastSeenAt: null, revokedAt: null },
    ];
    renderPage();
    expect(await screen.findByText('own key')).toBeInTheDocument();
    expect(screen.getByText('key rejected')).toBeInTheDocument();
    expect(screen.getByText('shared key')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
  });

  it('shows a pending request with the fingerprint computed from its public key', async () => {
    machines.current = [request(machine.publicKey)];
    renderPage();
    expect(await screen.findByText('waiting for key')).toBeInTheDocument();
    const fingerprint = await machineKeyFingerprint(machine.publicKey);
    expect(fingerprint).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/);
    expect(await screen.findByText(fingerprint)).toBeInTheDocument();
  });

  it('approves with a grant only that machine can open and a record that names its key', async () => {
    machines.current = [request(machine.publicKey)];
    renderPage();
    await askFor('Approve', 'Approve', PASSPHRASE);
    await waitFor(() => expect(grantKey).toHaveBeenCalledTimes(1));
    const sent = grantKey.mock.calls[0]?.[0] as {
      name: string;
      publicKey: string;
      grant: string;
      record: string;
      keyId: string;
    };
    expect(sent).toMatchObject({ name: 'laptop', publicKey: machine.publicKey, keyId: held.keyId });
    const dataKey = await unwrapForMachine({
      owner: 'jascha',
      machine: 'laptop',
      keyId: held.keyId,
      privateKey: machine.privateKey,
      grant: sent.grant,
    });
    expect((await deriveKeys(dataKey, 'jascha')).keyId).toBe(setup.keyId);
    const record = await openAs(held, machineKeyRecordBinding('laptop'), sent.record);
    expect(parseMachineKeyRecord(record ?? '')).toBe(machine.publicKey);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('shows the fingerprint to compare in the approval dialog and grants nothing for a wrong passphrase', async () => {
    machines.current = [request(machine.publicKey)];
    renderPage();
    await askFor('Approve', 'Approve', 'not the passphrase');
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Wrong passphrase or recovery key.')).toBeInTheDocument();
    expect(within(dialog).getByText(await machineKeyFingerprint(machine.publicKey))).toBeInTheDocument();
    expect(grantKey).not.toHaveBeenCalled();
  });

  it('refuses to approve a public key that is not on the curve, and keeps the dialog open', async () => {
    const offCurve = `abq1.${toBase64Url(new Uint8Array([4, ...new Array<number>(64).fill(1)]))}`;
    machines.current = [request(offCurve)];
    renderPage();
    await askFor('Approve', 'Approve', PASSPHRASE);
    expect(await screen.findByText(/cannot be approved/)).toBeInTheDocument();
    expect(grantKey).not.toHaveBeenCalled();
  });

  it('closes the dialog and reloads the list when the request changed while it was open', async () => {
    grantKey.mockRejectedValue(
      new TRPCClientError('conflict', { result: { error: { data: { code: 'CONFLICT' } } } } as never),
    );
    machines.current = [request(machine.publicKey)];
    renderPage();
    await askFor('Approve', 'Approve', PASSPHRASE);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(listed.count).toBeGreaterThan(1));
  });

  it('tells the user once, in yellow, that the request changed', async () => {
    const show = vi.spyOn(notifications, 'show').mockReturnValue('id');
    grantKey.mockRejectedValue(
      new TRPCClientError('conflict', { result: { error: { data: { code: 'CONFLICT' } } } } as never),
    );
    machines.current = [request(machine.publicKey)];
    renderPage();
    await askFor('Approve', 'Approve', PASSPHRASE);
    await waitFor(() => expect(show).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(show).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledWith({ color: 'yellow', message: 'The request changed. Check the new fingerprint.' });
  });

  it('still shows an approval that fails for another reason', async () => {
    const show = vi.spyOn(notifications, 'show').mockReturnValue('id');
    grantKey.mockRejectedValue(
      new TRPCClientError('forbidden', { result: { error: { data: { code: 'FORBIDDEN' } } } } as never),
    );
    machines.current = [request(machine.publicKey)];
    renderPage();
    await askFor('Approve', 'Approve', PASSPHRASE);
    await waitFor(() => expect(show).toHaveBeenCalledWith(expect.objectContaining({ color: 'red', title: 'Failed' })));
  });

  it('shows the key change as its own message in the dialog, which stays open, and no failure toast', async () => {
    const show = vi.spyOn(notifications, 'show').mockReturnValue('id');
    grantKey.mockRejectedValue(
      new TRPCClientError('The board’s key changed. Unlock again, then approve.', {
        result: { error: { data: { code: 'PRECONDITION_FAILED' } } },
      } as never),
    );
    machines.current = [request(machine.publicKey)];
    renderPage();
    await askFor('Approve', 'Approve', PASSPHRASE);
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('The board’s key changed. Unlock again, then approve.')).toBeInTheDocument();
    expect(show).not.toHaveBeenCalled();
  });

  it('rejects the request it shows', async () => {
    machines.current = [request(machine.publicKey)];
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(rejectKey).toHaveBeenCalledTimes(1));
    expect(rejectKey.mock.calls[0]?.[0]).toEqual({ name: 'laptop', publicKey: machine.publicKey });
  });
});

describe('what the machines list says about each CLI', () => {
  it('shows the version and whether it needs an update, is refused, or is not known', async () => {
    machines.current = [
      { name: 'a', lastSeenAt: null, revokedAt: null, clientVersion: '0.7.0', clientStatus: 'current' },
      { name: 'b', lastSeenAt: null, revokedAt: null, clientVersion: '0.5.0', clientStatus: 'outdated' },
      { name: 'c', lastSeenAt: null, revokedAt: null, clientVersion: '0.4.0', clientStatus: 'incompatible' },
      { name: 'd', lastSeenAt: null, revokedAt: null, clientVersion: null, clientStatus: 'unknown' },
    ];
    renderPage();
    expect(await screen.findByText('0.7.0')).toBeInTheDocument();
    expect(screen.getByText('0.5.0 · update available')).toBeInTheDocument();
    expect(screen.getByText('0.4.0 · incompatible — run board self-update')).toBeInTheDocument();
    expect(screen.getByText('version unknown')).toBeInTheDocument();
    expect(screen.getByText(/The newest CLI is 0\.7\.0/)).toBeInTheDocument();
  });
});

describe('what the machines list says about usage', () => {
  const minutes = (count: number) => new Date(Date.now() + count * 60_000).toISOString();
  const status = {
    limits: { fiveHour: 80, priority: 'urgent' },
    windows: {
      fiveHour: { percent: 85, resetsAt: minutes(125), seenAt: minutes(-2) },
      sevenDay: { percent: 40, resetsAt: minutes(60 * 48), seenAt: minutes(-2) },
    },
    reached: ['fiveHour'],
    held: ['t1', 't2'],
    open: [],
  };
  const row = (overrides: Partial<MachineRow>): MachineRow => ({
    name: 'laptop',
    lastSeenAt: minutes(-1),
    revokedAt: null,
    clientVersion: '0.7.0',
    clientStatus: 'current' as const,
    ...overrides,
  });
  const sealedStatus = (value: unknown) => sealerFor(held)(machineUsageBinding('laptop'), JSON.stringify(value));

  it('shows the readings, the limits and the hold with its reason, until and held count', async () => {
    machines.current = [row({ usage: await sealedStatus(status), usageUpdatedAt: minutes(-2) })];
    renderPage();
    const readings = await screen.findByText('Usage 5-hour 85% · 7-day 40%');
    expect(readings).toHaveAttribute('title', expect.stringMatching(/^5-hour resets .*; 7-day resets /));
    expect(screen.getByText('Limits 5-hour 80% · holds below urgent')).toBeInTheDocument();
    // The reset is 125 minutes away, so late in the day it falls on the next one and the time carries its date.
    expect(
      screen.getByText(
        /Holding tasks below urgent until (\d{1,2} \w{3}, )?\d{2}:\d{2}: 5-hour usage 85% \(limit 80%\) · 2 tasks held$/,
      ),
    ).toBeInTheDocument();
  });

  it('says as of when for a machine not seen for a while', async () => {
    machines.current = [row({ usage: await sealedStatus(status), usageUpdatedAt: minutes(-60) })];
    renderPage();
    expect(await screen.findByText(/2 tasks held \(as of an hour ago\)$/)).toBeInTheDocument();
  });

  it('shows no hold line when no window is reached, but still the readings', async () => {
    const quiet = { ...status, reached: [] };
    machines.current = [row({ usage: await sealedStatus(quiet), usageUpdatedAt: minutes(-2) })];
    renderPage();
    expect(await screen.findByText('Usage 5-hour 85% · 7-day 40%')).toBeInTheDocument();
    expect(screen.queryByText(/Holding tasks/)).not.toBeInTheDocument();
  });

  it('says a status that does not open is unreadable, and shows nothing for a machine that sent none', async () => {
    machines.current = [row({ usage: 'abe1.notanenvelope' }), row({ name: 'desktop', usage: null })];
    renderPage();
    expect(await screen.findAllByText('usage status unreadable')).toHaveLength(1);
    expect(screen.queryByText(/^Usage /)).not.toBeInTheDocument();
  });
});

describe('desktop notifications', () => {
  const requestPermission = vi.fn<() => Promise<NotificationPermission>>();

  const mockNotification = (permission: NotificationPermission) => {
    requestPermission.mockResolvedValue(permission);
    vi.stubGlobal('Notification', Object.assign(vi.fn(), { permission, requestPermission }));
  };

  beforeEach(() => localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());

  it('turns on after the browser grants permission, and remembers it', async () => {
    mockNotification('default');
    requestPermission.mockResolvedValue('granted');
    renderPage('/settings/notifications');
    await userEvent.click(await screen.findByRole('switch', { name: 'Notify me when a task needs me' }));
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Notify me when a task needs me' })).toBeChecked());
    expect(localStorage.getItem('agent-board.desktopNotifications')).toBe('on');
    expect(screen.getByRole('button', { name: 'Send a test' })).toBeInTheDocument();
  });

  it('stays off when the browser refuses permission', async () => {
    mockNotification('default');
    requestPermission.mockResolvedValue('denied');
    renderPage('/settings/notifications');
    await userEvent.click(await screen.findByRole('switch', { name: 'Notify me when a task needs me' }));
    expect(await screen.findByText(/blocks notifications for this site/)).toBeInTheDocument();
    expect(localStorage.getItem('agent-board.desktopNotifications')).toBeNull();
  });

  it('is disabled and says why when notifications are blocked', async () => {
    mockNotification('denied');
    renderPage('/settings/notifications');
    expect(await screen.findByRole('switch', { name: 'Notify me when a task needs me' })).toBeDisabled();
    expect(screen.getByText(/blocks notifications for this site/)).toBeInTheDocument();
  });

  it('explains that a browser without notifications needs https or localhost', async () => {
    vi.stubGlobal('Notification', undefined);
    renderPage('/settings/notifications');
    expect(await screen.findByRole('switch', { name: 'Notify me when a task needs me' })).toBeDisabled();
    expect(screen.getByText(/need https or localhost/)).toBeInTheDocument();
  });

  it('turns off without asking the browser again', async () => {
    mockNotification('granted');
    localStorage.setItem('agent-board.desktopNotifications', 'on');
    renderPage('/settings/notifications');
    await userEvent.click(await screen.findByRole('switch', { name: 'Notify me when a task needs me' }));
    await waitFor(() => expect(localStorage.getItem('agent-board.desktopNotifications')).toBeNull());
    expect(requestPermission).not.toHaveBeenCalled();
  });
});

describe('signing in and out', () => {
  beforeEach(() => localStorage.clear());

  it('offers neither passkeys nor sign out on a board without login', async () => {
    renderPage('/settings/account');
    await screen.findByRole('heading', { name: 'Export' });
    expect(screen.queryByText('Sign-in')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();
  });

  it('shows the passkeys section only when passkeys are on', async () => {
    authConfig.current = { login: true, passkeys: false };
    renderPage('/settings/account');
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    expect(screen.queryByText('Sign-in')).not.toBeInTheDocument();
  });

  it('shows the passkeys section when login and passkeys are on', async () => {
    authConfig.current = { login: true, passkeys: true };
    renderPage('/settings/account');
    expect(await screen.findByText('Sign-in')).toBeInTheDocument();
  });

  it('signs out on the board, tells the other tabs and locks the keys', async () => {
    authConfig.current = { login: true, passkeys: false };
    renderPage('/settings/account');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(lock).toHaveBeenCalled());
    expect(logout).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(localStorage.getItem(SESSION_MARKER_KEY)).not.toBeNull());
  });

  it('stays signed in and unlocked when the board could not end the session', async () => {
    authConfig.current = { login: true, passkeys: false };
    logout.mockRejectedValueOnce(new Error('502'));
    renderPage('/settings/account');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(logout).toHaveBeenCalledTimes(1));
    expect(lock).not.toHaveBeenCalled();
    expect(localStorage.getItem(SESSION_MARKER_KEY)).toBeNull();
  });
});

describe('your data', () => {
  it('offers an export that includes transcripts unless unchecked, and an import', async () => {
    renderPage('/settings/account');
    expect(screen.getByRole('checkbox', { name: /Include transcripts/ })).toBeChecked();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Download export' })).toBeEnabled());
    expect(screen.getByLabelText('Export file')).toBeInTheDocument();
  });

  it('opens the delete confirmation, which stays closed to a wrong username', async () => {
    renderPage('/settings/account');
    await userEvent.click(await screen.findByRole('button', { name: /Delete account/ }));
    expect(await screen.findByText('1 task')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete everything' })).toBeDisabled();
  });
});

describe('revision', () => {
  it('shows the server commit short, with the full one on hover, and the web build as unknown without one', async () => {
    revision.current = 'a1b2c3d4'.repeat(5);
    renderPage();
    const footer = screen.getByTestId('revision');
    await waitFor(() => expect(within(footer).getByTitle('a1b2c3d4'.repeat(5))).toHaveTextContent(/^a1b2c3d$/));
    expect(footer).toHaveTextContent('Web unknown · Server a1b2c3d');
  });

  it('says unknown for a server built without a commit', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId('revision')).toHaveTextContent('Server unknown'));
  });
});

describe('the settings subpages', () => {
  it('sends /settings to the machines subpage', async () => {
    renderPage('/settings');
    expect(await screen.findByRole('heading', { name: 'Worker machines' })).toBeInTheDocument();
  });

  it('sends an unknown subpage to the machines subpage', async () => {
    renderPage('/settings/nothing-here');
    expect(await screen.findByRole('heading', { name: 'Worker machines' })).toBeInTheDocument();
  });

  it('lists every subpage and shows the one that is clicked', async () => {
    renderPage();
    // jsdom applies Mantine's visibleFrom and hiddenFrom rules to both navs, so neither has a computed role to query by.
    const nav = screen.getAllByLabelText('Settings sections', { selector: 'nav' })[0] as HTMLElement;
    for (const name of ['Machines', 'Feeds', 'Agents', 'Notifications', 'Encryption', 'Account']) {
      expect(within(nav).getByRole('link', { hidden: true, name })).toBeInTheDocument();
    }
    await userEvent.click(within(nav).getByRole('link', { hidden: true, name: 'Encryption' }));
    expect(await screen.findByRole('heading', { name: 'Encryption' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Worker machines' })).not.toBeInTheDocument();
  });
});
