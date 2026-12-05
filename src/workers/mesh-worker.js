/**
 * Web Worker for offloading CPU-intensive 3D cross-section slicing, multi-slice
 * furniture filtering, and 2D room detection off the UI main thread.
 */
import { extractCrossSection, extractMultiSliceCrossSection } from '../cross-section.js';
import { detectRooms } from '../room-detector.js';

let cachedMeshes = [];

self.onmessage = (event) => {
  const { id, type, payload } = event.data || {};
  try {
    if (type === 'setMeshes') {
      cachedMeshes = (payload?.meshes || []).map((m) => ({
        positions: m.positions,
        indices: m.indices,
        triangleCount: m.triangleCount,
        bounds: m.bounds,
        name: m.name,
      }));
      self.postMessage({ id, ok: true, result: { meshCount: cachedMeshes.length } });
      return;
    }

    if (type === 'clearMeshes') {
      cachedMeshes = [];
      self.postMessage({ id, ok: true, result: true });
      return;
    }

    if (type === 'slice') {
      const { sliceHeight, upAxis, simplifyEpsilon = 0, roomTolerance = null } = payload;
      const crossSection = extractCrossSection(cachedMeshes, sliceHeight, upAxis, { simplifyEpsilon });
      const rooms = typeof roomTolerance === 'number'
        ? detectRooms(crossSection.segments, roomTolerance)
        : null;
      self.postMessage({ id, ok: true, result: { crossSection, rooms } });
      return;
    }

    if (type === 'multiSlice') {
      const { floorHeight, upAxis, offsets, minConsensus, simplifyEpsilon = 0, roomTolerance = null } = payload;
      const crossSection = extractMultiSliceCrossSection(cachedMeshes, floorHeight, upAxis, {
        offsets,
        minConsensus,
        simplifyEpsilon,
      });
      const rooms = typeof roomTolerance === 'number'
        ? detectRooms(crossSection.segments, roomTolerance)
        : null;
      self.postMessage({ id, ok: true, result: { crossSection, rooms } });
      return;
    }

    self.postMessage({ id, ok: false, error: `Unknown worker message type: ${type}` });
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
};
