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

/**
 * Wraps the data key to the machine's public key and seals the record that names that key, both in this browser. A public
 * key that is not a point on the curve is refused as a KeyError, which the approval shows in its dialog.
 */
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
