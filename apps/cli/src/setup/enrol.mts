import { requireFeature } from '../backend/backend.mts';
import type { ServerIdentity } from '../backend/contract-check.mts';
import type { KeyTransport } from '../backend/machine-key.mts';
import type { BoardAccess } from '../backend/web-config.mts';

export interface EnrolDeps {
  access: BoardAccess;
  transport: KeyTransport;
  verify: (access: BoardAccess) => Promise<ServerIdentity>;
  print: (line: string) => void;
  wait: boolean;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

export type EnrolOutcome = 'granted' | 'pending' | 'rejected';

export const ENROL_POLL_MS = 3_000;
export const ENROL_LIMIT_MS = 10 * 60 * 1000;

export const rejectedMessage = (fingerprint: string): string =>
  `the board refused ${fingerprint}: run "board key enrol --force" to ask with a new key`;

export async function requestKey(
  deps: EnrolDeps,
  key: { publicKey: string; fingerprint: string },
): Promise<EnrolOutcome> {
  const { access, transport, print } = deps;
  requireFeature((await deps.verify(access)).features, 'machine.key-grant');
  const asked = await transport.request(access, key.publicKey);
  print(`this machine's key: ${key.fingerprint}`);
  if (asked === 'granted') {
    print('the board has approved it already');
    return 'granted';
  }
  if (asked === 'rejected') {
    print(rejectedMessage(key.fingerprint));
    return 'rejected';
  }
  print(`Approve it in Settings › Machines on ${access.url}: its fingerprint must read ${key.fingerprint}`);
  if (!deps.wait) {
    print('not waiting for the approval: "board doctor" shows where it stands');
    return 'pending';
  }
  print('waiting for the approval (Ctrl-C leaves it pending; "board doctor" shows where it stands)');
  const startedAt = deps.now();
  while (deps.now() - startedAt < ENROL_LIMIT_MS) {
    await deps.sleep(ENROL_POLL_MS);
    const { state } = await transport.state(access);
    if (state === 'granted') {
      print('approved: this machine has its own key now');
      return 'granted';
    }
    if (state === 'rejected') {
      print(rejectedMessage(key.fingerprint));
      return 'rejected';
    }
  }
  print('still waiting after 10 minutes; it stays pending, and "board doctor" shows when it is approved');
  return 'pending';
}
