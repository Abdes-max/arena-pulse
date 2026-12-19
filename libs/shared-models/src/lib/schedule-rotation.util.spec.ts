import { scheduleRotationGapMs } from './schedule-rotation.util';

const slot = (start: string, end: string) => ({
  startTime: `2026-12-20T${start}:00.000Z`,
  endTime: `2026-12-20T${end}:00.000Z`,
});
const min = 60_000;

describe('scheduleRotationGapMs', () => {
  it('finds the pause between matches, ignoring a break between phases', () => {
    const columns = [
      [slot('12:00', '12:20'), slot('12:25', '12:45'), slot('14:00', '14:20')],
      [slot('12:00', '12:20'), slot('12:25', '12:45')],
    ];
    expect(scheduleRotationGapMs(columns, 20 * min)).toBe(5 * min);
  });

  it('is 0 when matches follow each other without a pause', () => {
    expect(
      scheduleRotationGapMs([[slot('09:00', '09:30'), slot('09:30', '10:00')]], 30 * min),
    ).toBe(0);
  });
});
