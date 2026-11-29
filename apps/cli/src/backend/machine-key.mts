import { ContractError, isRecord, MACHINE_KEY_STATES, parseWireKeyState } from '@agent-board/shared';
import type { MachineKeyState, WireKeyState } from '@agent-board/shared';
import { asBackendError, callServer } from './backend.mts';
import type { Fetch } from './backend.mts';
import type { BoardAccess } from './web-config.mts';

export interface KeyTransport {
  state: (access: BoardAccess) => Promise<WireKeyState>;
  request: (access: BoardAccess, publicKey: string) => Promise<MachineKeyState>;
}

function parseRequestAnswer(value: unknown): MachineKeyState {
  const state = isRecord(value) ? value['state'] : undefined;
  const known = MACHINE_KEY_STATES.find((candidate) => candidate === state);
  if (known === undefined) throw new ContractError('keyRequest.state is not a key state');
  return known;
}

export function webKeyTransport(fetcher?: Fetch, timeoutMs?: number): KeyTransport {
  return {
    state: async (access) => {
      const answer = await callServer(access, 'get-key', {}, fetcher, timeoutMs);
      try {
        return parseWireKeyState(answer);
      } catch (error) {
        throw asBackendError('get-key', error);
      }
    },
    request: async (access, publicKey) => {
      const answer = await callServer(access, 'request-key', { body: { publicKey } }, fetcher, timeoutMs);
      try {
        return parseRequestAnswer(answer);
      } catch (error) {
        throw asBackendError('request-key', error);
      }
    },
  };
}
