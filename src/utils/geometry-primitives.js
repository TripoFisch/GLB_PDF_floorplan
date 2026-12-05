/**
 * 2D geometric primitives: distances, segment intersections, polygon metrics,
 * guaranteed interior point sampling, transforms, and AABB tests.
 */

/**
 * Calculates segment intersection parametric coordinates (uA, uB) if two segments intersect.
 * @param {number[]} p1
 * @param {number[]} p2
 * @param {number[]} p3
 * @param {number[]} p4
 * @returns {{ uA: number, uB: number, x: number, y: number } | null}
 */
export function lineSegmentIntersectionParams(p1, p2, p3, p4) {
  const dx1 = p2[0] - p1[0];
  const dy1 = p2[1] - p1[1];
  const dx2 = p4[0] - p3[0];
  const dy2 = p4[1] - p3[1];
  const d = dy2 * dx1 - dx2 * dy1;
  if (d === 0) return null;

  const rx = p1[0] - p3[0];
  const ry = p1[1] - p3[1];
  const invD = 1 / d;
  const uA = (dx2 * ry - dy2 * rx) * invD;
  if (uA < 0 || uA > 1) return null;

  const uB = (dx1 * ry - dy1 * rx) * invD;
  if (uB < 0 || uB > 1) return null;

  return {
    uA,
    uB,
    x: p1[0] + uA * dx1,
    y: p1[1] + uA * dy1,
  };
}

/**
 * Calculates the intersection of two line segments, if any.
 * @param {number[]} p1 Start point of segment 1 [x, y]
 * @param {number[]} p2 End point of segment 1 [x, y]
 * @param {number[]} p3 Start point of segment 2 [x, y]
 * @param {number[]} p4 End point of segment 2 [x, y]
 * @returns {number[]|null} The intersection point [x, y] or null if no intersection
 */
export function lineSegmentIntersection(p1, p2, p3, p4) {
  const hit = lineSegmentIntersectionParams(p1, p2, p3, p4);
  return hit ? [hit.x, hit.y] : null;
}

/**
 * Determines if a point is inside a polygon using ray casting.
 * @param {number[]} point Point to test [x, y]
 * @param {number[][]} polygon Array of points [[x, y], ...]
 * @returns {boolean} True if point is inside
 */
export function pointInPolygon(point, polygon) {
  const x = point[0];
  const y = point[1];
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i][0];
    const yi = polygon[i][1];
    const xj = polygon[j][0];
    const yj = polygon[j][1];

    const intersect = ((yi > y) !== (yj > y)) &&
      (x < ((xj - xi) * (y - yi)) / (yj - yi) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Calculates the signed area of a polygon using the shoelace formula.
 * @param {number[][]} polygon Array of points [[x, y], ...]
 * @returns {number} Signed area (positive if counter-clockwise)
 */
export function polygonArea(polygon) {
  let area = 0;
  const n = polygon.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    area += polygon[i][0] * polygon[j][1] - polygon[j][0] * polygon[i][1];
  }
  return area / 2;
}

/**
 * Calculates both signed area and centroid of a polygon in a single O(N) pass.
 * @param {number[][]} polygon Array of points [[x, y], ...]
 * @returns {{ area: number, centroid: [number, number] }}
 */
export function polygonAreaAndCentroid(polygon) {
  const n = polygon ? polygon.length : 0;
  if (n === 0) return { area: 0, centroid: [0, 0] };

  let twiceArea = 0;
  let cx = 0;
  let cy = 0;

  for (let i = 0; i < n; i++) {
    const p1 = polygon[i];
    const p2 = polygon[(i + 1) % n];
    const cross = p1[0] * p2[1] - p2[0] * p1[1];
    twiceArea += cross;
    cx += (p1[0] + p2[0]) * cross;
    cy += (p1[1] + p2[1]) * cross;
  }

  const area = twiceArea / 2;
  if (area === 0) return { area: 0, centroid: [0, 0] };

  const f = 1 / (6 * area);
  return { area, centroid: [cx * f, cy * f] };
}

