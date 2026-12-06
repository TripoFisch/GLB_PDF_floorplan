/**
 * PlanDocument — pure data model, layer state, copy-on-write Undo/Redo history,
 * bounds caching, and geometric mutations for the 2D floor plan editor.
 * Zero DOM/D3 dependencies so it can be unit-tested directly in Node.
 */
import {
  distancePointToPoint,
  formatDistance,
  computeDominantWallAngle,
  rotatePoint,
  scalePoint,
  flipPoint,
  splitSegmentAtPoint,
  splitSegmentsAtIntersections,
} from '../utils/geometry.js';
import { getDefaultSymbolWidth } from '../utils/symbol-geometry.js';

const MAX_UNDO_STEPS = 50;

const cloneWallList = (arr) =>
  (arr || []).map((s) => [[s[0][0], s[0][1]], [s[1][0], s[1][1]]]);
const cloneMeasurements = (arr) =>
  (arr || []).map((m) => ({ ...m, p1: [m.p1[0], m.p1[1]], p2: [m.p2[0], m.p2[1]] }));
const cloneTextNotes = (arr) =>
  (arr || []).map((n) => ({ ...n, pos: [n.pos[0], n.pos[1]] }));
const cloneSymbols = (arr) =>
  (arr || []).map((s) => ({ ...s, pos: [s.pos[0], s.pos[1]] }));

export class PlanDocument {
  constructor(settings = {}) {
    this.floors = [];
    this.floorHistories = [];
    this.activeFloorIndex = 0;

    this.scanWalls = [];
    this.draftedWalls = [];
    this.measurements = [];
    this.textNotes = [];
    this.symbols = [];
    this.rooms = [];

    this.layers = {
      scan: true,
      drafted: true,
      rooms: typeof settings.showRooms === 'boolean' ? settings.showRooms : true,
      symbols: true,
      measurements: true,
      notes: true,
      grid: typeof settings.showGrid === 'boolean' ? settings.showGrid : true,
    };

    this.settings = {
      units: settings.units || 'imperial',
      snapAngle: typeof settings.snapAngle === 'number' ? settings.snapAngle : 45,
      showGrid: typeof settings.showGrid === 'boolean' ? settings.showGrid : true,
      showRooms: typeof settings.showRooms === 'boolean' ? settings.showRooms : true,
      snapToGeometry: typeof settings.snapToGeometry === 'boolean' ? settings.snapToGeometry : true,
      wallThickness: typeof settings.wallThickness === 'number' ? settings.wallThickness : 0,
    };

    this.selectedItem = null;
    this.selectedItems = [];
    this.undoStack = [];
    this.redoStack = [];

    this._boundsCache = null;
    this._boundsDirty = true;
    this._visibleWallsCache = null;
    this._visibleWallsDirty = true;
  }

  invalidateCache() {
    this._boundsDirty = true;
    this._visibleWallsDirty = true;
  }

  getVisibleWalls() {
    if (!this._visibleWallsDirty && this._visibleWallsCache) {
      return this._visibleWallsCache;
    }
    const out = [];
    if (this.layers.scan) {
      for (let i = 0; i < this.scanWalls.length; i++) out.push(this.scanWalls[i]);
    }
    if (this.layers.drafted) {
      for (let i = 0; i < this.draftedWalls.length; i++) out.push(this.draftedWalls[i]);
    }
    this._visibleWallsCache = out;
    this._visibleWallsDirty = false;
    return out;
  }

