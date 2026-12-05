// Cross-section extraction: slices 3D meshes at single or multiple heights to produce clean 2D wall segments
import * as THREE from 'three';
import { MeshBVH, INTERSECTED, NOT_INTERSECTED } from 'three-mesh-bvh';
import { simplifyWallSegments } from './utils/geometry.js';

const BVH_TRIANGLE_THRESHOLD = 2000;
const CELL_OFFSET = 0x2000000;
const CELL_STRIDE = 0x4000000;

function cellKey(cx, cy) {
  return (cx + CELL_OFFSET) * CELL_STRIDE + (cy + CELL_OFFSET);
}

/**
 * Computes and caches per-mesh world axis bounds when missing.
 * @param {Object} mesh
 * @returns {{ min: [number, number, number], max: [number, number, number] }}
 */
function getMeshBounds(mesh) {
  if (mesh.bounds && mesh.bounds.min && mesh.bounds.max) {
    return mesh.bounds;
  }
  const { positions } = mesh;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  mesh.bounds = {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
  };
  return mesh.bounds;
}

/**
 * Lazily constructs and caches a MeshBVH for large meshes without mutating original buffers.
 * @param {Object} mesh
 * @returns {{ bvh: MeshBVH, indices: Uint16Array | Uint32Array } | null}
 */
function getOrBuildBVH(mesh) {
  if (mesh._bvhCache) return mesh._bvhCache;
  const { positions, indices } = mesh;
  if (!positions || !indices) return null;

  const triCount = Math.floor(indices.length / 3);
  if (triCount < BVH_TRIANGLE_THRESHOLD) return null;

  const posArray = positions instanceof Float32Array ? positions : new Float32Array(positions);
  const idxCopy = indices instanceof Uint32Array ? new Uint32Array(indices) : new Uint16Array(indices);

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(posArray, 3));
  geom.setIndex(new THREE.BufferAttribute(idxCopy, 1));

  const bvh = new MeshBVH(geom);
  mesh._bvhCache = {
    bvh,
    indices: geom.index.array,
  };
  return mesh._bvhCache;
}

/**
 * Computes bounds for an array of 2D wall segments.
 * @param {Array<[[number, number], [number, number]]>} segments
 * @returns {{ minX: number, minY: number, maxX: number, maxY: number }}
 */
export function computeSegmentsBounds(segments) {
  if (!segments || segments.length === 0) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < segments.length; i++) {
    const [a, b] = segments[i];
    if (a[0] < minX) minX = a[0];
    if (b[0] < minX) minX = b[0];
    if (a[0] > maxX) maxX = a[0];
    if (b[0] > maxX) maxX = b[0];
    if (a[1] < minY) minY = a[1];
    if (b[1] < minY) minY = b[1];
    if (a[1] > maxY) maxY = a[1];
    if (b[1] > maxY) maxY = b[1];
  }
  return { minX, minY, maxX, maxY };
}

/**
 * Extracts a 2D cross-section from an array of 3D meshes by slicing at a given height.
 * Uses MeshBVH acceleration for large meshes, per-mesh bounds culling, and optional wall simplification.
 *
 * @param {Array<{positions: Float32Array, indices: Uint32Array|Uint16Array, bounds?: Object}>} meshes
 * @param {number} sliceHeight - The height at which to slice the meshes.
 * @param {string} upAxis - The up axis string ('+y', '-y', '+z', '-z', '+x', '-x').
 * @param {{ simplifyEpsilon?: number }} [options]
 * @returns {{ segments: Array<[[number, number], [number, number]]>, bounds: {minX: number, minY: number, maxX: number, maxY: number} }}
 */
