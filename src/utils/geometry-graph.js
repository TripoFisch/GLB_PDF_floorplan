/**
 * 2D graph & polyline geometry algorithms:
 * - Numeric-keyed spatial hash vertex merging
 * - Iterative, loop-invariant-hoisted Douglas-Peucker simplification
 * - Spatial-grid-accelerated segment intersection/T-junction splitting
 * - Planar half-edge face extraction for rooms
 * - Wall segment cleanup & interactive wall split/trim utilities
 */
import {
  lineSegmentIntersectionParams,
  polygonArea,
  distancePointToPoint,
} from './geometry-primitives.js';

const CELL_OFFSET = 0x2000000; // 33,554,432
const CELL_STRIDE = 0x4000000; // 67,108,864

function cellKeyNum(cx, cy) {
  if (cx >= -CELL_OFFSET && cx < CELL_OFFSET && cy >= -CELL_OFFSET && cy < CELL_OFFSET) {
    return (cx + CELL_OFFSET) * CELL_STRIDE + (cy + CELL_OFFSET);
  }
  return `${cx},${cy}`;
}

/**
 * Simplifies a polyline using an iterative, index-based, sqrt-free Douglas-Peucker algorithm
 * with loop-invariant segment direction hoisted outside the inner loop.
 * @param {number[][]} points Array of points [[x, y], ...]
 * @param {number} epsilon Distance threshold for simplification
 * @returns {number[][]} Simplified array of points
 */
export function douglasPeucker(points, epsilon) {
  if (!points || points.length <= 2) return points;

  const n = points.length;
  const keepFlags = new Uint8Array(n);
  keepFlags[0] = 1;
  keepFlags[n - 1] = 1;

  const epsilonSq = epsilon * epsilon;
  const stack = [0, n - 1];

  while (stack.length > 0) {
    const endIdx = stack.pop();
    const startIdx = stack.pop();
    if (endIdx - startIdx <= 1) continue;

    const sx = points[startIdx][0];
    const sy = points[startIdx][1];
    const ex = points[endIdx][0];
    const ey = points[endIdx][1];
    const dx = ex - sx;
    const dy = ey - sy;
    const lenSq = dx * dx + dy * dy;
    const invLenSq = lenSq > 0 ? 1 / lenSq : 0;

    let dmaxSq = 0;
    let index = startIdx;

    for (let i = startIdx + 1; i < endIdx; i++) {
      const px = points[i][0];
      const py = points[i][1];
      let cx = sx;
      let cy = sy;

      if (invLenSq > 0) {
        const t = ((px - sx) * dx + (py - sy) * dy) * invLenSq;
        if (t > 1) {
          cx = ex;
          cy = ey;
        } else if (t > 0) {
          cx += dx * t;
          cy += dy * t;
        }
      }

      const rx = px - cx;
      const ry = py - cy;
      const dSq = rx * rx + ry * ry;
      if (dSq > dmaxSq) {
        dmaxSq = dSq;
        index = i;
      }
    }

    if (dmaxSq > epsilonSq) {
      keepFlags[index] = 1;
      stack.push(startIdx, index, index, endIdx);
    }
  }

  const result = [];
  for (let i = 0; i < n; i++) {
    if (keepFlags[i]) {
      result.push(points[i]);
    }
  }
  return result;
}

/**
 * Merges points that are within a tolerance in O(N) average time via a numeric-keyed 2D spatial grid hash.
 * Preserves lowest-index match ordering identically to the naive O(N^2) scan.
 * @param {number[][]} points Array of points [[x, y], ...]
 * @param {number} tolerance Distance tolerance
 * @returns {{ mergedPoints: number[][], mapping: number[] }}
 */
