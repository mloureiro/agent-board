import { SEALED_ROW_COLUMNS } from '@agent-board/shared';
import { describe, expect, it } from 'vitest';
import { ACCOUNT_TABLES } from './account';
import { ROTATION_SEALED_PROPERTIES, ROTATION_TABLES } from './keyRotation';

describe('the tables a rotation re-seals', () => {
  it('are exactly the tables with a sealed column', () => {
    expect([...ROTATION_TABLES]).toEqual(ACCOUNT_TABLES.filter((table) => SEALED_ROW_COLUMNS[table].length > 0));
  });

  it.each(ROTATION_TABLES)('%s: replaces every sealed column the export re-seals, and no other', (table) => {
    expect([...(ROTATION_SEALED_PROPERTIES[table] ?? [])].sort()).toEqual([...SEALED_ROW_COLUMNS[table]].sort());
  });
});
