import { MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MachineFingerprint } from './MachineKey';

vi.mock('../../lib/useMachineFingerprint', () => ({
  useMachineFingerprint: () => ({ isError: false, data: '879N-F7RK-3QMH-BRZX' }),
}));

describe('MachineFingerprint', () => {
  it.each([false, true])('keeps the fingerprint on one line when large is %s', (large) => {
    render(
      <MantineProvider>
        <MachineFingerprint publicKey="key" large={large} />
      </MantineProvider>,
    );
    expect(screen.getByText('879N-F7RK-3QMH-BRZX')).toHaveStyle({ whiteSpace: 'nowrap' });
  });
});