export function mergeNearbyPoints(points, tolerance) {
  if (!points || points.length === 0) {
    return { mergedPoints: [], mapping: [] };
  }

  const mergedPoints = [];
  const mapping = new Array(points.length);

  if (!(tolerance > 0)) {
    const exactMap = new Map();
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      const key = `${p[0]}_${p[1]}`;
      if (exactMap.has(key)) {
        mapping[i] = exactMap.get(key);
      } else {
        const idx = mergedPoints.length;
        exactMap.set(key, idx);
        mapping[i] = idx;
        mergedPoints.push([p[0], p[1]]);
      }
    }
    return { mergedPoints, mapping };
  }

  const invTol = 1 / tolerance;
  const tolSq = tolerance * tolerance;
  const grid = new Map();

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const px = p[0];
    const py = p[1];
    const cx = Math.floor(px * invTol);
    const cy = Math.floor(py * invTol);

    let bestIdx = Infinity;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = grid.get(cellKeyNum(cx + dx, cy + dy));
        if (!bucket) continue;

        for (let k = 0; k < bucket.length; k++) {
          const mIdx = bucket[k];
          if (mIdx >= bestIdx) continue;
          const mp = mergedPoints[mIdx];
          const ddx = px - mp[0];
          const ddy = py - mp[1];
          if (ddx * ddx + ddy * ddy <= tolSq) {
            bestIdx = mIdx;
          }
        }
      }
    }

    if (bestIdx !== Infinity) {
      mapping[i] = bestIdx;
    } else {
      const newIdx = mergedPoints.length;
      mapping[i] = newIdx;
      mergedPoints.push([px, py]);
      const key = cellKeyNum(cx, cy);
      let bucket = grid.get(key);
      if (!bucket) {
        bucket = [];
        grid.set(key, bucket);
      }
      bucket.push(newIdx);
    }
  }

  return { mergedPoints, mapping };
}

/**
 * Splits line segments at T-junctions (endpoints landing near another segment's interior)
 * and proper crossing intersections using a 2D spatial grid index (near O(N + K) vs O(N^2)).
 * @param {number[][][]} segments
 * @param {number} tolerance
 * @returns {number[][][]}
 */