/**
 * Calculates the centroid of a polygon.
 * @param {number[][]} polygon Array of points [[x, y], ...]
 * @returns {number[]} Centroid point [x, y]
 */
export function polygonCentroid(polygon) {
  return polygonAreaAndCentroid(polygon).centroid;
}

/**
 * Finds a point guaranteed to lie strictly inside a simple polygon (including concave L/U-shaped rooms).
 * Uses the geometric centroid when it already lies inside, otherwise picks the midpoint of the
 * widest horizontal interior scanline chord.
 * @param {number[][]} polygon
 * @param {[number, number]|null} [centroidHint=null]
 * @returns {[number, number]}
 */
export function polygonInteriorPoint(polygon, centroidHint = null) {
  if (!polygon || polygon.length === 0) return [0, 0];
  const centroid = centroidHint || polygonAreaAndCentroid(polygon).centroid;
  if (polygon.length < 3 || pointInPolygon(centroid, polygon)) {
    return centroid;
  }

  let minY = Infinity;
  let maxY = -Infinity;
  const ys = [];
  for (let i = 0; i < polygon.length; i++) {
    const y = polygon[i][1];
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    ys.push(y);
  }

  if (maxY - minY < 1e-9) return centroid;

  // Build candidate scanlines: midpoints between distinct sorted vertex Ys + uniform samples
  ys.sort((a, b) => a - b);
  const candidatesY = [];
  for (let i = 0; i < ys.length - 1; i++) {
    if (ys[i + 1] - ys[i] > 1e-6) {
      candidatesY.push((ys[i] + ys[i + 1]) * 0.5);
    }
  }
  const spanY = maxY - minY;
  for (let k = 1; k <= 7; k++) {
    candidatesY.push(minY + (spanY * k) / 8);
  }

  let bestPoint = centroid;
  let bestChordLen = -1;
  const n = polygon.length;

  for (let c = 0; c < candidatesY.length; c++) {
    const sy = candidatesY[c];
    const xs = [];
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const yi = polygon[i][1];
      const yj = polygon[j][1];
      if ((yi > sy) !== (yj > sy)) {
        const xi = polygon[i][0];
        const xj = polygon[j][0];
        xs.push(xi + ((sy - yi) * (xj - xi)) / (yj - yi));
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);

    for (let k = 0; k + 1 < xs.length; k += 2) {
      const chordLen = xs[k + 1] - xs[k];
      if (chordLen > bestChordLen) {
        const midX = (xs[k] + xs[k + 1]) * 0.5;
        if (pointInPolygon([midX, sy], polygon)) {
          bestChordLen = chordLen;
          bestPoint = [midX, sy];
        }
      }
    }
  }

  return bestPoint;
}

/**
 * Calculates squared perpendicular distance from a point to a line segment (sqrt-free).
 * @param {number[]} point [x, y]
 * @param {number[]} segStart [x, y]
 * @param {number[]} segEnd [x, y]
 * @returns {number} Squared distance
 */
export function distanceSqPointToSegment(point, segStart, segEnd) {
  let x = segStart[0];
  let y = segStart[1];
  let dx = segEnd[0] - x;
  let dy = segEnd[1] - y;

  if (dx !== 0 || dy !== 0) {
    const t = ((point[0] - x) * dx + (point[1] - y) * dy) / (dx * dx + dy * dy);
    if (t > 1) {
      x = segEnd[0];
      y = segEnd[1];
    } else if (t > 0) {
      x += dx * t;
      y += dy * t;
    }
  }

  dx = point[0] - x;
  dy = point[1] - y;
  return dx * dx + dy * dy;
}

/**
 * Calculates distance between two 2D points.
 * @param {number[]} p1 [x, y]
 * @param {number[]} p2 [x, y]
 * @returns {number} Distance
 */
