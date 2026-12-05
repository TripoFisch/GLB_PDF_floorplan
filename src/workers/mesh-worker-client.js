/**
 * MeshWorkerClient — manages the background 3D slicing Web Worker with
 * transparent synchronous fallback in headless Node/Vitest or environments without Worker.
 */
import { detectRooms } from '../room-detector.js';

let crossSectionModulePromise = null;
function loadCrossSectionModule() {
  return (crossSectionModulePromise ||= import('../cross-section.js'));
}

export class MeshWorkerClient {
  constructor() {
    this._worker = null;
    this._workerFailed = false;
    this._nextId = 1;
    this._pending = new Map();
    this._fallbackMeshes = [];
    this._syncedModelRef = null;
  }

  _ensureWorker() {
    if (this._worker || this._workerFailed) return this._worker;
    if (typeof Worker === 'undefined') {
      this._workerFailed = true;
      return null;
    }

    try {
      const worker = new Worker(new URL('./mesh-worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = (event) => {
        const { id, ok, result, error } = event.data || {};
        const entry = this._pending.get(id);
        if (!entry) return;
        this._pending.delete(id);
        if (ok) entry.resolve(result);
        else entry.reject(new Error(error || 'Worker task failed'));
      };
      worker.onerror = () => {
        this._workerFailed = true;
        this._worker = null;
        for (const entry of this._pending.values()) {
          entry.reject(new Error('Mesh worker crashed; falling back to main thread.'));
        }
        this._pending.clear();
      };
      this._worker = worker;
      return worker;
    } catch {
      this._workerFailed = true;
      return null;
    }
  }

  _call(type, payload) {
    const worker = this._ensureWorker();
    if (!worker) return Promise.reject(new Error('Worker unavailable'));
    return new Promise((resolve, reject) => {
      const id = this._nextId++;
      this._pending.set(id, { resolve, reject });
      worker.postMessage({ id, type, payload });
    });
  }

  /**
   * Syncs extracted mesh arrays into the worker once per loaded 3D model.
   * Copies typed arrays only on initial sync so main-thread modelData stays intact.
   */
  async syncModel(modelData) {
    if (!modelData || !Array.isArray(modelData.meshes)) {
      this._syncedModelRef = null;
      this._fallbackMeshes = [];
      if (this._worker) {
        try { await this._call('clearMeshes', {}); } catch { /* ignore */ }
      }
      return;
    }

    if (this._syncedModelRef === modelData) return;
    this._syncedModelRef = modelData;
    this._fallbackMeshes = modelData.meshes;

    if (this._ensureWorker()) {
      try {
        const lightMeshes = modelData.meshes.map((m) => ({
          positions: m.positions,
          indices: m.indices,
          triangleCount: m.triangleCount,
          bounds: m.bounds,
          name: m.name,
        }));
        await this._call('setMeshes', { meshes: lightMeshes });
      } catch {
        this._workerFailed = true;
        this._worker = null;
      }
    }
  }

  /**
   * Slices the synced 3D model at `sliceHeight` off the main thread when Worker is available.
   */
  async slice(modelData, sliceHeight, upAxis, { simplifyEpsilon = 0, roomTolerance = null } = {}) {
    await this.syncModel(modelData);

    if (this._worker && !this._workerFailed) {
      try {
        return await this._call('slice', { sliceHeight, upAxis, simplifyEpsilon, roomTolerance });
      } catch {
        // Fall through cleanly to main-thread execution
      }
    }

    const { extractCrossSection } = await loadCrossSectionModule();
    const crossSection = extractCrossSection(this._fallbackMeshes, sliceHeight, upAxis, { simplifyEpsilon });
    const rooms = typeof roomTolerance === 'number'
      ? detectRooms(crossSection.segments, roomTolerance)
      : null;
    return { crossSection, rooms };
  }

  /**
   * Runs multi-slice furniture filtering across multiple heights above `floorHeight`.
   */
  async multiSlice(modelData, floorHeight, upAxis, options = {}) {
    await this.syncModel(modelData);

    if (this._worker && !this._workerFailed) {
      try {
        return await this._call('multiSlice', { floorHeight, upAxis, ...options });
      } catch {
        // Fall through cleanly to main-thread execution
      }
    }

    const { extractMultiSliceCrossSection } = await loadCrossSectionModule();
    const crossSection = extractMultiSliceCrossSection(this._fallbackMeshes, floorHeight, upAxis, options);
    const rooms = typeof options.roomTolerance === 'number'
      ? detectRooms(crossSection.segments, options.roomTolerance)
      : null;
    return { crossSection, rooms };
  }

  dispose() {
    if (this._worker) {
      this._worker.terminate();
      this._worker = null;
    }
    this._pending.clear();
  }
}

export const meshWorkerClient = new MeshWorkerClient();