export function splitSegmentsAtIntersections(segments, tolerance) {
  const n = segments.length;
  if (n <= 1) return segments;

  const tolSq = tolerance * tolerance;
  const minDistFromEnd = Math.max(tolerance * 0.5, 1e-4);
  const minDistFromEndSq = minDistFromEnd * minDistFromEnd;

  const aabbs = new Float64Array(n * 4);
  const segDx = new Float64Array(n);
  const segDy = new Float64Array(n);
  const segLenSq = new Float64Array(n);
  const splitParams = Array.from({ length: n }, () => []);

  let totalSpan = 0;
  for (let i = 0; i < n; i++) {
    const [a, b] = segments[i];
    const ax = a[0], ay = a[1], bx = b[0], by = b[1];
    const minX = ax < bx ? ax : bx;
    const maxX = ax > bx ? ax : bx;
    const minY = ay < by ? ay : by;
    const maxY = ay > by ? ay : by;
    const base = i * 4;
    aabbs[base] = minX - tolerance;
    aabbs[base + 1] = minY - tolerance;
    aabbs[base + 2] = maxX + tolerance;
    aabbs[base + 3] = maxY + tolerance;

    const dx = bx - ax;
    const dy = by - ay;
    segDx[i] = dx;
    segDy[i] = dy;
    segLenSq[i] = dx * dx + dy * dy;
    totalSpan += Math.max(maxX - minX, maxY - minY);
  }

  const recordParamIfInterior = (segIdx, t) => {
    if (t <= 0 || t >= 1) return;
    const lenSq = segLenSq[segIdx];
    if (lenSq <= 1e-10) return;
    if (t * t * lenSq > minDistFromEndSq && (1 - t) * (1 - t) * lenSq > minDistFromEndSq) {
      splitParams[segIdx].push(t);
    }
  };

  const recordProjectionSplit = (segIdx, pt) => {
    const lenSq = segLenSq[segIdx];
    if (lenSq <= 1e-10) return;
    const s0 = segments[segIdx][0];
    const dx = segDx[segIdx];
    const dy = segDy[segIdx];

    const t = ((pt[0] - s0[0]) * dx + (pt[1] - s0[1]) * dy) / lenSq;
    if (t <= 0 || t >= 1) return;

    const ex = pt[0] - (s0[0] + t * dx);
    const ey = pt[1] - (s0[1] + t * dy);
    if (ex * ex + ey * ey > tolSq) return;

    if (t * t * lenSq > minDistFromEndSq && (1 - t) * (1 - t) * lenSq > minDistFromEndSq) {
      splitParams[segIdx].push(t);
    }
  };

  const testPair = (i, j) => {
    const baseA = i * 4;
    const baseB = j * 4;
    if (
      aabbs[baseA + 2] < aabbs[baseB] ||
      aabbs[baseB + 2] < aabbs[baseA] ||
      aabbs[baseA + 3] < aabbs[baseB + 1] ||
      aabbs[baseB + 3] < aabbs[baseA + 1]
    ) {
      return;
    }

    const [a1, a2] = segments[i];
    const [b1, b2] = segments[j];

    // Check T-junctions: endpoints of i onto j, and endpoints of j onto i
    recordProjectionSplit(j, a1);
    recordProjectionSplit(j, a2);
    recordProjectionSplit(i, b1);
    recordProjectionSplit(i, b2);

    // Proper crossing: reuse exact parametric uA / uB directly (no re-projection!)
    const hit = lineSegmentIntersectionParams(a1, a2, b1, b2);
    if (hit) {
      recordParamIfInterior(i, hit.uA);
      recordParamIfInterior(j, hit.uB);
    }
  };

  // For small inputs, direct nested scan has lower overhead than grid construction
  if (n <= 48) {
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        testPair(i, j);
      }
    }
  } else {
    const avgSpan = totalSpan / n;
    const cellSize = Math.max(tolerance * 4, Math.min(4.0, avgSpan > 0 ? avgSpan * 1.5 : 1.0));
    const invCell = 1 / cellSize;
    const grid = new Map();
    const oversized = [];
    const seenStamp = new Int32Array(n);
    let stamp = 0;

    for (let i = 0; i < n; i++) {
      const base = i * 4;
      const cx0 = Math.floor(aabbs[base] * invCell);
      const cy0 = Math.floor(aabbs[base + 1] * invCell);
      const cx1 = Math.floor(aabbs[base + 2] * invCell);
      const cy1 = Math.floor(aabbs[base + 3] * invCell);
      const cellCount = (cx1 - cx0 + 1) * (cy1 - cy0 + 1);

      if (cellCount > 64) {
        oversized.push(i);
        continue;
      }

      stamp++;
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cy = cy0; cy <= cy1; cy++) {
          const key = cellKeyNum(cx, cy);
          let bucket = grid.get(key);
          if (!bucket) {
            bucket = [i];
            grid.set(key, bucket);
            continue;
          }
          for (let k = 0; k < bucket.length; k++) {
            const j = bucket[k];
            if (seenStamp[j] !== stamp) {
              seenStamp[j] = stamp;
              testPair(j, i);
            }
          }
          bucket.push(i);
        }
      }
    }

    // Test oversized segments against all other segments once
    for (let oi = 0; oi < oversized.length; oi++) {
      const idx = oversized[oi];
      for (let j = 0; j < n; j++) {
        if (j === idx) continue;
        // Avoid double-testing pairs of two oversized segments
        if (j < idx && oversized.includes(j)) continue;
        testPair(idx, j);
      }
    }
  }

  const out = [];
  for (let i = 0; i < n; i++) {
    const [s0, s1] = segments[i];
    const params = splitParams[i];
    if (params.length === 0) {
      out.push([s0, s1]);
      continue;
    }

    params.sort((a, b) => a - b);
    const dx = segDx[i];
    const dy = segDy[i];
    const len = Math.sqrt(segLenSq[i]);
    const minStepT = len > 0 ? Math.max(1e-5, (tolerance * 0.25) / len) : 1e-5;

    const cleanParams = [0];
    for (let k = 0; k < params.length; k++) {
      const t = params[k];
      if (t - cleanParams[cleanParams.length - 1] > minStepT && 1 - t > minStepT) {
        cleanParams.push(t);
      }
    }
    cleanParams.push(1);

    for (let k = 0; k < cleanParams.length - 1; k++) {
      const t0 = cleanParams[k];
      const t1 = cleanParams[k + 1];
      const p0 = t0 === 0 ? s0 : [s0[0] + t0 * dx, s0[1] + t0 * dy];
      const p1 = t1 === 1 ? s1 : [s0[0] + t1 * dx, s0[1] + t1 * dy];
      out.push([p0, p1]);
    }
  }

  return out;
}

