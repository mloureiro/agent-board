import {
  CryptoError,
  machineKeyRecordBinding,
  machineKeyRecordJson,
  wrapForMachine,
  type Keys,
} from '@agent-board/shared';
import { KeyError, sealerFor } from '@agent-board/shared/ui';

export interface MachineKeyGrant {
  grant: string;
  record: string;
  keyId: string;
}

export async function sealMachineKeyGrant(options: {
  keys: Keys;
  dataKey: Uint8Array;
  machine: string;
  publicKey: string;
}): Promise<MachineKeyGrant> {
  const { keys, dataKey, machine, publicKey } = options;
  try {
    const grant = await wrapForMachine({ owner: keys.owner, machine, keyId: keys.keyId, dataKey, publicKey });
    const record = await sealerFor(keys)(machineKeyRecordBinding(machine), machineKeyRecordJson(publicKey));
    return { grant, record, keyId: keys.keyId };
  } catch (error) {
    if (error instanceof CryptoError) throw new KeyError(`This machine's key cannot be approved: ${error.message}.`);
    throw error;
  }
}
