// The awake window: 10am to 10pm Eastern, every day. The stock market's Conversation Terminator counts silence in it, and
// the warden counts its hot windows, patrols, and tip expiries in it, so a night's sleep never runs out a clock.
//
// No runtime imports (Node scripts load this file directly), so the Eastern clock comes in as an argument: pass
// EASTERN_CLOCK from eastern-time.ts. Times are epoch seconds. Each Eastern day's window is converted on its own, so the
// window stays at 10am-10pm wall-clock time across DST changes.

export const AWAKE_WINDOW = { START_HOUR_ET: 10, END_HOUR_ET: 22 } as const;

// What the window needs from Eastern time: EASTERN_CLOCK in eastern-time.ts.
export interface EasternClock {
  parts(date: Date): { year: number; month: number; day: number; hour: number };
  toUtc(year: number, month: number, day: number, hour: number): Date;
}

export interface AwakeWindow {
  isAwake(sec: number): boolean; // inside 10am-10pm ET
  hoursBetween(startSec: number, endSec: number): number; // awake hours in [start, end), 0 if end <= start
  deadline(startSec: number, awakeHours: number): number; // the first moment awakeHours of awake time have passed after startSec
}

export function awakeWindow(clock: EasternClock): AwakeWindow {
  // One Eastern day's window, in epoch seconds. Days past the end of a month roll over the way Date.UTC does.
  const windowOf = (year: number, month: number, day: number): { start: number; end: number } => ({
    start: clock.toUtc(year, month, day, AWAKE_WINDOW.START_HOUR_ET).getTime() / 1000,
    end: clock.toUtc(year, month, day, AWAKE_WINDOW.END_HOUR_ET).getTime() / 1000,
  });

  return {
    isAwake(sec) {
      const { hour } = clock.parts(new Date(sec * 1000));
      return hour >= AWAKE_WINDOW.START_HOUR_ET && hour < AWAKE_WINDOW.END_HOUR_ET;
    },

    // Sums only the portion of [startSec, endSec) that falls inside some day's window, walking one Eastern calendar day at
    // a time. Windows never overlap each other, so no interval can be double-counted.
    hoursBetween(startSec, endSec) {
      if (endSec <= startSec) {
        return 0;
      }

      const start = clock.parts(new Date(startSec * 1000));

      let total = 0;
      for (let day = start.day; ; day++) {
        const window = windowOf(start.year, start.month, day);
        if (window.start >= endSec) {
          break;
        }
        const overlapStart = Math.max(startSec, window.start);
        const overlapEnd = Math.min(endSec, window.end);
        if (overlapEnd > overlapStart) {
          total += overlapEnd - overlapStart;
        }
      }

      return total / (60 * 60);
    },

    // Walks forward one Eastern day at a time, spending each window's awake time until awakeHours is used up. A start
    // outside the window counts from the next window's start: deadline(9pm, 8) is 5pm the next day, deadline(2am, 8) is
    // 6pm the same day. Zero hours is startSec itself.
    deadline(startSec, awakeHours) {
      if (!Number.isFinite(awakeHours)) {
        throw new RangeError(`awake hours must be finite, got ${awakeHours}`);
      }
      if (awakeHours <= 0) {
        return startSec;
      }

      const start = clock.parts(new Date(startSec * 1000));

      let remaining = awakeHours * 60 * 60;
      for (let day = start.day; ; day++) {
        const window = windowOf(start.year, start.month, day);
        const from = Math.max(startSec, window.start);
        if (from >= window.end) {
          continue;
        }
        const available = window.end - from;
        if (remaining <= available) {
          return from + remaining;
        }
        remaining -= available;
      }
    },
  };
}
