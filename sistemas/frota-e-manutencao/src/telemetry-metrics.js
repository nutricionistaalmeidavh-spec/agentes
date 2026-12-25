/** Durations from adjacent valid fixes; gaps and unknown ignition/motion remain unclassified. */
export function telemetryMetrics(points, { maxGapMs = 300000 } = {}) {
  const result = { movingMs: 0, idleMs: 0, parkedMs: 0, unknownMs: 0, sampledMs: 0 };
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i];
    const dt = Date.parse(b.fixTime) - Date.parse(a.fixTime);
    if (!Number.isFinite(dt) || dt <= 0) continue;
    result.sampledMs += dt;
    if (dt > maxGapMs || a.deviceId !== b.deviceId) {
      result.unknownMs += dt;
      continue;
    }
    if (a.speedKmh >= 3 && b.speedKmh >= 3 && a.motion !== false && b.motion !== false) result.movingMs += dt;
    else if (
      a.speedKmh < 3 &&
      b.speedKmh < 3 &&
      a.motion === false &&
      b.motion === false &&
      a.ignition === true &&
      b.ignition === true
    )
      result.idleMs += dt;
    else if (
      a.speedKmh < 3 &&
      b.speedKmh < 3 &&
      a.motion === false &&
      b.motion === false &&
      a.ignition === false &&
      b.ignition === false
    )
      result.parkedMs += dt;
    else result.unknownMs += dt;
  }
  return result;
}
