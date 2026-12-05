/**
 * 2D geometry utility barrel — re-exports primitives, graph/cleanup algorithms,
 * CAD snapping helpers, and unit formatting so existing imports stay backwards-compatible.
 */
export { formatFeetInches, formatDistance, formatArea, parseLengthInputMeters } from './units.js';
export {
  lineSegmentIntersectionParams,
  lineSegmentIntersection,
  pointInPolygon,
  polygonArea,
  polygonAreaAndCentroid,
  polygonCentroid,
  polygonInteriorPoint,
  distanceSqPointToSegment,
  distancePointToPoint,
  distancePointToSegment,
  projectTo2D,
  rotatePoint,
  scalePoint,
  flipPoint,
  pointInBox,
  segmentIntersectsBox,
} from './geometry-primitives.js';
export {
  douglasPeucker,
  mergeNearbyPoints,
  splitSegmentsAtIntersections,
  segmentsToPolygons,
  simplifyWallSegments,
  splitSegmentAtPoint,
} from './geometry-graph.js';
export {
  computeDominantWallAngle,
  findNearestSnapPoint,
  projectPointToNearestWall,
} from './geometry-snapping.js';
