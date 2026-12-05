/**
 * 2D CAD alignment, snapping, and wall-projection utilities.
 */

const HALF_PI = Math.PI / 2;
const QUARTER_PI = Math.PI / 4;
const TWO_PI = Math.PI * 2;

/**
 * Estimates the smallest rotation angle in [-pi/4, pi/4] needed to align dominant
 * wall segments horizontally/vertically (Manhattan Auto-Straighten).
 * Runs in a single pass over segments using trig-free 4-fold algebraic identities.
 * @param {number[][][]} segments
 * @returns {number} Correction angle in radians
 */
export function computeDominantWallAngle(segments) {
  if (!segments || segments.length === 0) return 0;

  const BIN_COUNT = 180; // 90 deg / 0.5 deg
  const bins = new Float64Array(BIN_COUNT);
  const binCos = new Float64Array(BIN_COUNT);
  const binSin = new Float64Array(BIN_COUNT);
  let totalWeight = 0;

  for (let i = 0; i < segments.length; i++) {
    const [a, b] = segments[i];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const rSq = dx * dx + dy * dy;
    if (rSq < 0.0025) continue; // len < 0.05 m

    const len = Math.sqrt(rSq);
    const invRSq = 1 / rSq;

    // 4-fold complex power (dx + i*dy)^4 / |d|^4 => (cos(4*theta), sin(4*theta)) without cos/sin
    const c2 = (dx * dx - dy * dy) * invRSq;
    const s2 = (2 * dx * dy) * invRSq;
    const c4 = c2 * c2 - s2 * s2;
    const s4 = 2 * c2 * s2;

    let a4 = Math.atan2(s4, c4);
    if (a4 < 0) a4 += TWO_PI;

    const binIdx = Math.floor((a4 / TWO_PI) * BIN_COUNT) % BIN_COUNT;
    bins[binIdx] += len;
    binCos[binIdx] += len * c4;
    binSin[binIdx] += len * s4;
    totalWeight += len;
  }

  if (totalWeight === 0) return 0;

  let bestBin = 0;
  let bestScore = -1;
  for (let i = 0; i < BIN_COUNT; i++) {
    let score = 0;
    for (let offset = -2; offset <= 2; offset++) {
      score += bins[(i + offset + BIN_COUNT) % BIN_COUNT];
    }
    if (score > bestScore) {
      bestScore = score;
      bestBin = i;
    }
  }

  // O(1) sub-bin continuous refinement over ±3 deg (±6 bins) around peak
  let sumCos = 0;
  let sumSin = 0;
  for (let offset = -6; offset <= 6; offset++) {
    const idx = (bestBin + offset + BIN_COUNT) % BIN_COUNT;
    sumCos += binCos[idx];
    sumSin += binSin[idx];
  }

  const peakCenterAngle = ((bestBin + 0.5) / BIN_COUNT) * HALF_PI;
  const refinedAngle = (sumCos !== 0 || sumSin !== 0)
    ? Math.atan2(sumSin, sumCos) * 0.25
    : peakCenterAngle;

  let correction = -refinedAngle;
  if (correction < -QUARTER_PI) correction += HALF_PI;
  if (correction > QUARTER_PI) correction -= HALF_PI;
  return correction;
}

/**
 * Finds the nearest snap target (wall endpoint -> wall midpoint -> grid intersection).
 * @param {number[]} point
 * @param {number[][][]} segments
 * @param {{ snapRadius?: number, snapToEndpoints?: boolean, snapToMidpoints?: boolean, snapToGrid?: boolean, gridSize?: number }} [options]
 * @returns {{ point: [number, number], kind: 'endpoint'|'midpoint'|'grid', dist: number } | null}
 */