  getBounds() {
    if (!this._boundsDirty) return this._boundsCache;

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let hasData = false;

    const walls = this.getVisibleWalls();
    for (let i = 0; i < walls.length; i++) {
      const seg = walls[i];
      const a = seg[0];
      const b = seg[1];
      if (a[0] < minX) minX = a[0];
      if (b[0] < minX) minX = b[0];
      if (a[0] > maxX) maxX = a[0];
      if (b[0] > maxX) maxX = b[0];
      if (a[1] < minY) minY = a[1];
      if (b[1] < minY) minY = b[1];
      if (a[1] > maxY) maxY = a[1];
      if (b[1] > maxY) maxY = b[1];
      hasData = true;
    }

    if (this.layers.measurements) {
      for (let i = 0; i < this.measurements.length; i++) {
        const m = this.measurements[i];
        minX = Math.min(minX, m.p1[0], m.p2[0]);
        minY = Math.min(minY, m.p1[1], m.p2[1]);
        maxX = Math.max(maxX, m.p1[0], m.p2[0]);
        maxY = Math.max(maxY, m.p1[1], m.p2[1]);
        hasData = true;
      }
    }

    if (this.layers.notes) {
      for (let i = 0; i < this.textNotes.length; i++) {
        const p = this.textNotes[i].pos;
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[1] > maxY) maxY = p[1];
        hasData = true;
      }
    }