/**
 * Connects line segments into closed room polygons using planar half-edge face extraction.
 * Splits T-junctions and crossings, merges nearby vertices, prunes dead-end spurs,
 * and traverses bounded interior faces so shared-wall multi-room layouts extract cleanly.
 * @param {number[][][]} segments Array of segments [[[x1, y1], [x2, y2]], ...]
 * @param {number} tolerance Distance tolerance for connecting endpoints
 * @returns {number[][][]} Array of polygons, each an array of points
 */
export function segmentsToPolygons(segments, tolerance = 0.05) {
  if (!segments || segments.length === 0) return [];

  const tol = tolerance > 0 ? tolerance : 0;

  // Step A: Initial endpoint merge
  const rawPoints = new Array(segments.length * 2);
  for (let i = 0; i < segments.length; i++) {
    rawPoints[i * 2] = segments[i][0];
    rawPoints[i * 2 + 1] = segments[i][1];
  }
  const initialMerge = mergeNearbyPoints(rawPoints, tol);
  const initialSegs = [];
  for (let i = 0; i < segments.length; i++) {
    const u = initialMerge.mapping[i * 2];
    const v = initialMerge.mapping[i * 2 + 1];
    if (u !== v) {
      initialSegs.push([initialMerge.mergedPoints[u], initialMerge.mergedPoints[v]]);
    }
  }
  if (initialSegs.length === 0) return [];

  // Step B: Split at T-junctions and crossings, then re-merge junctions
  const splitSegs = tol > 0 ? splitSegmentsAtIntersections(initialSegs, tol) : initialSegs;
  const splitPoints = new Array(splitSegs.length * 2);
  for (let i = 0; i < splitSegs.length; i++) {
    splitPoints[i * 2] = splitSegs[i][0];
    splitPoints[i * 2 + 1] = splitSegs[i][1];
  }
  const junctionTol = tol > 0 ? Math.min(tol, 0.02) : 0;
  const { mergedPoints, mapping } = mergeNearbyPoints(splitPoints, junctionTol);
  const nodeCount = mergedPoints.length;

  // Step C: Build deduplicated undirected adjacency list (numeric edge keys) and prune degree-1 spurs
  const adj = Array.from({ length: nodeCount }, () => []);
  const uniqueEdges = new Set();
  let edgeCount = 0;

  for (let i = 0; i < splitSegs.length; i++) {
    const u = mapping[i * 2];
    const v = mapping[i * 2 + 1];
    if (u === v) continue;

    const key = u < v ? u * nodeCount + v : v * nodeCount + u;
    if (!uniqueEdges.has(key)) {
      uniqueEdges.add(key);
      adj[u].push(v);
      adj[v].push(u);
      edgeCount++;
    }
  }

  const spurQueue = [];
  for (let i = 0; i < nodeCount; i++) {
    if (adj[i].length === 1) {
      spurQueue.push(i);
    }
  }

  let head = 0;
  while (head < spurQueue.length) {
    const u = spurQueue[head++];
    if (adj[u].length !== 1) continue;
    const v = adj[u].pop();
    const vNeighbors = adj[v];
    const idx = vNeighbors.indexOf(u);
    if (idx !== -1) {
      vNeighbors.splice(idx, 1);
    }
    if (vNeighbors.length === 1) {
      spurQueue.push(v);
    }
  }

  // Step D: Precompute polar angles once per neighbor and sort ascending
  for (let i = 0; i < nodeCount; i++) {
    const neighbors = adj[i];
    const deg = neighbors.length;
    if (deg <= 1) continue;
    const ox = mergedPoints[i][0];
    const oy = mergedPoints[i][1];

    if (deg === 2) {
      const p0 = mergedPoints[neighbors[0]];
      const p1 = mergedPoints[neighbors[1]];
      if (Math.atan2(p0[1] - oy, p0[0] - ox) > Math.atan2(p1[1] - oy, p1[0] - ox)) {
        const tmp = neighbors[0];
        neighbors[0] = neighbors[1];
        neighbors[1] = tmp;
      }
      continue;
    }

    const withAngles = new Array(deg);
    for (let k = 0; k < deg; k++) {
      const nb = neighbors[k];
      const p = mergedPoints[nb];
      withAngles[k] = { nb, ang: Math.atan2(p[1] - oy, p[0] - ox) };
    }
    withAngles.sort((a, b) => a.ang - b.ang);
    for (let k = 0; k < deg; k++) {
      neighbors[k] = withAngles[k].nb;
    }
  }

  // Step E: Directed half-edge planar face traversal with numeric half-edge keys
  const polygons = [];
  const visitedHalfEdges = new Set();
  const maxSteps = edgeCount * 2 + 4;

  for (let u = 0; u < nodeCount; u++) {
    const neighbors = adj[u];
    if (neighbors.length < 2) continue;

    for (let ni = 0; ni < neighbors.length; ni++) {
      const v = neighbors[ni];
      const startKey = u * nodeCount + v;
      if (visitedHalfEdges.has(startKey)) continue;

      const cycleIndices = [];
      let prev = u;
      let curr = v;
      let steps = 0;
      let closed = false;

      visitedHalfEdges.add(startKey);
      cycleIndices.push(u);

      while (steps < maxSteps) {
        steps++;
        cycleIndices.push(curr);
        const currNeighbors = adj[curr];
        const deg = currNeighbors.length;
        if (deg === 0) break;

        const inIdx = currNeighbors.indexOf(prev);
        if (inIdx === -1) break;

        const next = currNeighbors[(inIdx - 1 + deg) % deg];
        if (curr === u && next === v) {
          closed = true;
          break;
        }

        const edgeKey = curr * nodeCount + next;
        if (visitedHalfEdges.has(edgeKey)) break;
        visitedHalfEdges.add(edgeKey);

        prev = curr;
        curr = next;
      }

      if (!closed) continue;

      if (cycleIndices.length > 1 && cycleIndices[cycleIndices.length - 1] === u) {
        cycleIndices.pop();
      }
      if (cycleIndices.length < 3) continue;

      const poly = cycleIndices.map((idx) => mergedPoints[idx]);
      // Positive shoelace area selects bounded interior CCW faces and excludes CW unbounded exterior
      if (polygonArea(poly) > 1e-6) {
        polygons.push(poly);
      }
    }
  }

  return polygons;
}