export function distancePointToPoint(p1, p2) {
  const dx = p1[0] - p2[0];
  const dy = p1[1] - p2[1];
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * Calculates perpendicular distance from a point to a line segment.
 * @param {number[]} point [x, y]
 * @param {number[]} segStart [x, y]
 * @param {number[]} segEnd [x, y]
 * @returns {number} Distance
 */
export function distancePointToSegment(point, segStart, segEnd) {
  return Math.sqrt(distanceSqPointToSegment(point, segStart, segEnd));
}

/**
 * Projects a 3D point to 2D by dropping the specified up-axis.
 * @param {number[]} point3D [x, y, z]
 * @param {string} upAxis 'x', 'y', or 'z'
 * @returns {number[]} 2D point [x, y]
 */
export function projectTo2D(point3D, upAxis) {
  if (upAxis === 'x') return [point3D[1], point3D[2]];
  if (upAxis === 'y') return [point3D[0], point3D[2]];
  return [point3D[0], point3D[1]];
}

/**
 * Rotates a 2D point around a center by angleRad radians (or precomputed cos/sin).
 * @param {number[]} pt
 * @param {number[]} center
 * @param {number} angleRad
 * @param {number} [cosVal]
 * @param {number} [sinVal]
 * @returns {[number, number]}
 */
export function rotatePoint(pt, center, angleRad, cosVal = Math.cos(angleRad), sinVal = Math.sin(angleRad)) {
  const dx = pt[0] - center[0];
  const dy = pt[1] - center[1];
  return [
    center[0] + dx * cosVal - dy * sinVal,
    center[1] + dx * sinVal + dy * cosVal,
  ];
}

/**
 * Scales a 2D point around a center by a positive factor.
 * @param {number[]} pt
 * @param {number[]} center
 * @param {number} factor
 * @returns {[number, number]}
 */
export function scalePoint(pt, center, factor) {
  return [
    center[0] + (pt[0] - center[0]) * factor,
    center[1] + (pt[1] - center[1]) * factor,
  ];
}

/**
 * Flips a 2D point across a horizontal ('y') or vertical ('x') axis through center.
 * @param {number[]} pt
 * @param {number[]} center
 * @param {'x'|'y'} axis
 * @returns {[number, number]}
 */
export function flipPoint(pt, center, axis) {
  if (axis === 'x') {
    return [center[0] - (pt[0] - center[0]), pt[1]];
  }
  return [pt[0], center[1] - (pt[1] - center[1])];
}

/**
 * Returns true if point lies inside axis-aligned box { minX, minY, maxX, maxY }.
 * @param {number[]} pt
 * @param {{ minX: number, minY: number, maxX: number, maxY: number }} box
 * @returns {boolean}
 */
export function pointInBox(pt, box) {
  return pt[0] >= box.minX && pt[0] <= box.maxX && pt[1] >= box.minY && pt[1] <= box.maxY;
}

/**
 * Returns true if a 2D line segment intersects or lies inside an axis-aligned box.
 * Uses fast Liang-Barsky slab clipping instead of 4 segment-intersection calls.
 * @param {number[][]} seg
 * @param {{ minX: number, minY: number, maxX: number, maxY: number }} box
 * @returns {boolean}
 */
export function segmentIntersectsBox(seg, box) {
  const [a, b] = seg;
  const x0 = a[0];
  const y0 = a[1];
  const dx = b[0] - x0;
  const dy = b[1] - y0;

  let tMin = 0;
  let tMax = 1;

  if (dx === 0) {
    if (x0 < box.minX || x0 > box.maxX) return false;
  } else {
    const invDx = 1 / dx;
    let t1 = (box.minX - x0) * invDx;
    let t2 = (box.maxX - x0) * invDx;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return false;
  }

  if (dy === 0) {
    if (y0 < box.minY || y0 > box.maxY) return false;
  } else {
    const invDy = 1 / dy;
    let t1 = (box.minY - y0) * invDy;
    let t2 = (box.maxY - y0) * invDy;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return false;
  }

  return true;
}
