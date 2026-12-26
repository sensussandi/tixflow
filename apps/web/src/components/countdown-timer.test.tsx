import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CountdownTimer } from './countdown-timer';

describe('CountdownTimer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('compensates for client/server clock skew when client clock is ahead of serverTime', () => {
    // Server thinks it is 12:00:00Z, expiresAt is 12:10:00Z (10 minutes left)
    // Client clock is 5 minutes ahead (12:05:00Z)
    vi.setSystemTime(new Date('2027-01-01T12:05:00.000Z'));

    render(
      <CountdownTimer
        serverTime="2027-01-01T12:00:00.000Z"
        expiresAt="2027-01-01T12:10:00.000Z"
        onExpire={vi.fn()}
      />,
    );

    const timer = screen.getByRole('timer');
    expect(timer).toHaveTextContent('10:00');
    expect(timer).toHaveClass('tabular-nums');
    expect(timer).toHaveAttribute('data-urgent', 'false');
  });

  it('compensates for client/server clock skew when client clock is behind serverTime', () => {
    // Server thinks it is 12:08:30Z, expiresAt is 12:10:00Z (01:30 left, under 2 min urgency)
    // Client clock is 5 minutes behind (12:03:30Z)
    vi.setSystemTime(new Date('2027-01-01T12:03:30.000Z'));

    render(
      <CountdownTimer
        serverTime="2027-01-01T12:08:30.000Z"
        expiresAt="2027-01-01T12:10:00.000Z"
        onExpire={vi.fn()}
      />,
    );

    const timer = screen.getByRole('timer');
    expect(timer).toHaveTextContent('01:30');
    expect(timer).toHaveAttribute('data-urgent', 'true');
  });

  it('counts down every second and invokes onExpire once when reaching 00:00', () => {
    vi.setSystemTime(new Date('2027-01-01T12:00:00.000Z'));
    const onExpire = vi.fn();

    render(
      <CountdownTimer
        serverTime="2027-01-01T12:00:00.000Z"
        expiresAt="2027-01-01T12:00:03.000Z"
        onExpire={onExpire}
      />,
    );

    const timer = screen.getByRole('timer');
    expect(timer).toHaveTextContent('00:03');
    expect(onExpire).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(timer).toHaveTextContent('00:02');
    expect(onExpire).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(timer).toHaveTextContent('00:01');
    expect(onExpire).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(timer).toHaveTextContent('00:00');
    expect(onExpire).toHaveBeenCalledTimes(1);

    // Further ticks must not trigger onExpire again
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(timer).toHaveTextContent('00:00');
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it('immediately renders 00:00 and invokes onExpire once if already expired', () => {
    vi.setSystemTime(new Date('2027-01-01T12:00:00.000Z'));
    const onExpire = vi.fn();

    render(
      <CountdownTimer
        serverTime="2027-01-01T12:12:00.000Z"
        expiresAt="2027-01-01T12:10:00.000Z"
        onExpire={onExpire}
      />,
    );

    const timer = screen.getByRole('timer');
    expect(timer).toHaveTextContent('00:00');
    expect(timer).toHaveAttribute('data-urgent', 'true');
    expect(onExpire).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
  });
});