/**
 * Simplifies raw cross-section wall segments by merging nearby vertices, extracting
 * maximal polyline chains/loops, running Douglas-Peucker simplification, and pruning
 * tiny isolated noise fragments.
 * @param {number[][][]} segments
 * @param {{ mergeTolerance?: number, simplifyEpsilon?: number, minIsolatedLength?: number }} [options]
 * @returns {number[][][]}
 */
export function simplifyWallSegments(segments, options = {}) {
  if (!segments || segments.length === 0) return [];

  const {
    mergeTolerance = 0.015,
    simplifyEpsilon = 0.02,
    minIsolatedLength = 0.05,
  } = options;

  if (!(simplifyEpsilon > 0)) {
    return segments.map(([a, b]) => [[a[0], a[1]], [b[0], b[1]]]);
  }

  const points = new Array(segments.length * 2);
  for (let i = 0; i < segments.length; i++) {
    points[i * 2] = segments[i][0];
    points[i * 2 + 1] = segments[i][1];
  }

  const { mergedPoints, mapping } = mergeNearbyPoints(points, mergeTolerance);
  const nodeCount = mergedPoints.length;
  const adj = Array.from({ length: nodeCount }, () => []);
  const uniqueEdges = new Set();

  for (let i = 0; i < segments.length; i++) {
    const u = mapping[i * 2];
    const v = mapping[i * 2 + 1];
    if (u === v) continue;
    const key = u < v ? u * nodeCount + v : v * nodeCount + u;
    if (!uniqueEdges.has(key)) {
      uniqueEdges.add(key);
      adj[u].push(v);
      adj[v].push(u);
    }
  }

  const visitedEdges = new Set();
  const simplifiedSegments = [];

  const emitPolyline = (pts, isIsolatedTwoNode = false) => {
    if (pts.length < 2) return;
    if (isIsolatedTwoNode && distancePointToPoint(pts[0], pts[1]) < minIsolatedLength) {
      return;
    }
    const simplified = douglasPeucker(pts, simplifyEpsilon);
    for (let i = 0; i < simplified.length - 1; i++) {
      const a = simplified[i];
      const b = simplified[i + 1];
      if (distancePointToPoint(a, b) > 1e-6) {
        simplifiedSegments.push([[a[0], a[1]], [b[0], b[1]]]);
      }
    }
  };

  // Extract chains starting from non-degree-2 vertices (endpoints & junctions)
  for (let u = 0; u < nodeCount; u++) {
    if (adj[u].length === 0 || adj[u].length === 2) continue;

    for (let k = 0; k < adj[u].length; k++) {
      const v = adj[u][k];
      const startKey = u < v ? u * nodeCount + v : v * nodeCount + u;
      if (visitedEdges.has(startKey)) continue;

      visitedEdges.add(startKey);
      const chain = [u, v];
      let prev = u;
      let curr = v;

      while (adj[curr].length === 2) {
        const next = adj[curr][0] === prev ? adj[curr][1] : adj[curr][0];
        const edgeKey = curr < next ? curr * nodeCount + next : next * nodeCount + curr;
        if (visitedEdges.has(edgeKey)) break;
        visitedEdges.add(edgeKey);
        chain.push(next);
        prev = curr;
        curr = next;
        if (curr === u) break;
      }

      const endVertex = chain[chain.length - 1];
      const isIsolated = chain.length === 2 && adj[u].length === 1 && adj[endVertex].length === 1;
      emitPolyline(chain.map((idx) => mergedPoints[idx]), isIsolated);
    }
  }

  // Extract pure degree-2 closed loops
  for (let u = 0; u < nodeCount; u++) {
    if (adj[u].length !== 2) continue;

    for (let k = 0; k < adj[u].length; k++) {
      const v = adj[u][k];
      const startKey = u < v ? u * nodeCount + v : v * nodeCount + u;
      if (visitedEdges.has(startKey)) continue;

      visitedEdges.add(startKey);
      const loop = [u, v];
      let prev = u;
      let curr = v;

      while (adj[curr].length === 2) {
        const next = adj[curr][0] === prev ? adj[curr][1] : adj[curr][0];
        const edgeKey = curr < next ? curr * nodeCount + next : next * nodeCount + curr;
        if (visitedEdges.has(edgeKey)) break;
        visitedEdges.add(edgeKey);
        loop.push(next);
        prev = curr;
        curr = next;
        if (curr === u) break;
      }

      const pts = loop.map((idx) => mergedPoints[idx]);
      if (pts.length >= 4 && loop[loop.length - 1] === u) {
        let farIdx = 1;
        let maxDSq = -1;
        const p0 = pts[0];
        for (let i = 1; i < pts.length - 1; i++) {
          const dx = pts[i][0] - p0[0];
          const dy = pts[i][1] - p0[1];
          const dSq = dx * dx + dy * dy;
          if (dSq > maxDSq) {
            maxDSq = dSq;
            farIdx = i;
          }
        }
        const half1 = douglasPeucker(pts.slice(0, farIdx + 1), simplifyEpsilon);
        const half2 = douglasPeucker(pts.slice(farIdx), simplifyEpsilon);
        const combined = [...half1, ...half2.slice(1)];
        for (let i = 0; i < combined.length - 1; i++) {
          if (distancePointToPoint(combined[i], combined[i + 1]) > 1e-6) {
            simplifiedSegments.push([
              [combined[i][0], combined[i][1]],
              [combined[i + 1][0], combined[i + 1][1]],
            ]);
          }
        }
      } else {
        emitPolyline(pts, false);
      }
    }
  }

  return simplifiedSegments;
}

/**
 * Splits a single wall segment at the projected point if the projection lies strictly
 * in the interior (at least minEndDist from both endpoints).
 * @param {[[number, number], [number, number]]} segment
 * @param {[number, number]} point
 * @param {number} [minEndDist=0.08]
 * @returns {Array<[[number, number], [number, number]]> | null} Two split segments, or null if not splittable
 */
export function splitSegmentAtPoint(segment, point, minEndDist = 0.08) {
  if (!segment || !point) return null;
  const [a, b] = segment;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < (minEndDist * 2) * (minEndDist * 2)) return null;

  const t = ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / lenSq;
  const len = Math.sqrt(lenSq);
  if (t * len < minEndDist || (1 - t) * len < minEndDist) return null;

  const mid = [a[0] + t * dx, a[1] + t * dy];
  return [
    [[a[0], a[1]], [mid[0], mid[1]]],
    [[mid[0], mid[1]], [b[0], b[1]]],
  ];
}