export function extractCrossSection(meshes, sliceHeight, upAxis, options = {}) {
  if (!meshes || meshes.length === 0) {
    return { segments: [], bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 } };
  }

  const sign = upAxis.startsWith('-') ? -1 : 1;
  const axisChar = upAxis.slice(-1).toLowerCase();
  const axisIndex = axisChar === 'x' ? 0 : axisChar === 'y' ? 1 : 2;
  const uIndex = (axisIndex + 1) % 3;
  const vIndex = (axisIndex + 2) % 3;

  const rawSegments = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const intersectTriangleRange = (positions, indices, startIndexOffset, endIndexOffset) => {
    for (let i = startIndexOffset; i < endIndexOffset; i += 3) {
      const idx0 = indices[i] * 3;
      const idx1 = indices[i + 1] * 3;
      const idx2 = indices[i + 2] * 3;

      const p0Axis = positions[idx0 + axisIndex];
      const p1Axis = positions[idx1 + axisIndex];
      const p2Axis = positions[idx2 + axisIndex];

      // Fast raw-coordinate triangle rejection before signed distance math
      if (
        (p0Axis > sliceHeight && p1Axis > sliceHeight && p2Axis > sliceHeight) ||
        (p0Axis < sliceHeight && p1Axis < sliceHeight && p2Axis < sliceHeight) ||
        (p0Axis === sliceHeight && p1Axis === sliceHeight && p2Axis === sliceHeight)
      ) {
        continue;
      }

      const d0 = (p0Axis - sliceHeight) * sign;
      const d1 = (p1Axis - sliceHeight) * sign;
      const d2 = (p2Axis - sliceHeight) * sign;

      let count = 0;
      let ix0 = 0;
      let iy0 = 0;
      let ix1 = 0;
      let iy1 = 0;

      // Edge 0 -> 1
      if ((d0 > 0 && d1 <= 0) || (d0 <= 0 && d1 > 0)) {
        const t = d0 / (d0 - d1);
        ix0 = positions[idx0 + uIndex] + t * (positions[idx1 + uIndex] - positions[idx0 + uIndex]);
        iy0 = positions[idx0 + vIndex] + t * (positions[idx1 + vIndex] - positions[idx0 + vIndex]);
        count = 1;
      }

      // Edge 1 -> 2
      if ((d1 > 0 && d2 <= 0) || (d1 <= 0 && d2 > 0)) {
        const t = d1 / (d1 - d2);
        const px = positions[idx1 + uIndex] + t * (positions[idx2 + uIndex] - positions[idx1 + uIndex]);
        const py = positions[idx1 + vIndex] + t * (positions[idx2 + vIndex] - positions[idx1 + vIndex]);
        if (count === 0) {
          ix0 = px;
          iy0 = py;
          count = 1;
        } else {
          ix1 = px;
          iy1 = py;
          count = 2;
        }
      }

      // Edge 2 -> 0
      if (count < 2 && ((d2 > 0 && d0 <= 0) || (d2 <= 0 && d0 > 0))) {
        const t = d2 / (d2 - d0);
        const px = positions[idx2 + uIndex] + t * (positions[idx0 + uIndex] - positions[idx2 + uIndex]);
        const py = positions[idx2 + vIndex] + t * (positions[idx0 + vIndex] - positions[idx2 + vIndex]);
        if (count === 1) {
          ix1 = px;
          iy1 = py;
          count = 2;
        }
      }

      if (count === 2) {
        const dx = ix0 - ix1;
        const dy = iy0 - iy1;
        if (dx * dx + dy * dy >= 0.0001) {
          rawSegments.push([[ix0, iy0], [ix1, iy1]]);
          if (ix0 < minX) minX = ix0;
          if (ix1 < minX) minX = ix1;
          if (ix0 > maxX) maxX = ix0;
          if (ix1 > maxX) maxX = ix1;
          if (iy0 < minY) minY = iy0;
          if (iy1 < minY) minY = iy1;
          if (iy0 > maxY) maxY = iy0;
          if (iy1 > maxY) maxY = iy1;
        }
      }
    }
  };

  for (let m = 0; m < meshes.length; m++) {
    const mesh = meshes[m];
    const { positions, indices } = mesh;
    if (!positions || !indices || positions.length === 0) continue;

    // Skip entire mesh if slice plane does not intersect its bounding box along the up axis
    const meshBounds = getMeshBounds(mesh);
    if (sliceHeight < meshBounds.min[axisIndex] || sliceHeight > meshBounds.max[axisIndex]) {
      continue;
    }

    const bvhCache = getOrBuildBVH(mesh);
    if (bvhCache) {
      bvhCache.bvh.shapecast({
        intersectsBounds: (box) => {
          const boxMin = axisChar === 'x' ? box.min.x : axisChar === 'y' ? box.min.y : box.min.z;
          const boxMax = axisChar === 'x' ? box.max.x : axisChar === 'y' ? box.max.y : box.max.z;
          return sliceHeight >= boxMin && sliceHeight <= boxMax ? INTERSECTED : NOT_INTERSECTED;
        },
        intersectsRange: (offset, count) => {
          intersectTriangleRange(positions, bvhCache.indices, offset * 3, (offset + count) * 3);
          return false;
        },
      });
    } else {
      intersectTriangleRange(positions, indices, 0, indices.length);
    }
  }

  if (rawSegments.length === 0) {
    return { segments: [], bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 } };
  }

  const simplifyEpsilon = typeof options.simplifyEpsilon === 'number' ? options.simplifyEpsilon : 0;
  if (simplifyEpsilon > 0) {
    const simplified = simplifyWallSegments(rawSegments, { simplifyEpsilon });
    return {
      segments: simplified,
      bounds: computeSegmentsBounds(simplified),
    };
  }

  return {
    segments: rawSegments,
    bounds: { minX, minY, maxX, maxY },
  };
}

