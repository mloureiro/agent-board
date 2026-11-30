import {
  isMachineGrant,
  isMachinePublicKey,
  isSafeMachineName,
  isSafeTaskId,
  MAX_INT32,
  type Field,
  type KeySlot,
} from '@agent-board/shared';
import { and, eq, getTableColumns, isNotNull, or, sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import type { DbOrTx } from '../db/client';
import {
  appUsers,
  linkRules,
  machines,
  notes,
  schedules,
  sharedAgents,
  taskPrs,
  tasks,
  titleRules,
  transcriptEvents,
  type StoredRotation,
} from '../db/schema';
import { sealed } from '../trpc/inputs';
import { ACCOUNT_TABLES, type AccountTable } from './account';
import { TRANSCRIPT_RUN_ID } from './accountRows';
import { AppError } from './errors';

interface ResealSpec {
  table: PgTable;
  key: Record<string, z.ZodType<string | number>>;
  sealed: Record<string, Field>;
}

const taskId = z.string().refine(isSafeTaskId, 'not an id');
const version = z.number().int().min(1).max(MAX_INT32);

export type RotationTable = Exclude<AccountTable, 'transcript_run'>;

const RESEAL: Record<RotationTable, ResealSpec> = {
  task: {
    table: tasks,
    key: { id: taskId },
    sealed: {
      title: 'title',
      input: 'input',
      workdir: 'workdir',
      homeWorkdir: 'workdir',
      agent: 'agent',
      icon: 'icon',
      labels: 'labels',
      watches: 'watches',
    },
  },
  schedule: {
    table: schedules,
    key: { id: taskId },
    sealed: { title: 'title', input: 'input', workdir: 'workdir', agent: 'agent', icon: 'icon', labels: 'labels' },
  },
  note: {
    table: notes,
    key: { id: taskId },
    sealed: {
      body: 'note.body',
      preview: 'note.preview',
      suggestion: 'note.suggestion',
      questions: 'note.questions',
      answers: 'note.answers',
    },
  },
  task_pr: { table: taskPrs, key: { id: taskId }, sealed: { pr: 'pr' } },
  machine: {
    table: machines,
    key: { name: z.string().refine(isSafeMachineName, 'not a safe machine name') },
    sealed: {
      dirs: 'machine.dirs',
      catalog: 'machine.catalog',
      usage: 'machine.usage',
      feeds: 'machine.feeds',
      keyRecord: 'machine.key',
    },
  },
  shared_agents: { table: sharedAgents, key: { version }, sealed: { document: 'agents.shared' } },
  link_rules: { table: linkRules, key: { version }, sealed: { document: 'links' } },
  title_rules: { table: titleRules, key: { version }, sealed: { document: 'titles' } },
  transcript_event: {
    table: transcriptEvents,
    key: {
      runId: z.string().regex(TRANSCRIPT_RUN_ID, 'not a run id'),
      seq: z.number().int().min(0).max(MAX_INT32),
    },
    sealed: { data: 'tr.data', output: 'tr.output' },
  },
};

export const ROTATION_TABLES = ACCOUNT_TABLES.filter((table): table is RotationTable => table !== 'transcript_run');

export const ROTATION_SEALED_PROPERTIES: Record<string, string[]> = Object.fromEntries(
  Object.entries(RESEAL).map(([table, spec]) => [table, Object.keys(spec.sealed)]),
);

const MAX_BATCH_ROWS = 1000;

function rowSchema(spec: ResealSpec) {
  return z.strictObject({
    ...spec.key,
    ...Object.fromEntries(
      Object.entries(spec.sealed).map(([property, field]) => [property, sealed(field, property).optional()]),
    ),
  });
}

/** Whether a rotation is open, holding the user's row so that a rotation cannot begin between this read and the caller's write. */
export async function rotationOpen(db: DbOrTx, lock: 'share' | 'update'): Promise<boolean> {
  const [row] = await db
    .select({ open: sql<boolean>`${appUsers.rotation} is not null` })
    .from(appUsers)
    .for(lock);
  return row?.open === true;
}

async function lockedRotation(db: DbOrTx, newKeyId: string): Promise<StoredRotation> {
  const [row] = await db.select({ rotation: appUsers.rotation }).from(appUsers).for('update');
  if (row?.rotation == null) throw new AppError('CONFLICT', 'No key rotation is open');
  if (row.rotation.newKeyId !== newKeyId) throw new AppError('CONFLICT', 'The open rotation moves to another key');
  return row.rotation;
}

const MAX_NAMED_TASKS = 10;

export async function beginRotation(
  db: DbOrTx,
  input: { keyId: string; newKeyId: string; slots: KeySlot[]; index: string },
): Promise<void> {
  if (input.newKeyId === input.keyId) throw new AppError('BAD_REQUEST', 'The new key must differ from the current one');
  const opened = await db
    .update(appUsers)
    .set({
      rotation: {
        newKeyId: input.newKeyId,
        slots: input.slots,
        index: input.index,
        startedAt: new Date().toISOString(),
        cursor: null,
        done: [],
      },
    })
    .where(and(eq(appUsers.keyId, input.keyId), sql`${appUsers.rotation} is null`))
    .returning({ keyId: appUsers.keyId });
  if (opened.length === 0) {
    const [row] = await db.select({ keyId: appUsers.keyId, rotation: appUsers.rotation }).from(appUsers);
    if (row?.keyId == null) throw new AppError('CONFLICT', 'Encryption is not set up yet');
    if (row.rotation !== null) throw new AppError('CONFLICT', 'A key rotation is already open');
    throw new AppError('CONFLICT', 'The key id does not match this user’s key');
  }
  const running = await db
    .select({ id: tasks.id })
    .from(tasks)
    .where(eq(tasks.status, 'running'))
    .orderBy(tasks.id)
    .limit(MAX_NAMED_TASKS + 1);
  if (running.length > 0) {
    const named = running.slice(0, MAX_NAMED_TASKS).map(({ id }) => id);
    throw new AppError(
      'CONFLICT',
      `Tasks are still running: ${named.join(', ')}${running.length > MAX_NAMED_TASKS ? ' and more' : ''}. Wait for them to finish, then rotate.`,
    );
  }
}

export async function applyRotation(
  db: DbOrTx,
  { newKeyId, table, rows, cursor }: { newKeyId: string; table: RotationTable; rows: unknown[]; cursor: string | null },
): Promise<{ updated: number; skipped: number }> {
  const rotation = await lockedRotation(db, newKeyId);
  const spec = RESEAL[table];
  const parsed = z.array(rowSchema(spec)).max(MAX_BATCH_ROWS).safeParse(rows);
  if (!parsed.success)
    throw new AppError('BAD_REQUEST', parsed.error.issues[0]?.message ?? 'The rows are not well formed');
  const columns = getTableColumns(spec.table);
  let updated = 0;
  for (const row of parsed.data) {
    const values: Record<string, string> = {};
    for (const property of Object.keys(spec.sealed)) {
      const value: unknown = row[property];
      if (typeof value === 'string') values[property] = value;
    }
    if (Object.keys(values).length === 0) continue;
    const where = and(
      ...Object.keys(spec.key).map((property) => {
        const column = columns[property];
        if (column === undefined) throw new Error(`${table} has no ${property} column`);
        return eq(column, row[property]);
      }),
    );
    const changed = await db.update(spec.table).set(values).where(where).returning();
    updated += changed.length;
  }
  if (!rotation.done.includes(table))
    await db.update(appUsers).set({
      rotation:
        cursor === null
          ? { ...rotation, done: [...rotation.done, table], cursor: null }
          : { ...rotation, cursor: { table, after: cursor } },
    });
  return { updated, skipped: parsed.data.length - updated };
}

export interface RotationGrant {
  name: string;
  publicKey: string;
  grant: string;
}

export const rotationGrant = z.object({
  name: z.string().refine(isSafeMachineName, 'not a safe machine name'),
  publicKey: z.string().refine(isMachinePublicKey, 'not a machine public key'),
  grant: z.string().refine(isMachineGrant, 'not a machine key grant'),
});

export async function commitRotation(
  db: DbOrTx,
  { newKeyId, grants }: { newKeyId: string; grants: RotationGrant[] },
): Promise<void> {
  const rotation = await lockedRotation(db, newKeyId);
  const missing = ROTATION_TABLES.filter((table) => !rotation.done.includes(table));
  if (missing.length > 0) throw new AppError('CONFLICT', `Not every table is re-sealed yet: ${missing.join(', ')}`);
  const [current] = await db.select({ keyId: appUsers.keyId }).from(appUsers);
  await db.update(appUsers).set({
    keyId: newKeyId,
    keySlots: rotation.slots,
    keyIndex: rotation.index,
    previousKeyId: current?.keyId ?? null,
    rotation: null,
  });
  const holders = await db
    .select({
      name: machines.name,
      keyPublic: machines.keyPublic,
      keyState: machines.keyState,
      keyGrant: machines.keyGrant,
    })
    .from(machines)
    .where(or(eq(machines.keyState, 'granted'), isNotNull(machines.keyGrant)));
  for (const { name, keyPublic, keyState } of holders) {
    const grant =
      keyState === 'granted' ? grants.find((given) => given.name === name && given.publicKey === keyPublic) : undefined;
    await db
      .update(machines)
      .set(
        grant === undefined
          ? {
              keyState: keyState === 'granted' ? 'pending' : keyState,
              keyGrant: null,
              keyRecord: null,
              keyGrantedKeyId: null,
            }
          : { keyGrant: grant.grant, keyGrantedKeyId: newKeyId },
      )
      .where(eq(machines.name, name));
  }
}

export async function abortRotation(db: DbOrTx, { newKeyId }: { newKeyId: string }): Promise<void> {
  const rotation = await lockedRotation(db, newKeyId);
  if (rotation.done.length > 0 || rotation.cursor !== null)
    throw new AppError('CONFLICT', 'Rows were already re-sealed; the rotation can only be finished');
  await db.update(appUsers).set({ rotation: null });
}