export function findNearestSnapPoint(point, segments = [], options = {}) {
  const {
    snapRadius = 0.25,
    snapToEndpoints = true,
    snapToMidpoints = true,
    snapToGrid = true,
    gridSize = 0.5,
  } = options;

  const px = point[0];
  const py = point[1];

  let bestEpX = 0;
  let bestEpY = 0;
  let hasEndpoint = false;
  let bestEndpointDistSq = snapRadius * snapRadius;

  let bestMpX = 0;
  let bestMpY = 0;
  let hasMidpoint = false;
  const midRadius = snapRadius * 0.75;
  let bestMidpointDistSq = midRadius * midRadius;

  if (segments && segments.length > 0 && (snapToEndpoints || snapToMidpoints)) {
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const a = seg[0];
      const b = seg[1];

      if (snapToEndpoints) {
        let dx = px - a[0];
        let dy = py - a[1];
        let dSq = dx * dx + dy * dy;
        if (dSq <= bestEndpointDistSq) {
          bestEndpointDistSq = dSq;
          bestEpX = a[0];
          bestEpY = a[1];
          hasEndpoint = true;
        }
        dx = px - b[0];
        dy = py - b[1];
        dSq = dx * dx + dy * dy;
        if (dSq <= bestEndpointDistSq) {
          bestEndpointDistSq = dSq;
          bestEpX = b[0];
          bestEpY = b[1];
          hasEndpoint = true;
        }
      }

      if (snapToMidpoints && !hasEndpoint) {
        const mx = (a[0] + b[0]) * 0.5;
        const my = (a[1] + b[1]) * 0.5;
        const dx = px - mx;
        const dy = py - my;
        const dSq = dx * dx + dy * dy;
        if (dSq <= bestMidpointDistSq) {
          bestMidpointDistSq = dSq;
          bestMpX = mx;
          bestMpY = my;
          hasMidpoint = true;
        }
      }
    }
  }

  if (hasEndpoint) {
    return { point: [bestEpX, bestEpY], kind: 'endpoint', dist: Math.sqrt(bestEndpointDistSq) };
  }
  if (hasMidpoint) {
    return { point: [bestMpX, bestMpY], kind: 'midpoint', dist: Math.sqrt(bestMidpointDistSq) };
  }

  if (snapToGrid && gridSize > 0) {
    const gx = Math.round(px / gridSize) * gridSize;
    const gy = Math.round(py / gridSize) * gridSize;
    const dx = px - gx;
    const dy = py - gy;
    const gridRadius = snapRadius * 0.5;
    const dSq = dx * dx + dy * dy;
    if (dSq <= gridRadius * gridRadius) {
      return { point: [gx, gy], kind: 'grid', dist: Math.sqrt(dSq) };
    }
  }

  return null;
}

/**
 * Projects a point onto the nearest wall segment within maxDist (for placing doors/windows or splitting walls).
 * @param {number[]} point
 * @param {number[][][]} segments
 * @param {number} [maxDist=0.45]
 * @returns {{ point: [number, number], angle: number, wallIndex: number, t: number, dist: number } | null}
 */
export function projectPointToNearestWall(point, segments, maxDist = 0.45) {
  if (!segments || segments.length === 0) return null;

  const px = point[0];
  const py = point[1];
  let bestIdx = -1;
  let bestX = 0;
  let bestY = 0;
  let bestDx = 0;
  let bestDy = 0;
  let bestT = 0;
  let bestDistSq = maxDist * maxDist;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const a = seg[0];
    const b = seg[1];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-8) continue;

    let t = ((px - a[0]) * dx + (py - a[1]) * dy) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;

    const projX = a[0] + t * dx;
    const projY = a[1] + t * dy;
    const ex = px - projX;
    const ey = py - projY;
    const dSq = ex * ex + ey * ey;

    if (dSq <= bestDistSq) {
      bestDistSq = dSq;
      bestIdx = i;
      bestX = projX;
      bestY = projY;
      bestDx = dx;
      bestDy = dy;
      bestT = t;
    }
  }

  if (bestIdx === -1) return null;
  return {
    point: [bestX, bestY],
    angle: Math.atan2(bestDy, bestDx),
    wallIndex: bestIdx,
    t: bestT,
    dist: Math.sqrt(bestDistSq),
  };
}