    if (this.layers.symbols) {
      for (let i = 0; i < this.symbols.length; i++) {
        const p = this.symbols[i].pos;
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[1] > maxY) maxY = p[1];
        hasData = true;
      }
    }

    this._boundsCache = hasData ? { minX, minY, maxX, maxY } : null;
    this._boundsDirty = false;
    return this._boundsCache;
  }

  /**
   * Copy-on-write snapshot: stores current immutable array references and detaches ONLY
   * the layers marked for upcoming mutation so unchanged layers (e.g. large scanWalls)
   * are never serialized or cloned.
   * @param {{ scan?: boolean, drafted?: boolean, measurements?: boolean, notes?: boolean, symbols?: boolean }} [willMutate]
   */
  captureSnapshot(willMutate = null) {
    const snap = {
      scanWalls: this.scanWalls,
      draftedWalls: this.draftedWalls,
      measurements: this.measurements,
      textNotes: this.textNotes,
      symbols: this.symbols,
    };

    const all = !willMutate;
    if (all || willMutate.scan) this.scanWalls = cloneWallList(this.scanWalls);
    if (all || willMutate.drafted) this.draftedWalls = cloneWallList(this.draftedWalls);
    if (all || willMutate.measurements) this.measurements = cloneMeasurements(this.measurements);
    if (all || willMutate.notes) this.textNotes = cloneTextNotes(this.textNotes);
    if (all || willMutate.symbols) this.symbols = cloneSymbols(this.symbols);

    return snap;
  }

  pushUndo(willMutate = null) {
    const snap = this.captureSnapshot(willMutate);
    this.undoStack.push(snap);
    this.redoStack = [];
    if (this.undoStack.length > MAX_UNDO_STEPS) {
      this.undoStack.shift();
    }
  }

  pushSnapshot(snapshot) {
    this.undoStack.push(snapshot);
    this.redoStack = [];
    if (this.undoStack.length > MAX_UNDO_STEPS) {
      this.undoStack.shift();
    }
  }

  undo() {
    if (this.undoStack.length === 0) return false;
    this.redoStack.push({
      scanWalls: this.scanWalls,
      draftedWalls: this.draftedWalls,
      measurements: this.measurements,
      textNotes: this.textNotes,
      symbols: this.symbols,
    });
    const prev = this.undoStack.pop();
    this.scanWalls = prev.scanWalls || [];
    this.draftedWalls = prev.draftedWalls || [];
    this.measurements = prev.measurements || [];
    this.textNotes = prev.textNotes || [];
    this.symbols = prev.symbols || [];
    this.setSingleSelection(null);
    this.invalidateCache();
    return true;
  }

  redo() {
    if (this.redoStack.length === 0) return false;
    this.undoStack.push({
      scanWalls: this.scanWalls,
      draftedWalls: this.draftedWalls,
      measurements: this.measurements,
      textNotes: this.textNotes,
      symbols: this.symbols,
    });
    const next = this.redoStack.pop();
    this.scanWalls = next.scanWalls || [];
    this.draftedWalls = next.draftedWalls || [];
    this.measurements = next.measurements || [];
    this.textNotes = next.textNotes || [];
    this.symbols = next.symbols || [];
    this.setSingleSelection(null);
    this.invalidateCache();
    return true;
  }

  setSingleSelection(item) {
    this.selectedItem = item;
    this.selectedItems = item ? [item] : [];
  }

  isItemSelected(type, idOrIdx, layer = null) {
    for (let i = 0; i < this.selectedItems.length; i++) {
      const item = this.selectedItems[i];
      if (item.type !== type) continue;
      if (type === 'wall') {
        if (item.index === idOrIdx && item.layer === layer) return true;
      } else if (item.data?.id === idOrIdx) {
        return true;
      }
    }
    return false;
  }

  getSelectionSummary() {
    if (this.selectedItems.length === 0) return null;
    if (this.selectedItems.length > 1) {
      return { kind: 'multi', count: this.selectedItems.length };
    }
    const item = this.selectedItems[0];
    if (item.type === 'wall') {
      const list = item.layer === 'scan' ? this.scanWalls : this.draftedWalls;
      const seg = list[item.index];
      if (!seg) return null;
      return {
        kind: 'wall',
        layer: item.layer,
        index: item.index,
        length: distancePointToPoint(seg[0], seg[1]),
      };
    }
    if (item.type === 'symbol' && item.data) {
      return {
        kind: 'symbol',
        id: item.data.id,
        symbolKind: item.data.kind,
        width: item.data.width || getDefaultSymbolWidth(item.data.kind),
        length: item.data.kind === 'stairs' ? (item.data.length || 2.8) : (item.data.kind === 'shower' ? (item.data.length || item.data.width || 0.95) : undefined),
        swing: item.data.swing === -1 ? -1 : 1,
        note: item.data.note || '',
        hasDisposal: Boolean(item.data.hasDisposal),
        placement: item.data.placement || (item.data.kind === 'heat_pump' ? 'ground' : ''),
        photoDataUrl: item.data.photoDataUrl || '',
        autoDetected: Boolean(item.data.autoDetected),
      };
    }
    if (item.type === 'measurement' && item.data) {
      return { kind: 'measurement', id: item.data.id, text: item.data.text };
    }
    if (item.type === 'text' && item.data) {
      return { kind: 'text', id: item.data.id, text: item.data.text };
    }
    return null;
  }

  /**
   * Unified geometric transform across all 5 plan layers.
   */
  _transformPlan(pointFn, symbolFn, reformatMeasurements = false) {
    this.pushUndo();
    this.scanWalls = this.scanWalls.map(([a, b]) => [pointFn(a), pointFn(b)]);
    this.draftedWalls = this.draftedWalls.map(([a, b]) => [pointFn(a), pointFn(b)]);
    this.measurements = this.measurements.map((m) => {
      const p1 = pointFn(m.p1);
      const p2 = pointFn(m.p2);
      return reformatMeasurements
        ? { ...m, p1, p2, text: formatDistance(distancePointToPoint(p1, p2), this.settings.units) }
        : { ...m, p1, p2 };
    });
    this.textNotes = this.textNotes.map((n) => ({ ...n, pos: pointFn(n.pos) }));
    this.symbols = this.symbols.map((s) => symbolFn(s, pointFn(s.pos)));
    this.setSingleSelection(null);
    this.invalidateCache();
    return true;
  }

  rotatePlan(angleRad) {
    const bounds = this.getBounds();
    if (!bounds || !angleRad) return false;
    const center = [(bounds.minX + bounds.maxX) * 0.5, (bounds.minY + bounds.maxY) * 0.5];
    const cos = Math.cos(angleRad);
    const sin = Math.sin(angleRad);
    return this._transformPlan(
      (pt) => rotatePoint(pt, center, angleRad, cos, sin),
      (s, pos) => ({ ...s, pos, angle: (s.angle || 0) + angleRad })
    );
  }

  autoStraighten() {
    const angle = computeDominantWallAngle(this.getVisibleWalls());
    if (Math.abs(angle) < 1e-4) return 0;
    this.rotatePlan(angle);
    return angle;
  }

  flipPlan(axis) {
    const bounds = this.getBounds();
    if (!bounds) return false;
    const center = [(bounds.minX + bounds.maxX) * 0.5, (bounds.minY + bounds.maxY) * 0.5];
    return this._transformPlan(
      (pt) => flipPoint(pt, center, axis),
      (s, pos) => ({
        ...s,
        pos,
        angle: axis === 'x' ? Math.PI - (s.angle || 0) : -(s.angle || 0),
        swing: (s.swing || 1) * -1,
      })
    );
  }

  scalePlan(factor) {
    const bounds = this.getBounds();
    if (!bounds || !(factor > 0)) return false;
    const center = [(bounds.minX + bounds.maxX) * 0.5, (bounds.minY + bounds.maxY) * 0.5];
    return this._transformPlan(
      (pt) => scalePoint(pt, center, factor),
      (s, pos) => {
        const scaled = {
          ...s,
          pos,
          width: (s.width || getDefaultSymbolWidth(s.kind)) * factor,
        };
        if (s.kind === 'stairs') scaled.length = (s.length || 2.8) * factor;
        return scaled;
      },
      true
    );
  }

  /**
   * Splits a wall segment in `layer` at `index` at the projected `worldPoint`.
   */
  splitWallAt(layer, index, worldPoint) {
    const isScan = layer === 'scan';
    const list = isScan ? this.scanWalls : this.draftedWalls;
    const seg = list[index];
    if (!seg) return false;

    const pieces = splitSegmentAtPoint(seg, worldPoint, 0.08);
    if (!pieces) return false;

    this.pushUndo(isScan ? { scan: true } : { drafted: true });
    const targetList = isScan ? this.scanWalls : this.draftedWalls;
    targetList.splice(index, 1, pieces[0], pieces[1]);
    this.setSingleSelection(null);
    this.invalidateCache();
    return true;
  }

  /**
   * Auto-splits all walls at T-junctions and crossing intersections so overlapping walls trim cleanly.
   */
  cleanWallIntersections(tolerance = 0.05) {
    const totalBefore = this.scanWalls.length + this.draftedWalls.length;
    if (totalBefore < 2) return 0;

    const nextScan = this.layers.scan ? splitSegmentsAtIntersections(this.scanWalls, tolerance) : this.scanWalls;
    const nextDrafted = this.layers.drafted ? splitSegmentsAtIntersections(this.draftedWalls, tolerance) : this.draftedWalls;
    const added = (nextScan.length - this.scanWalls.length) + (nextDrafted.length - this.draftedWalls.length);
    if (added <= 0) return 0;

    this.pushUndo({ scan: this.layers.scan, drafted: this.layers.drafted });
    this.scanWalls = nextScan;
    this.draftedWalls = nextDrafted;
    this.setSingleSelection(null);
    this.invalidateCache();
    return added;
  }

  saveActiveFloorIntoArray() {
    const current = this.floors[this.activeFloorIndex];
    if (!current) return;
    current.scanWalls = cloneWallList(this.scanWalls);
    current.draftedWalls = cloneWallList(this.draftedWalls);
    const visible = this.getVisibleWalls();
    current.segments = visible;
    current.walls = visible;
    current.measurements = cloneMeasurements(this.measurements);
    current.textNotes = cloneTextNotes(this.textNotes);
    current.symbols = cloneSymbols(this.symbols);
    current.bounds = this.getBounds() || current.bounds;
    this.floorHistories[this.activeFloorIndex] = {
      undoStack: this.undoStack,
      redoStack: this.redoStack,
    };
  }

  syncActiveFloorReferences() {
    const current = this.floors[this.activeFloorIndex];
    if (!current) return;
    const visible = this.getVisibleWalls();
    current.scanWalls = this.scanWalls;
    current.draftedWalls = this.draftedWalls;
    current.segments = visible;
    current.walls = visible;
    current.measurements = this.measurements;
    current.textNotes = this.textNotes;
    current.symbols = this.symbols;
    current.bounds = this.getBounds() || current.bounds;
  }

  getExportData() {
    return {
      walls: this.getVisibleWalls(),
      scanWalls: this.scanWalls,
      draftedWalls: this.draftedWalls,
      measurements: this.layers.measurements ? this.measurements : [],
      textNotes: this.layers.notes ? this.textNotes : [],
      symbols: this.layers.symbols ? this.symbols : [],
      bounds: this.getBounds(),
    };
  }
}
