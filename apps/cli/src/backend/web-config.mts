import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { decodeDataKey, decodeMachinePrivateKey, isRecord, isSafeMachineName } from '@agent-board/shared';
import { ConfigError } from '../config/config.mts';
import { loadEnvFile } from '../config/env-file.mts';

const AGENT_BOARD_TOKEN_PREFIX = 'abm_';

export const MACHINE_KEY_ENV = 'AGENT_BOARD_MACHINE_KEY';
export const DATA_KEY_ENV = 'AGENT_BOARD_DATA_KEY';

export interface BoardAccess {
  url: string;
  token: string;
}

export interface WebConfig extends BoardAccess {
  machine?: string;
  dataKey?: Uint8Array;
  machineKey?: Uint8Array;
}

// The board's URL as web.json and `board init` accept it.
export function checkBoardUrl(url: unknown): string {
  if (typeof url !== 'string' || /\s/.test(url) || !/^https?:\/\/[^/]+/.test(url))
    throw new ConfigError("web.json: url must be the board's http(s) URL");
  // Plain http only to this machine: the token must not cross a network in the clear.
  if (url.startsWith('http://') && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(url)) {
    throw new ConfigError('web.json: url must use https unless it is localhost');
  }
  return url.replace(/\/+$/, '');
}

// The board URL in the parsed content of a web.json; a ConfigError when it has none or it is not one.
export function webUrlOf(raw: unknown): string {
  return checkBoardUrl(isRecord(raw) ? raw['url'] : undefined);
}

// A machine token as the board issues them.
export function looksLikeMachineToken(token: string): boolean {
  return token.startsWith(AGENT_BOARD_TOKEN_PREFIX) && !/\s/.test(token);
}

function accessOf(raw: unknown, env: Record<string, string>): BoardAccess {
  if (!isRecord(raw)) throw new ConfigError('web.json: top level must be an object');
  const url = webUrlOf(raw);
  const token = env['AGENT_BOARD_TOKEN'];
  if (!token)
    throw new ConfigError(
      'the credentials file needs AGENT_BOARD_TOKEN (create one on the board\'s Settings page, then run "board init")',
    );
  return { url, token };
}

export function parseWebConfig(raw: unknown, env: Record<string, string>, machine?: string): WebConfig {
  const access = accessOf(raw, env);
  const encodedMachineKey = env[MACHINE_KEY_ENV];
  const encodedKey = env[DATA_KEY_ENV];
  if (!encodedMachineKey && !encodedKey)
    throw new ConfigError(
      `the credentials file needs ${MACHINE_KEY_ENV} (run "board key enrol") or ${DATA_KEY_ENV} (copy it from the board's Settings page, then run "board init")`,
    );
  let machineKey: Uint8Array | undefined;
  if (encodedMachineKey) {
    try {
      machineKey = decodeMachinePrivateKey(encodedMachineKey);
    } catch {
      throw new ConfigError(
        `${MACHINE_KEY_ENV} is not a machine key (abp1_ and more characters): run "board key enrol --force" to make a new one`,
      );
    }
  }
  let dataKey: Uint8Array | undefined;
  if (encodedKey) {
    try {
      dataKey = decodeDataKey(encodedKey);
    } catch {
      throw new ConfigError(
        "AGENT_BOARD_DATA_KEY is not a data key (abk1_ and 43 more characters): copy it again from the board's Settings page",
      );
    }
  }
  return {
    ...access,
    ...(machine === undefined ? {} : { machine }),
    ...(dataKey === undefined ? {} : { dataKey }),
    ...(machineKey === undefined ? {} : { machineKey }),
  };
}

function machineNameIn(configDir: string): string | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(configDir, 'config.json'), 'utf8'));
  } catch {
    raw = {};
  }
  const named = isRecord(raw) ? raw['machine'] : undefined;
  const name = named ?? hostname().split('.')[0];
  return typeof name === 'string' && isSafeMachineName(name) ? name : undefined;
}

function readWebJson(configDir: string): unknown {
  const path = join(configDir, 'web.json');
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new ConfigError(
      error instanceof SyntaxError
        ? `web.json is not valid JSON: ${path}`
        : `web.json missing: ${path} (run "board init")`,
    );
  }
}

export function loadBoardAccess(configDir: string): BoardAccess {
  return accessOf(readWebJson(configDir), loadEnvFile(join(configDir, 'env')));
}

export function loadWebConfig(configDir: string): WebConfig {
  return parseWebConfig(readWebJson(configDir), loadEnvFile(join(configDir, 'env')), machineNameIn(configDir));
}