/**
 * Multi-slice furniture filter: slices the 3D scan at several heights above the floor
 * (default 0.85 m, 1.30 m, 1.75 m) and retains only wall segments that persist across
 * at least `minConsensus` heights in a 2D occupancy grid.
 * Filters out low furniture (tables, beds, sofas) and isolated upper fixtures while keeping
 * full-height architectural walls intact.
 *
 * @param {Array} meshes
 * @param {number} floorHeight - Raw floor elevation along upAxis
 * @param {string} upAxis
 * @param {{ offsets?: number[], minConsensus?: number, cellSize?: number, simplifyEpsilon?: number }} [options]
 * @returns {{ segments: Array<[[number, number], [number, number]]>, bounds: {minX: number, minY: number, maxX: number, maxY: number}, sliceCount: number, filteredCount: number }}
 */
export function extractMultiSliceCrossSection(meshes, floorHeight, upAxis, options = {}) {
  const offsets = Array.isArray(options.offsets) && options.offsets.length >= 2
    ? options.offsets
    : [0.85, 1.3, 1.75];
  const minConsensus = Math.max(2, Math.min(offsets.length, options.minConsensus || 2));
  const cellSize = options.cellSize > 0 ? options.cellSize : 0.12;
  const invCell = 1 / cellSize;
  const sign = upAxis.startsWith('-') ? -1 : 1;

  // Slice raw segments at each height
  const slices = offsets.map((off) =>
    extractCrossSection(meshes, floorHeight + sign * off, upAxis, { simplifyEpsilon: 0 }).segments
  );

  // Build per-cell bitmask of which slice indices occupy each 2D cell (with 1-cell dilation for slight wall lean)
  const cellMasks = new Map();
  for (let sIdx = 0; sIdx < slices.length; sIdx++) {
    const bit = 1 << sIdx;
    const segs = slices[sIdx];
    for (let i = 0; i < segs.length; i++) {
      const [a, b] = segs[i];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = Math.hypot(dx, dy);
      const steps = Math.max(1, Math.ceil(len * invCell * 2));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const cx = Math.floor((a[0] + dx * t) * invCell);
        const cy = Math.floor((a[1] + dy * t) * invCell);
        for (let ox = -1; ox <= 1; ox++) {
          for (let oy = -1; oy <= 1; oy++) {
            const key = cellKey(cx + ox, cy + oy);
            cellMasks.set(key, (cellMasks.get(key) || 0) | bit);
          }
        }
      }
    }
  }

  const popcount = (mask) => {
    let n = mask;
    let c = 0;
    while (n) {
      n &= n - 1;
      c++;
    }
    return c;
  };

  // Use middle slice as primary geometric source (cleanest door/window height); fallback to richest slice if empty
  let primaryIdx = Math.floor(slices.length / 2);
  if (slices[primaryIdx].length === 0) {
    for (let i = 0; i < slices.length; i++) {
      if (slices[i].length > slices[primaryIdx].length) primaryIdx = i;
    }
  }

  const primarySegs = slices[primaryIdx];
  const kept = [];
  for (let i = 0; i < primarySegs.length; i++) {
    const seg = primarySegs[i];
    const [a, b] = seg;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    const samples = Math.max(2, Math.ceil(len * invCell * 2));
    let consensusHits = 0;

    for (let k = 0; k <= samples; k++) {
      const t = k / samples;
      const cx = Math.floor((a[0] + dx * t) * invCell);
      const cy = Math.floor((a[1] + dy * t) * invCell);
      const mask = cellMasks.get(cellKey(cx, cy)) || 0;
      if (popcount(mask) >= minConsensus) {
        consensusHits++;
      }
    }

    if (consensusHits * 2 >= samples + 1) {
      kept.push(seg);
    }
  }

  const simplifyEpsilon = typeof options.simplifyEpsilon === 'number' ? options.simplifyEpsilon : 0;
  const finalSegs = simplifyEpsilon > 0
    ? simplifyWallSegments(kept, { simplifyEpsilon })
    : kept;

  return {
    segments: finalSegs,
    bounds: computeSegmentsBounds(finalSegs),
    sliceCount: slices.length,
    filteredCount: Math.max(0, primarySegs.length - kept.length),
  };
}
