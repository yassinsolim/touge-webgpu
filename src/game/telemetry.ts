import { DEG } from '../math';
import type { Vehicle } from '../physics/vehicle';

/**
 * Columns of the exported file. apex-telemetry-web reads them by name: metres, seconds,
 * km/h, percent, degrees with right positive, and a map with x to the right and y up.
 */
export const TELEMETRY_COLUMNS = ['distance', 'time', 'speed', 'throttle', 'brake', 'steer', 'gear', 'rpm', 'x', 'y'] as const;

export type TelemetryRow = [
  distance: number, time: number, speed: number, throttle: number, brake: number, steer: number, gear: number, rpm: number, x: number, y: number,
];

const INTERVAL = 1 / 25;
const MAX_ROWS = 25 * 60 * 15;
/** Distance has to increase from row to row, so time spent standing or reversing leaves no rows. */
const MIN_ADVANCE = 0.02;

export class TelemetryRecorder {
  rows: TelemetryRow[] = [];
  private next = 0;

  reset(): void {
    this.rows = [];
    this.next = 0;
  }

  /** Call every step with the time and distance since the start of the lap. */
  record(time: number, distance: number, car: Vehicle): void {
    if (time < this.next - 1e-9 || this.rows.length >= MAX_ROWS) return;
    this.next += INTERVAL;
    const last = this.rows.at(-1);
    if (distance < 0 || (last && distance - last[0] < MIN_ADVANCE)) return;
    this.rows.push([
      distance, time, car.speed * 3.6, car.throttle * 100, car.brake * 100, -car.steerAngle * DEG, car.gear, car.rpm,
      // The game's x axis points left when z points up the page.
      -car.x, car.z,
    ]);
  }
}

const DIGITS = [2, 3, 2, 1, 1, 2, 0, 0, 2, 2] as const;

export function telemetryCsv(rows: readonly TelemetryRow[]): string {
  const lines = rows.map((r) => r.map((v, i) => String(Number(v.toFixed(DIGITS[i])) + 0)).join(','));
  return `${[TELEMETRY_COLUMNS.join(','), ...lines].join('\n')}\n`;
}
