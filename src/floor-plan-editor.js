/**
 * FloorPlanEditor — 2D CAD floor plan editor facade.
 * Composes PlanDocument (state/history/transforms), SvgRenderer (dirty-flagged SVG layers),
 * d3-zoom/d3-transition pan & zoom, and interactive CAD tool handlers.
 */
import { select, pointer } from 'd3-selection';
import { zoom, zoomIdentity } from 'd3-zoom';
import 'd3-transition';
import {
  distancePointToPoint,
  formatDistance,
  findNearestSnapPoint,
  projectPointToNearestWall,
  pointInBox,
  segmentIntersectsBox,
} from './utils/geometry.js';
import { ALLOWED_SYMBOL_KINDS, MEP_SYMBOL_KINDS, ALLOWED_HVAC_PLACEMENTS, getDefaultSymbolWidth, getSymbolMeta } from './utils/symbol-geometry.js';
import { isTypingInInput } from './ui/shortcuts-overlay.js';
import { PlanDocument } from './editor/plan-document.js';
import { SvgRenderer } from './editor/svg-renderer.js';

export class FloorPlanEditor {
  /**
   * @param {SVGSVGElement} svgElement - The SVG element to render into
   * @param {Object} [settings] - Initial editor settings
   */
  constructor(svgElement, settings = {}) {
    this.svgElement = svgElement;
    this.doc = new PlanDocument(settings);
    this.renderer = new SvgRenderer(svgElement);
    this.svg = this.renderer.svg;
    this.mainGroup = this.renderer.mainGroup;

    this.currentTool = 'select';
    this._spacePressed = false;
    this._spacePanned = false;
    this._chainOriginPt = null;
    this._startPt = null;
    this._isMeasuring = false;

    // Callbacks
    this.onZoomChanged = null;
    this.onHistoryChanged = null;
    this.onPlanMutated = null;
    this.onSelectionChanged = null;
    this.onCalibrationMeasured = null;

    this._renderCtx = {
      currentTool: this.currentTool,
      getZoomScale: () => this._currentTransform?.k || 40,
      onWallHandlePointerDown: (ev, info) => this._handleWallHandlePointerDown(ev, info),
      onSymbolPointerDown: (ev, sym, group) => this._handleSymbolPointerDown(ev, sym, group),
      onSymbolDblClick: (ev, sym) => this._handleSymbolDblClick(ev, sym),
      onNotePointerDown: (ev, note, textElem) => this._handleNotePointerDown(ev, note, textElem),
      onNoteDblClick: (ev, note) => {
        ev.stopPropagation();
        this._showTextInput(ev.clientX, ev.clientY, note.pos, note);
      },
    };

    this._setupZoom();
    this._setupInteraction();
  }

  // Forwarded document properties for full API compatibility
  get floors() { return this.doc.floors; }
  set floors(v) { this.doc.floors = v; }
  get floorHistories() { return this.doc.floorHistories; }
  set floorHistories(v) { this.doc.floorHistories = v; }
  get activeFloorIndex() { return this.doc.activeFloorIndex; }
  set activeFloorIndex(v) { this.doc.activeFloorIndex = v; }
  get scanWalls() { return this.doc.scanWalls; }
  set scanWalls(v) { this.doc.scanWalls = v; this.doc.invalidateCache(); }
  get draftedWalls() { return this.doc.draftedWalls; }
  set draftedWalls(v) { this.doc.draftedWalls = v; this.doc.invalidateCache(); }
  get measurements() { return this.doc.measurements; }
  set measurements(v) { this.doc.measurements = v; this.doc.invalidateCache(); }
  get textNotes() { return this.doc.textNotes; }
  set textNotes(v) { this.doc.textNotes = v; this.doc.invalidateCache(); }
  get symbols() { return this.doc.symbols; }
  set symbols(v) { this.doc.symbols = v; this.doc.invalidateCache(); }
  get rooms() { return this.doc.rooms; }
  set rooms(v) { this.doc.rooms = v; }
  get layers() { return this.doc.layers; }
  get settings() { return this.doc.settings; }
  get selectedItem() { return this.doc.selectedItem; }
  set selectedItem(v) { this.doc.selectedItem = v; }
  get selectedItems() { return this.doc.selectedItems; }
  set selectedItems(v) { this.doc.selectedItems = v; }
  get undoStack() { return this.doc.undoStack; }
  set undoStack(v) { this.doc.undoStack = v; }
  get redoStack() { return this.doc.redoStack; }
  set redoStack(v) { this.doc.redoStack = v; }
  get wallSegments() { return this.doc.getVisibleWalls(); }

  getVisibleWalls() {
    return this.doc.getVisibleWalls();
  }

  setSettings(settings) {
    if (!settings) return;
    const nextUnits = settings.units === 'metric' ? 'metric' : 'imperial';
    const unitsChanged = nextUnits !== this.doc.settings.units;

    const nextShowGrid = typeof settings.showGrid === 'boolean' ? settings.showGrid : this.doc.settings.showGrid;
    const nextShowRooms = typeof settings.showRooms === 'boolean' ? settings.showRooms : this.doc.settings.showRooms;
    if (nextShowGrid !== this.doc.settings.showGrid) this.doc.layers.grid = nextShowGrid;
    if (nextShowRooms !== this.doc.settings.showRooms) this.doc.layers.rooms = nextShowRooms;

    this.doc.settings = {
      units: nextUnits,
      snapAngle: typeof settings.snapAngle === 'number' ? settings.snapAngle : this.doc.settings.snapAngle,
      showGrid: nextShowGrid,
      showRooms: nextShowRooms,
      snapToGeometry: typeof settings.snapToGeometry === 'boolean' ? settings.snapToGeometry : this.doc.settings.snapToGeometry,
      wallThickness: typeof settings.wallThickness === 'number' ? settings.wallThickness : this.doc.settings.wallThickness,
    };

    if (unitsChanged) {
      for (const m of this.doc.measurements) {
        const dist = distancePointToPoint(m.p1, m.p2);
        m.text = formatDistance(dist, this.doc.settings.units);
      }
    }

    this.render();
    this._emitSelection();
  }

  setLayerVisibility(layerKey, visible) {
    if (!(layerKey in this.doc.layers)) return;
    this.doc.layers[layerKey] = Boolean(visible);
    this.doc.invalidateCache();

    if (!this.doc.layers[layerKey]) {
      this.doc.selectedItems = this.doc.selectedItems.filter((item) => {
        if (item.type === 'wall') return item.layer !== layerKey;
        if (layerKey === 'symbols') return item.type !== 'symbol';
        if (layerKey === 'measurements') return item.type !== 'measurement';
        if (layerKey === 'notes') return item.type !== 'text';
        return true;
      });
      this.doc.selectedItem = this.doc.selectedItems[0] || null;
    }

    const dirty = {
      grid: layerKey === 'grid' || layerKey === 'scan' || layerKey === 'drafted',
      rooms: layerKey === 'rooms',
      walls: layerKey === 'scan' || layerKey === 'drafted',
      symbols: layerKey === 'symbols',
      dimensions: layerKey === 'measurements' || layerKey === 'scan' || layerKey === 'drafted',
      notes: layerKey === 'notes',
      handles: true,
    };
    this.render(dirty);
    this._emitSelection();
    if (layerKey === 'scan' || layerKey === 'drafted') {
      this._emitMutated();
    }
  }

  setRooms(rooms = []) {
    this.doc.rooms = Array.isArray(rooms) ? rooms : [];
    this.renderer.renderRooms(this.doc);
  }

  _setupZoom() {
    this.zoom = zoom()
      .scaleExtent([0.01, 1000])
      .filter((event) => {
        if (event.type === 'wheel') return true;
        const isInteractive = event.target && (
          event.target.classList.contains('text-note') ||
          event.target.classList.contains('dimension-text') ||
          event.target.classList.contains('dimension-line') ||
          event.target.classList.contains('wall-handle') ||
          event.target.closest?.('.symbol-group')
        );
        if (isInteractive && !this._spacePressed) {
          return false;
        }
        return this.currentTool === 'pan' || this._spacePressed || event.button === 1;
      })
      .on('zoom', (event) => {
        if (this._spacePressed && event.sourceEvent && event.sourceEvent.type !== 'wheel') {
          this._spacePanned = true;
        }
        this.mainGroup.attr('transform', event.transform);
        this._currentTransform = event.transform;
        if (this.onZoomChanged) {
          this.onZoomChanged(Math.round(event.transform.k * 100));
        }
      });

    this.svg.call(this.zoom);
    this._currentTransform = zoomIdentity;
  }

  _worldSnapRadius() {
    const k = this._currentTransform?.k || 40;
    return Math.max(0.08, Math.min(0.6, 14 / k));
  }

  _resolveSnapAgainst(rawPt, anchorPt = null, altKey = false, snapSegments = this.doc.getVisibleWalls()) {
    if (altKey) {
      return { point: anchorPt ? this._snapPoint(anchorPt, rawPt) : rawPt, kind: null };
    }

    if (this.doc.settings.snapToGeometry) {
      const snap = findNearestSnapPoint(rawPt, snapSegments, {
        snapRadius: this._worldSnapRadius(),
        snapToEndpoints: true,
        snapToMidpoints: true,
        snapToGrid: this.doc.layers.grid,
        gridSize: 0.5,
      });

      if (snap && (snap.kind === 'endpoint' || snap.kind === 'midpoint')) {
        return { point: snap.point, kind: snap.kind };
      }

      if (anchorPt) {
        const anglePt = this._snapPoint(anchorPt, rawPt);
        if (snap && snap.kind === 'grid' && (!this.doc.settings.snapAngle || this.doc.settings.snapAngle <= 0)) {
          return { point: snap.point, kind: 'grid' };
        }
        return { point: anglePt, kind: null };
      }

      if (snap) {
        return { point: snap.point, kind: snap.kind };
      }
    }

    return { point: anchorPt ? this._snapPoint(anchorPt, rawPt) : rawPt, kind: null };
  }

  _resolveSnap(rawPt, anchorPt = null, altKey = false) {
    return this._resolveSnapAgainst(rawPt, anchorPt, altKey, this.doc.getVisibleWalls());
  }

  _emitSelection() {
    if (this.onSelectionChanged) {
      this.onSelectionChanged(this.doc.getSelectionSummary());
    }
  }

  _setSingleSelection(item) {
    this.doc.setSingleSelection(item);
    this._emitSelection();
  }

  getSelectionSummary() {
    return this.doc.getSelectionSummary();
  }

  setSelectedWallLength(newLengthMeters) {
    if (this.doc.selectedItems.length !== 1 || this.doc.selectedItem?.type !== 'wall') return false;
    if (!(newLengthMeters > 0.05)) return false;

    const { layer, index } = this.doc.selectedItem;
    const isScan = layer === 'scan';
    const list = isScan ? this.doc.scanWalls : this.doc.draftedWalls;
    const seg = list[index];
    if (!seg) return false;

    const dx = seg[1][0] - seg[0][0];
    const dy = seg[1][1] - seg[0][1];
    const curLen = Math.hypot(dx, dy);
    if (curLen < 1e-6) return false;

    this.doc.pushUndo(isScan ? { scan: true } : { drafted: true });
    const nextList = isScan ? this.doc.scanWalls : this.doc.draftedWalls;
    const ux = dx / curLen;
    const uy = dy / curLen;
    nextList[index][1] = [seg[0][0] + ux * newLengthMeters, seg[0][1] + uy * newLengthMeters];
    this.doc.invalidateCache();

    this.render({ walls: true, handles: true, dimensions: true, grid: true });
    this._emitHistory();
    this._emitMutated();
    this._emitSelection();
    return true;
  }

  promoteSelectedScanWall() {
    if (this.doc.selectedItems.length !== 1 || this.doc.selectedItem?.type !== 'wall') return false;
    if (this.doc.selectedItem.layer !== 'scan') return false;

    const idx = this.doc.selectedItem.index;
    const seg = this.doc.scanWalls[idx];
    if (!seg) return false;

    this.doc.pushUndo({ scan: true, drafted: true });
    this.doc.scanWalls.splice(idx, 1);
    const newIndex = this.doc.draftedWalls.length;
    this.doc.draftedWalls.push([[seg[0][0], seg[0][1]], [seg[1][0], seg[1][1]]]);
    this.doc.layers.drafted = true;
    this.doc.invalidateCache();
    this._setSingleSelection({ type: 'wall', layer: 'drafted', index: newIndex });
    this.render({ walls: true, handles: true });
    this._emitHistory();
    this._emitMutated();
    return true;
  }

  updateSelectedSymbol(updates = {}) {
    if (this.doc.selectedItems.length !== 1 || this.doc.selectedItem?.type !== 'symbol' || !this.doc.selectedItem.data) {
      return false;
    }
    const symId = this.doc.selectedItem.data.id;
    const sym = this.doc.selectedItem.data;
    const hasW = updates.width !== undefined;
    const hasL = updates.length !== undefined && (sym.kind === 'stairs' || sym.kind === 'shower');
    const hasNote = updates.note !== undefined;
    const hasDisposalUpdate = updates.hasDisposal !== undefined && sym.kind === 'sink';
    const hasPlacementUpdate = updates.placement !== undefined && sym.kind === 'heat_pump';
    const hasPhotoUpdate = updates.photoDataUrl !== undefined;
    if (!hasW && !hasL && !hasNote && !hasDisposalUpdate && !hasPlacementUpdate && !hasPhotoUpdate) return false;

    const isMep = MEP_SYMBOL_KINDS.has(sym.kind);
    const minW = isMep ? 0.15 : 0.3;
    const width = hasW ? Number(updates.width) : sym.width;
    const length = hasL ? Number(updates.length) : sym.length;
    if (hasW && !(width >= minW && width <= 5.0)) return false;
    if (hasL && !(length >= 0.5 && length <= 12.0)) return false;

    this.doc.pushUndo({ symbols: true });
    const liveSym = this.doc.symbols.find((s) => s.id === symId);
    if (!liveSym) return false;
    if (hasW) liveSym.width = width;
    if (hasL) liveSym.length = length;
    if (hasNote) {
      const trimmed = String(updates.note || '').trim();
      if (trimmed) liveSym.note = trimmed;
      else delete liveSym.note;
    }
    if (hasDisposalUpdate) {
      if (updates.hasDisposal) liveSym.hasDisposal = true;
      else delete liveSym.hasDisposal;
    }
    if (hasPlacementUpdate) {
      liveSym.placement = ALLOWED_HVAC_PLACEMENTS.has(updates.placement) ? updates.placement : 'ground';
    }
    if (hasPhotoUpdate) {
      if (typeof updates.photoDataUrl === 'string' && updates.photoDataUrl.startsWith('data:image/')) {
        liveSym.photoDataUrl = updates.photoDataUrl;
      } else {
        delete liveSym.photoDataUrl;
      }
    }
    this._setSingleSelection({ type: 'symbol', data: liveSym });
    this.render({ symbols: true });
    this._emitHistory();
    this._emitMutated();
    return true;
  }

  /**
   * Appends auto-detected symbols (e.g. Mini-Split / In-Wall / Window AC units)
   * without duplicating symbols already placed near the same point. Undoable.
   * @param {Array<Object>} candidates
   * @returns {number} Count of newly added symbols
   */
  addDetectedSymbols(candidates) {
    if (!Array.isArray(candidates) || candidates.length === 0) return 0;
    const toAdd = [];
    for (const c of candidates) {
      if (!c || !ALLOWED_SYMBOL_KINDS.has(c.kind) || !Array.isArray(c.pos)) continue;
      const alreadyExists = this.doc.symbols.some(
        (s) => s.kind === c.kind && Math.hypot(s.pos[0] - c.pos[0], s.pos[1] - c.pos[1]) < 0.4
      );
      if (alreadyExists) continue;
      toAdd.push({
        id: c.id || `s_auto_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: c.kind,
        pos: [c.pos[0], c.pos[1]],
        angle: Number(c.angle) || 0,
        width: Number(c.width) || getDefaultSymbolWidth(c.kind),
        swing: c.swing === -1 ? -1 : 1,
        autoDetected: true,
        ...(c.note ? { note: String(c.note).trim() } : {}),
        ...(c.kind === 'heat_pump' ? { placement: ALLOWED_HVAC_PLACEMENTS.has(c.placement) ? c.placement : 'ground' } : {}),
      });
    }
    if (toAdd.length === 0) return 0;
    this.doc.pushUndo({ symbols: true });
    this.doc.layers.symbols = true;
    this.doc.symbols.push(...toAdd);
    this.doc.invalidateCache();
    this.render({ symbols: true });
    this._emitHistory();
    this._emitMutated();
    return toAdd.length;
  }

  /**
   * Splits the currently selected wall at its midpoint (accessible from Properties Bar).
   */
  splitSelectedWallAtMidpoint() {
    if (this.doc.selectedItems.length !== 1 || this.doc.selectedItem?.type !== 'wall') return false;
    const { layer, index } = this.doc.selectedItem;
    const list = layer === 'scan' ? this.doc.scanWalls : this.doc.draftedWalls;
    const seg = list[index];
    if (!seg) return false;
    const mid = [(seg[0][0] + seg[1][0]) * 0.5, (seg[0][1] + seg[1][1]) * 0.5];
    if (!this.doc.splitWallAt(layer, index, mid)) return false;
    this.render({ walls: true, handles: true });
    this._emitHistory();
    this._emitSelection();
    this._emitMutated();
    return true;
  }

  /**
   * Auto-splits/cleans overlapping walls and T-junctions across visible wall layers.
   */
  cleanWallIntersections(tolerance = 0.05) {
    const added = this.doc.cleanWallIntersections(tolerance);
    if (added > 0) {
      this.render({ walls: true, handles: true });
      this._emitHistory();
      this._emitSelection();
      this._emitMutated();
    }
    return added;
  }

  _findWallLayerAndIndex(worldPt, maxDist = 0.4) {
    let best = null;
    if (this.doc.layers.drafted) {
      const hit = projectPointToNearestWall(worldPt, this.doc.draftedWalls, maxDist);
      if (hit) best = { layer: 'drafted', index: hit.wallIndex, point: hit.point, dist: hit.dist };
    }
    if (this.doc.layers.scan) {
      const hit = projectPointToNearestWall(worldPt, this.doc.scanWalls, best ? best.dist : maxDist);
      if (hit && (!best || hit.dist < best.dist)) {
        best = { layer: 'scan', index: hit.wallIndex, point: hit.point, dist: hit.dist };
      }
    }
    return best;
  }

  _handleWallHandlePointerDown(event, { layer, index, endIdx, handle }) {
    if (event.button !== 0 || this._spacePressed) return;
    event.stopPropagation();
    event.preventDefault();

    const isScan = layer === 'scan';
    const preDragSnapshot = this.doc.captureSnapshot(isScan ? { scan: true } : { drafted: true });
    const list = isScan ? this.doc.scanWalls : this.doc.draftedWalls;
    const seg = list[index];
    if (!seg) return;

    const otherPt = seg[1 - endIdx];
    const otherWalls = this.doc.getVisibleWalls().filter((w) => w !== seg);
    let hasMoved = false;

    const bounds = this.doc.getBounds() || { minX: 0, maxX: 10, minY: 0, maxY: 10 };
    const minDim = Math.min(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) || 5;
    const fontSize = Math.max(0.12, Math.min(0.35, minDim * 0.06));

    const onMove = (moveEv) => {
      hasMoved = true;
      const rawPt = pointer(moveEv, this.mainGroup.node());
      const snapped = this._resolveSnapAgainst(rawPt, otherPt, moveEv.altKey, otherWalls);
      seg[endIdx] = [snapped.point[0], snapped.point[1]];

      // O(1) direct DOM update on the single dragged wall <line> instead of rebuilding all walls!
      if (!this.renderer.updateWallElement(layer, index, seg)) {
        this.renderer.renderWalls(this.doc);
      }
      handle.attr('cx', seg[endIdx][0]).attr('cy', seg[endIdx][1]);

      this.renderer.clearInteraction();
      if (snapped.kind) {
        this.renderer.drawSnapIndicator(snapped.point, snapped.kind, this._currentTransform?.k || 40);
      }

      const dist = distancePointToPoint(seg[0], seg[1]);
      const midX = (seg[0][0] + seg[1][0]) * 0.5;
      const midY = (seg[0][1] + seg[1][1]) * 0.5;
      this.renderer.interactionLayer.append('text')
        .attr('class', 'dimension-text')
        .attr('x', midX)
        .attr('y', midY - 0.2)
        .attr('font-size', fontSize)
        .attr('fill', '#f59e0b')
        .text(formatDistance(dist, this.doc.settings.units));
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      this.renderer.clearInteraction();
      if (hasMoved) {
        this.doc.invalidateCache();
        this.doc.pushSnapshot(preDragSnapshot);
        this._emitHistory();
        this.render({ walls: true, handles: true, dimensions: true, grid: true });
        this._emitMutated();
        this._emitSelection();
      } else {
        // Restore shared reference cleanly when user only clicked without dragging
        if (isScan) this.doc.scanWalls = preDragSnapshot.scanWalls;
        else this.doc.draftedWalls = preDragSnapshot.draftedWalls;
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  _handleSymbolPointerDown(event, sym, group) {
    if (this.currentTool !== 'select' || event.button !== 0 || this._spacePressed) return;
    event.stopPropagation();
    event.preventDefault();

    this._setSingleSelection({ type: 'symbol', data: sym });
    this.renderer.symbolLayer.selectAll('.symbol-group').classed('selected', false);
    group.classed('selected', true);
    this.renderer.renderSelectionHandles(this.doc, this._renderCtx);

    const preDragSnapshot = this.doc.captureSnapshot({ symbols: true });
    const liveSym = this.doc.symbols.find((s) => s.id === sym.id);
    if (!liveSym) return;
    this.doc.setSingleSelection({ type: 'symbol', data: liveSym });

    const visibleWalls = this.doc.getVisibleWalls();
    let hasDragged = false;

    const onMove = (moveEv) => {
      hasDragged = true;
      const worldPt = pointer(moveEv, this.mainGroup.node());
      if (liveSym.kind === 'stairs') {
        liveSym.pos = worldPt;
      } else {
        const hit = projectPointToNearestWall(worldPt, visibleWalls, 0.55);
        if (hit) {
          liveSym.pos = hit.point;
          liveSym.angle = hit.angle;
        } else {
          liveSym.pos = worldPt;
        }
      }
      // Update only this symbol's group instead of rebuilding all symbols
      this.renderer.updateDraggedSymbol(liveSym, this._renderCtx);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (hasDragged) {
        this.doc.invalidateCache();
        this.doc.pushSnapshot(preDragSnapshot);
        this._emitHistory();
        this._emitMutated();
      } else {
        this.doc.symbols = preDragSnapshot.symbols;
        const origSym = this.doc.symbols.find((s) => s.id === sym.id);
        if (origSym) this.doc.setSingleSelection({ type: 'symbol', data: origSym });
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  _handleSymbolDblClick(event, sym) {
    if (this.currentTool !== 'select') return;
    event.stopPropagation();
    const live = this.doc.symbols.find((s) => s.id === sym.id) || sym;
    this._setSingleSelection({ type: 'symbol', data: live });
    this.flipSelectedSymbol();
  }

  _handleNotePointerDown(event, note, textElem) {
    if (this.currentTool !== 'select' || event.button !== 0 || this._spacePressed) return;
    event.stopPropagation();
    event.preventDefault();

    this._setSingleSelection({ type: 'text', data: note });
    this.renderer.labelLayer.selectAll('.text-note').classed('selected', false).attr('fill', '#facc15');
    textElem.classed('selected', true).attr('fill', '#38bdf8');
    this.renderer.renderSelectionHandles(this.doc, this._renderCtx);

    const preDragSnapshot = this.doc.captureSnapshot({ notes: true });
    const liveNote = this.doc.textNotes.find((n) => n.id === note.id);
    if (!liveNote) return;
    this.doc.setSingleSelection({ type: 'text', data: liveNote });

    const startMouseX = event.clientX;
    const startMouseY = event.clientY;
    const startPosX = liveNote.pos[0];
    const startPosY = liveNote.pos[1];
    const scale = this._currentTransform ? this._currentTransform.k : 1;
    let hasDragged = false;

    const onPointerMove = (moveEv) => {
      const dx = (moveEv.clientX - startMouseX) / scale;
      const dy = (moveEv.clientY - startMouseY) / scale;
      if (Math.abs(moveEv.clientX - startMouseX) > 2 || Math.abs(moveEv.clientY - startMouseY) > 2) {
        hasDragged = true;
      }
      liveNote.pos = [startPosX + dx, startPosY + dy];
      textElem.attr('x', liveNote.pos[0]).attr('y', liveNote.pos[1]);
    };

    const onPointerUp = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      if (hasDragged) {
        this.doc.invalidateCache();
        this.doc.pushSnapshot(preDragSnapshot);
        this._emitHistory();
        this._emitMutated();
      } else {
        this.doc.textNotes = preDragSnapshot.textNotes;
        const origNote = this.doc.textNotes.find((n) => n.id === note.id);
        if (origNote) this.doc.setSingleSelection({ type: 'text', data: origNote });
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
  }

  _startMarquee(mode, startWorld, startClient) {
    const startPt = startWorld;
    let currentWorld = startWorld;
    let hasMoved = false;

    const drawBox = () => {
      const minX = Math.min(startPt[0], currentWorld[0]);
      const maxX = Math.max(startPt[0], currentWorld[0]);
      const minY = Math.min(startPt[1], currentWorld[1]);
      const maxY = Math.max(startPt[1], currentWorld[1]);

      this.renderer.clearInteraction();
      this.renderer.interactionLayer.append('rect')
        .attr('class', `marquee-box marquee-${mode}`)
        .attr('x', minX)
        .attr('y', minY)
        .attr('width', Math.max(0, maxX - minX))
        .attr('height', Math.max(0, maxY - minY));
    };

    const onMove = (moveEv) => {
      if (Math.hypot(moveEv.clientX - startClient[0], moveEv.clientY - startClient[1]) > 4) {
        hasMoved = true;
      }
      currentWorld = pointer(moveEv, this.mainGroup.node());
      if (hasMoved) drawBox();
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      this.renderer.clearInteraction();

      if (!hasMoved) {
        if (mode === 'select' && this.doc.selectedItems.length > 0) {
          this._setSingleSelection(null);
          this.render({ walls: true, symbols: true, dimensions: true, notes: true, handles: true });
        }
        return;
      }

      const box = {
        minX: Math.min(startPt[0], currentWorld[0]),
        minY: Math.min(startPt[1], currentWorld[1]),
        maxX: Math.max(startPt[0], currentWorld[0]),
        maxY: Math.max(startPt[1], currentWorld[1]),
      };

      const matchedScanIndices = [];
      if (this.doc.layers.scan) {
        for (let i = 0; i < this.doc.scanWalls.length; i++) {
          if (segmentIntersectsBox(this.doc.scanWalls[i], box)) matchedScanIndices.push(i);
        }
      }
      const matchedDraftedIndices = [];
      if (this.doc.layers.drafted) {
        for (let i = 0; i < this.doc.draftedWalls.length; i++) {
          if (segmentIntersectsBox(this.doc.draftedWalls[i], box)) matchedDraftedIndices.push(i);
        }
      }
      const matchedMeasIds = new Set(
        this.doc.layers.measurements
          ? this.doc.measurements.filter((m) => segmentIntersectsBox([m.p1, m.p2], box)).map((m) => m.id)
          : []
      );
      const matchedTextIds = new Set(
        this.doc.layers.notes
          ? this.doc.textNotes.filter((n) => pointInBox(n.pos, box)).map((n) => n.id)
          : []
      );
      const matchedSymbolIds = new Set(
        this.doc.layers.symbols
          ? this.doc.symbols.filter((s) => pointInBox(s.pos, box)).map((s) => s.id)
          : []
      );

      if (mode === 'select') {
        const list = [];
        for (const idx of matchedScanIndices) list.push({ type: 'wall', layer: 'scan', index: idx });
        for (const idx of matchedDraftedIndices) list.push({ type: 'wall', layer: 'drafted', index: idx });
        for (const m of this.doc.measurements) if (matchedMeasIds.has(m.id)) list.push({ type: 'measurement', data: m });
        for (const n of this.doc.textNotes) if (matchedTextIds.has(n.id)) list.push({ type: 'text', data: n });
        for (const s of this.doc.symbols) if (matchedSymbolIds.has(s.id)) list.push({ type: 'symbol', data: s });
        this.doc.selectedItems = list;
        this.doc.selectedItem = list[0] || null;
        this.render({ walls: true, symbols: true, dimensions: true, notes: true, handles: true });
        this._emitSelection();
      } else if (mode === 'erase') {
        const total =
          matchedScanIndices.length +
          matchedDraftedIndices.length +
          matchedMeasIds.size +
          matchedTextIds.size +
          matchedSymbolIds.size;
        if (total > 0) {
          this.doc.pushUndo({
            scan: matchedScanIndices.length > 0,
            drafted: matchedDraftedIndices.length > 0,
            measurements: matchedMeasIds.size > 0,
            notes: matchedTextIds.size > 0,
            symbols: matchedSymbolIds.size > 0,
          });
          const scanSet = new Set(matchedScanIndices);
          const draftedSet = new Set(matchedDraftedIndices);
          this.doc.scanWalls = this.doc.scanWalls.filter((_, idx) => !scanSet.has(idx));
          this.doc.draftedWalls = this.doc.draftedWalls.filter((_, idx) => !draftedSet.has(idx));
          this.doc.measurements = this.doc.measurements.filter((m) => !matchedMeasIds.has(m.id));
          this.doc.textNotes = this.doc.textNotes.filter((n) => !matchedTextIds.has(n.id));
          this.doc.symbols = this.doc.symbols.filter((s) => !matchedSymbolIds.has(s.id));
          this.doc.invalidateCache();
          this._setSingleSelection(null);
          this.render();
          this._emitHistory();
          this._emitMutated();
        }
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  _setupInteraction() {
    this.svg.on('pointerdown', (event) => {
      if (event.button !== 0 || this._spacePressed) return;

      const targetEl = event.target.closest?.('[data-type]') || event.target;
      const itemType = targetEl.getAttribute?.('data-type');
      const itemId = targetEl.getAttribute?.('data-id');
      const itemIdxAttr = targetEl.getAttribute?.('data-index');
      const itemLayerAttr = targetEl.getAttribute?.('data-layer') || 'drafted';

      // Select Tool
      if (this.currentTool === 'select') {
        if (itemType === 'measurement' && itemId) {
          event.stopPropagation();
          const meas = this.doc.measurements.find((m) => m.id === itemId);
          this._setSingleSelection(meas ? { type: 'measurement', data: meas } : null);
          this.render({ walls: true, symbols: true, dimensions: true, notes: true, handles: true });
        } else if (itemType === 'text' && itemId) {
          event.stopPropagation();
          const note = this.doc.textNotes.find((n) => n.id === itemId);
          this._setSingleSelection(note ? { type: 'text', data: note } : null);
          this.render({ walls: true, symbols: true, dimensions: true, notes: true, handles: true });
        } else if (itemType === 'symbol' && itemId) {
          event.stopPropagation();
          const sym = this.doc.symbols.find((s) => s.id === itemId);
          this._setSingleSelection(sym ? { type: 'symbol', data: sym } : null);
          this.render({ walls: true, symbols: true, dimensions: true, notes: true, handles: true });
        } else if (itemType === 'wall' && itemIdxAttr !== null) {
          event.stopPropagation();
          const idx = parseInt(itemIdxAttr, 10);
          const list = itemLayerAttr === 'scan' ? this.doc.scanWalls : this.doc.draftedWalls;
          if (!Number.isNaN(idx) && list[idx]) {
            this._setSingleSelection({ type: 'wall', layer: itemLayerAttr, index: idx });
            this.render({ walls: true, symbols: true, dimensions: true, notes: true, handles: true });
          }
        } else {
          const worldPt = pointer(event, this.mainGroup.node());
          this._startMarquee('select', worldPt, [event.clientX, event.clientY]);
        }
        return;
      }

      // Split Wall Tool (Phase 3 CAD)
      if (this.currentTool === 'split') {
        const rawPt = pointer(event, this.mainGroup.node());
        const hit = this._findWallLayerAndIndex(rawPt, this._worldSnapRadius() * 1.4);
        if (hit && this.doc.splitWallAt(hit.layer, hit.index, hit.point)) {
          this.renderer.clearInteraction();
          this.render({ walls: true, handles: true });
          this._emitHistory();
          this._emitSelection();
          this._emitMutated();
        }
        return;
      }

      // Erase Tool
      if (this.currentTool === 'erase') {
        if (itemType === 'measurement' && itemId) {
          event.stopPropagation();
          this.doc.pushUndo({ measurements: true });
          this.doc.measurements = this.doc.measurements.filter((m) => m.id !== itemId);
          this.doc.invalidateCache();
          this._setSingleSelection(null);
          this.render({ dimensions: true, handles: true });
          this._emitHistory();
          this._emitMutated();
        } else if (itemType === 'text' && itemId) {
          event.stopPropagation();
          this.doc.pushUndo({ notes: true });
          this.doc.textNotes = this.doc.textNotes.filter((n) => n.id !== itemId);
          this.doc.invalidateCache();
          this._setSingleSelection(null);
          this.render({ notes: true, rooms: true, handles: true });
          this._emitHistory();
          this._emitMutated();
        } else if (itemType === 'symbol' && itemId) {
          event.stopPropagation();
          this.doc.pushUndo({ symbols: true });
          this.doc.symbols = this.doc.symbols.filter((s) => s.id !== itemId);
          this.doc.invalidateCache();
          this._setSingleSelection(null);
          this.render({ symbols: true, handles: true });
          this._emitHistory();
          this._emitMutated();
        } else if (itemType === 'wall' && itemIdxAttr !== null) {
          event.stopPropagation();
          const idx = parseInt(itemIdxAttr, 10);
          const isScan = itemLayerAttr === 'scan';
          const list = isScan ? this.doc.scanWalls : this.doc.draftedWalls;
          if (!Number.isNaN(idx) && idx >= 0 && idx < list.length) {
            this.doc.pushUndo(isScan ? { scan: true } : { drafted: true });
            (isScan ? this.doc.scanWalls : this.doc.draftedWalls).splice(idx, 1);
            this.doc.invalidateCache();
            this._setSingleSelection(null);
            this.render({ walls: true, handles: true, dimensions: true, grid: true });
            this._emitHistory();
            this._emitMutated();
          }
        } else {
          const worldPt = pointer(event, this.mainGroup.node());
          this._startMarquee('erase', worldPt, [event.clientX, event.clientY]);
        }
        return;
      }

      // Text Tool
      if (this.currentTool === 'text') {
        const [wx, wy] = pointer(event, this.mainGroup.node());
        this.doc.layers.notes = true;
        this._showTextInput(event.clientX, event.clientY, [wx, wy]);
        return;
      }

      // Architectural & MEP Utility Symbol Placement
      if (ALLOWED_SYMBOL_KINDS.has(this.currentTool)) {
        const rawPt = pointer(event, this.mainGroup.node());
        const meta = getSymbolMeta(this.currentTool);
        const hit = projectPointToNearestWall(rawPt, this.doc.getVisibleWalls(), 0.55);
        const pos = (meta.wallSnapped && hit) ? hit.point : rawPt;
        const angle = hit ? hit.angle : 0;

        this.doc.pushUndo({ symbols: true });
        this.doc.layers.symbols = true;
        const sym = {
          id: `s_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          kind: this.currentTool,
          pos,
          angle,
          width: getDefaultSymbolWidth(this.currentTool),
          swing: 1,
        };
        if (this.currentTool === 'stairs') sym.length = 2.8;
        if (this.currentTool === 'heat_pump') sym.placement = 'ground';
        this.doc.symbols.push(sym);
        this.doc.invalidateCache();
        this._setSingleSelection({ type: 'symbol', data: sym });
        this.render({ symbols: true, handles: true });
        this._emitHistory();
        this._emitMutated();
        return;
      }

      // Measure, Continuous Polyline Draw, or Calibrate Tools
      if (this.currentTool === 'measure' || this.currentTool === 'draw' || this.currentTool === 'calibrate') {
        const rawPt = pointer(event, this.mainGroup.node());

        if (!this._isMeasuring) {
          const snapped = this._resolveSnap(rawPt, null, event.altKey);
          this._isMeasuring = true;
          this._startPt = snapped.point;
          if (this.currentTool === 'draw') {
            this._chainOriginPt = snapped.point;
          }
        } else {
          const snapped = this._resolveSnap(rawPt, this._startPt, event.altKey);
          const endPt = snapped.point;
          const dist = distancePointToPoint(this._startPt, endPt);

          if (dist < 0.05) {
            this._cancelInteraction();
            return;
          }

          if (this.currentTool === 'calibrate') {
            this._cancelInteraction();
            this.onCalibrationMeasured?.(dist);
            return;
          }

          if (this.currentTool === 'measure') {
            this.doc.pushUndo({ measurements: true });
            this.doc.layers.measurements = true;
            this.doc.measurements.push({
              id: `m_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              p1: this._startPt,
              p2: endPt,
              text: formatDistance(dist, this.doc.settings.units),
            });
            this.doc.invalidateCache();
            this._cancelInteraction();
            this.render({ dimensions: true, grid: true });
          } else if (this.currentTool === 'draw') {
            this.doc.pushUndo({ drafted: true });
            this.doc.layers.drafted = true;
            this.doc.draftedWalls.push([this._startPt, endPt]);
            this.doc.invalidateCache();
            if (this._chainOriginPt && distancePointToPoint(endPt, this._chainOriginPt) < 0.05) {
              this._cancelInteraction();
            } else {
              this._startPt = endPt;
              this._isMeasuring = true;
              this.renderer.clearInteraction();
            }
            this.render({ walls: true, dimensions: true, grid: true });
          }
          this._emitHistory();
          this._emitMutated();
        }
      }
    });

    // Hover snap / ghost symbol / split preview / rubberband with live length + angle HUD
    this.svg.on('pointermove', (event) => {
      if (this._spacePressed) return;
      const rawPt = pointer(event, this.mainGroup.node());

      if (this.currentTool === 'split') {
        this.renderer.clearInteraction();
        const hit = this._findWallLayerAndIndex(rawPt, this._worldSnapRadius() * 1.4);
        if (hit) {
          this.renderer.drawSplitIndicator(hit.point, this._currentTransform?.k || 40);
        }
        return;
      }

      if (ALLOWED_SYMBOL_KINDS.has(this.currentTool)) {
        this.renderer.clearInteraction();
        const meta = getSymbolMeta(this.currentTool);
        const hit = projectPointToNearestWall(rawPt, this.doc.getVisibleWalls(), 0.55);
        const pos = (meta.wallSnapped && hit) ? hit.point : rawPt;
        const angle = hit ? hit.angle : 0;
        this.renderer.drawSymbolShape(
          this.renderer.interactionLayer,
          {
            kind: this.currentTool,
            pos,
            angle,
            width: getDefaultSymbolWidth(this.currentTool),
            length: this.currentTool === 'stairs' ? 2.8 : undefined,
            swing: 1,
          },
          true
        );
        return;
      }

      if (this.currentTool === 'measure' || this.currentTool === 'draw' || this.currentTool === 'calibrate') {
        this.renderer.clearInteraction();

        if (!this._isMeasuring || !this._startPt) {
          const hoverSnap = this._resolveSnap(rawPt, null, event.altKey);
          if (hoverSnap.kind) {
            this.renderer.drawSnapIndicator(hoverSnap.point, hoverSnap.kind, this._currentTransform?.k || 40);
          }
          return;
        }

        const snapped = this._resolveSnap(rawPt, this._startPt, event.altKey);
        const endPt = snapped.point;
        const dist = distancePointToPoint(this._startPt, endPt);
        const angleDeg = Math.round(((Math.atan2(endPt[1] - this._startPt[1], endPt[0] - this._startPt[0]) * 180) / Math.PI + 360) % 360);
        const previewColor = this.currentTool === 'calibrate' ? '#f59e0b' : '#38bdf8';

        this.renderer.interactionLayer.append('line')
          .attr('class', this.currentTool === 'draw' ? 'wall-line' : 'dimension-line')
          .attr('x1', this._startPt[0]).attr('y1', this._startPt[1])
          .attr('x2', endPt[0]).attr('y2', endPt[1])
          .attr('stroke', previewColor)
          .attr('stroke-width', 2)
          .attr('stroke-dasharray', '4 4')
          .attr('vector-effect', 'non-scaling-stroke');

        if (snapped.kind) {
          this.renderer.drawSnapIndicator(endPt, snapped.kind, this._currentTransform?.k || 40);
        }

        const midX = (this._startPt[0] + endPt[0]) * 0.5;
        const midY = (this._startPt[1] + endPt[1]) * 0.5;
        const bounds = this.doc.getBounds() || { minX: 0, maxX: 10, minY: 0, maxY: 10 };
        const minDim = Math.min(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) || 5;
        const fontSize = Math.max(0.12, Math.min(0.35, minDim * 0.06));
        const hudLabel = `${formatDistance(dist, this.doc.settings.units)} · ${angleDeg}°`;

        this.renderer.interactionLayer.append('text')
          .attr('class', 'dimension-text')
          .attr('x', midX)
          .attr('y', midY - 0.2)
          .attr('font-size', fontSize)
          .attr('fill', previewColor)
          .text(hudLabel);
      }
    });

    this.svg.on('contextmenu', (event) => {
      if (this._isMeasuring) {
        event.preventDefault();
        this._cancelInteraction();
      }
    });

    this._onWindowKeyDown = (e) => {
      if (isTypingInInput(e)) return;

      if (e.code === 'Space') {
        if (!this._spacePressed) {
          this._spacePressed = true;
          this._spacePanned = false;
          this.svgElement.style.cursor = 'grab';
        }
        e.preventDefault();
      }

      if (e.key === 'Escape') {
        if (this._isMeasuring) {
          this._cancelInteraction();
        } else if (this.doc.selectedItems.length > 0) {
          this._setSingleSelection(null);
          this.render({ walls: true, symbols: true, dimensions: true, notes: true, handles: true });
        }
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && this.doc.selectedItems.length > 0) {
        e.preventDefault();
        this.deleteSelectedItem();
      }
    };

    this._onWindowKeyUp = (e) => {
      if (e.code === 'Space') {
        const wasPanned = this._spacePanned;
        this._spacePressed = false;
        this._spacePanned = false;
        this.setToolCursor(this.currentTool);

        if (!wasPanned && !isTypingInInput(e) && this.doc.selectedItem?.type === 'symbol') {
          this.flipSelectedSymbol();
        }
      }
    };

    window.addEventListener('keydown', this._onWindowKeyDown);
    window.addEventListener('keyup', this._onWindowKeyUp);
  }

  _showTextInput(screenX, screenY, worldPos, existingNote = null) {
    select('.canvas-text-input').remove();

    const container = select(this.svgElement.parentNode);
    const rect = this.svgElement.getBoundingClientRect();
    const relativeX = Math.max(8, Math.min(rect.width - 180, screenX - rect.left));
    const relativeY = Math.max(8, Math.min(rect.height - 40, screenY - rect.top));

    const input = container.append('input')
      .attr('type', 'text')
      .attr('class', 'canvas-text-input')
      .attr('placeholder', 'Type label & press Enter...')
      .style('left', `${relativeX}px`)
      .style('top', `${relativeY}px`);

    const node = input.node();
    if (existingNote) {
      node.value = existingNote.text;
    }

    setTimeout(() => {
      node.focus();
      node.select();
    }, 50);

    let isCommitted = false;
    const commitText = () => {
      if (isCommitted) return;
      isCommitted = true;
      const val = node.value.trim();
      input.remove();

      if (existingNote) {
        if (val === existingNote.text) return;
        this.doc.pushUndo({ notes: true });
        if (val) {
          const target = this.doc.textNotes.find((n) => n.id === existingNote.id);
          if (target) target.text = val;
        } else {
          this.doc.textNotes = this.doc.textNotes.filter((n) => n.id !== existingNote.id);
          this._setSingleSelection(null);
        }
        this.doc.invalidateCache();
        this.render({ notes: true, rooms: true });
        this._emitHistory();
        this._emitMutated();
      } else if (val) {
        this.doc.pushUndo({ notes: true });
        this.doc.textNotes.push({
          id: `t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          pos: worldPos,
          text: val,
        });
        this.doc.invalidateCache();
        this.render({ notes: true, rooms: true });
        this._emitHistory();
        this._emitMutated();
      }
    };

    input.on('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        commitText();
      } else if (e.key === 'Escape') {
        isCommitted = true;
        input.remove();
      }
    });

    setTimeout(() => {
      input.on('blur', () => commitText());
    }, 300);
  }

  flipSelectedSymbol() {
    if (this.doc.selectedItem?.type !== 'symbol' || !this.doc.selectedItem.data) return false;
    const symId = this.doc.selectedItem.data.id;
    this.doc.pushUndo({ symbols: true });
    const sym = this.doc.symbols.find((s) => s.id === symId);
    if (!sym) return false;
    if (sym.kind === 'door' || MEP_SYMBOL_KINDS.has(sym.kind)) {
      sym.swing = sym.swing === -1 ? 1 : -1;
    } else {
      sym.angle = (sym.angle || 0) + Math.PI / 2;
    }
    this._setSingleSelection({ type: 'symbol', data: sym });
    this.render({ symbols: true });
    this._emitHistory();
    this._emitMutated();
    return true;
  }

  flipSelectedStairsDirection() {
    if (this.doc.selectedItem?.type !== 'symbol' || this.doc.selectedItem.data?.kind !== 'stairs') return false;
    const symId = this.doc.selectedItem.data.id;
    this.doc.pushUndo({ symbols: true });
    const sym = this.doc.symbols.find((s) => s.id === symId);
    if (!sym) return false;
    sym.swing = sym.swing === -1 ? 1 : -1;
    this._setSingleSelection({ type: 'symbol', data: sym });
    this.render({ symbols: true });
    this._emitHistory();
    this._emitMutated();
    return true;
  }

  deleteSelectedItem() {
    if (this.doc.selectedItems.length === 0) return false;

    const scanIndices = new Set();
    const draftedIndices = new Set();
    const measIds = new Set();
    const textIds = new Set();
    const symbolIds = new Set();

    for (const item of this.doc.selectedItems) {
      if (item.type === 'wall' && typeof item.index === 'number') {
        if (item.layer === 'scan') scanIndices.add(item.index);
        else draftedIndices.add(item.index);
      } else if (item.type === 'measurement' && item.data?.id) measIds.add(item.data.id);
      else if (item.type === 'text' && item.data?.id) textIds.add(item.data.id);
      else if (item.type === 'symbol' && item.data?.id) symbolIds.add(item.data.id);
    }

    this.doc.pushUndo({
      scan: scanIndices.size > 0,
      drafted: draftedIndices.size > 0,
      measurements: measIds.size > 0,
      notes: textIds.size > 0,
      symbols: symbolIds.size > 0,
    });

    if (scanIndices.size > 0) this.doc.scanWalls = this.doc.scanWalls.filter((_, idx) => !scanIndices.has(idx));
    if (draftedIndices.size > 0) this.doc.draftedWalls = this.doc.draftedWalls.filter((_, idx) => !draftedIndices.has(idx));
    if (measIds.size > 0) this.doc.measurements = this.doc.measurements.filter((m) => !measIds.has(m.id));
    if (textIds.size > 0) this.doc.textNotes = this.doc.textNotes.filter((n) => !textIds.has(n.id));
    if (symbolIds.size > 0) this.doc.symbols = this.doc.symbols.filter((s) => !symbolIds.has(s.id));

    this.doc.invalidateCache();
    this._setSingleSelection(null);
    this.render();
    this._emitHistory();
    this._emitMutated();
    return true;
  }

  /**
   * Replaces ONLY the 3D-scan wall layer while leaving user-drafted walls untouched.
   * Supports `{ pushUndo, emitMutated }` so high-frequency slice scrubbing can skip
   * expensive room re-detection until slider release.
   */
  replaceScanWalls(newSegments, options = {}) {
    const { pushUndo = true, emitMutated = true } = options;
    if (pushUndo) {
      this.doc.pushUndo({ scan: true });
      this._emitHistory();
    }
    this.doc.scanWalls = (newSegments || []).map((s) => [[s[0][0], s[0][1]], [s[1][0], s[1][1]]]);
    this.doc.invalidateCache();
    if (this.doc.selectedItems.some((i) => i.type === 'wall' && i.layer === 'scan')) {
      this._setSingleSelection(null);
    }
    this.render({ walls: true, grid: true, dimensions: true, handles: true });
    if (emitMutated) {
      this._emitMutated();
    } else {
      this.doc.syncActiveFloorReferences();
    }
  }

  replaceWalls(newSegments, options = {}) {
    this.replaceScanWalls(newSegments, options);
  }

  rotatePlan(angleRad) {
    if (!this.doc.rotatePlan(angleRad)) return false;
    this.render();
    this.fitToView();
    this._emitHistory();
    this._emitSelection();
    this._emitMutated();
    return true;
  }

  autoStraighten() {
    const angle = this.doc.autoStraighten();
    if (Math.abs(angle) < 1e-4) return 0;
    this.render();
    this.fitToView();
    this._emitHistory();
    this._emitSelection();
    this._emitMutated();
    return angle;
  }

  flipPlan(axis) {
    if (!this.doc.flipPlan(axis)) return false;
    this.render();
    this.fitToView();
    this._emitHistory();
    this._emitSelection();
    this._emitMutated();
    return true;
  }

  scalePlan(factor) {
    if (!this.doc.scalePlan(factor)) return false;
    this.render();
    this.fitToView();
    this._emitHistory();
    this._emitSelection();
    this._emitMutated();
    return true;
  }

  setRoomLabel(pos, labelText, existingId = null) {
    const trimmed = (labelText || '').trim();
    if (!trimmed) return;

    this.doc.pushUndo({ notes: true });
    if (existingId) {
      const existing = this.doc.textNotes.find((n) => n.id === existingId);
      if (existing) existing.text = trimmed;
    } else {
      this.doc.textNotes.push({
        id: `t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        pos: [pos[0], pos[1]],
        text: trimmed,
      });
    }
    this.doc.invalidateCache();
    this.render({ notes: true, rooms: true });
    this._emitHistory();
    this._emitMutated();
  }

  insertRoomTemplate(width = 4, height = 3) {
    this.doc.pushUndo({ drafted: true, notes: true });
    const bounds = this.doc.getBounds();
    const offsetX = bounds ? bounds.maxX + 1.5 : 0;
    const offsetY = bounds ? bounds.minY : 0;

    const x0 = offsetX;
    const y0 = offsetY;
    const x1 = offsetX + width;
    const y1 = offsetY + height;

    this.doc.layers.drafted = true;
    this.doc.draftedWalls.push(
      [[x0, y0], [x1, y0]],
      [[x1, y0], [x1, y1]],
      [[x1, y1], [x0, y1]],
      [[x0, y1], [x0, y0]]
    );

    this.doc.textNotes.push({
      id: `t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      pos: [(x0 + x1) / 2, (y0 + y1) / 2],
      text: 'Sample Room',
    });

    this.doc.invalidateCache();
    this._setSingleSelection(null);
    this.render();
    this.fitToView();
    this._emitHistory();
    this._emitMutated();
  }

  clearPlan() {
    this.doc.pushUndo();
    this.doc.scanWalls = [];
    this.doc.draftedWalls = [];
    this.doc.measurements = [];
    this.doc.textNotes = [];
    this.doc.symbols = [];
    this.doc.rooms = [];
    this.doc.invalidateCache();
    this._setSingleSelection(null);
    this.render();
    this._emitHistory();
    this._emitMutated();
  }

  focusPoint(pt) {
    if (!pt) return;
    const rect = this.svgElement.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const k = Math.max(this._currentTransform?.k || 40, 40);
    const transform = zoomIdentity
      .translate(rect.width / 2, rect.height / 2)
      .scale(k)
      .translate(-pt[0], -pt[1]);
    this.svg.transition().duration(350).call(this.zoom.transform, transform);
  }

  _snapPoint(p1, p2) {
    const snapDeg = this.doc.settings.snapAngle;
    if (!snapDeg || snapDeg <= 0) return p2;

    const dx = p2[0] - p1[0];
    const dy = p2[1] - p1[1];
    const dist = Math.hypot(dx, dy);
    if (dist === 0) return p2;

    const angle = Math.atan2(dy, dx);
    const snapInterval = (snapDeg * Math.PI) / 180;
    const snappedAngle = Math.round(angle / snapInterval) * snapInterval;

    return [
      p1[0] + dist * Math.cos(snappedAngle),
      p1[1] + dist * Math.sin(snappedAngle),
    ];
  }

  _cancelInteraction() {
    this._isMeasuring = false;
    this._startPt = null;
    this._chainOriginPt = null;
    this.renderer.clearInteraction();
  }

  _saveActiveFloorIntoArray() {
    this.doc.saveActiveFloorIntoArray();
  }

  setFloorData(floors, options = {}) {
    const { resetHistory = true, activeIndex = 0 } = options;
    this.doc.floors = floors || [];
    if (resetHistory) {
      this.doc.floorHistories = this.doc.floors.map(() => ({ undoStack: [], redoStack: [] }));
      this.doc.undoStack = [];
      this.doc.redoStack = [];
      this._emitHistory();
    } else {
      while (this.doc.floorHistories.length < this.doc.floors.length) {
        this.doc.floorHistories.push({ undoStack: [], redoStack: [] });
      }
    }

    if (this.doc.floors.length > 0) {
      const targetIdx = Math.max(0, Math.min(activeIndex, this.doc.floors.length - 1));
      this.doc.activeFloorIndex = -1;
      this.switchFloor(targetIdx);
    } else {
      this.doc.activeFloorIndex = 0;
      this.doc.scanWalls = [];
      this.doc.draftedWalls = [];
      this.doc.measurements = [];
      this.doc.textNotes = [];
      this.doc.symbols = [];
      this.doc.rooms = [];
      this.doc.invalidateCache();
      this._setSingleSelection(null);
      this.render();
      this._emitMutated();
    }
  }

  switchFloor(index) {
    if (index < 0 || index >= this.doc.floors.length) return;
    if (this.doc.activeFloorIndex >= 0 && this.doc.activeFloorIndex < this.doc.floors.length && this.doc.activeFloorIndex !== index) {
      this.doc.saveActiveFloorIntoArray();
    }

    this.doc.activeFloorIndex = index;
    const floor = this.doc.floors[index];
    const hasSplit = Array.isArray(floor.scanWalls) || Array.isArray(floor.draftedWalls);
    const cloneList = (arr) => (arr || []).map((s) => [[s[0][0], s[0][1]], [s[1][0], s[1][1]]]);

    if (hasSplit) {
      this.doc.scanWalls = cloneList(floor.scanWalls);
      this.doc.draftedWalls = cloneList(floor.draftedWalls);
    } else {
      this.doc.scanWalls = cloneList(floor.segments || floor.walls);
      this.doc.draftedWalls = [];
    }

    this.doc.measurements = (floor.measurements || []).map((m) => ({
      ...m, p1: [m.p1[0], m.p1[1]], p2: [m.p2[0], m.p2[1]],
    }));
    this.doc.textNotes = (floor.textNotes || []).map((n) => ({ ...n, pos: [n.pos[0], n.pos[1]] }));
    this.doc.symbols = (floor.symbols || []).map((s) => ({ ...s, pos: [s.pos[0], s.pos[1]] }));
    this.doc.rooms = floor.rooms || [];

    const hist = this.doc.floorHistories[index] || { undoStack: [], redoStack: [] };
    this.doc.floorHistories[index] = hist;
    this.doc.undoStack = hist.undoStack;
    this.doc.redoStack = hist.redoStack;

    this.doc.invalidateCache();
    this._setSingleSelection(null);
    this.render();
    this.fitToView();
    this._emitHistory();
    this._emitMutated();
  }

  render(dirty = null) {
    this._renderCtx.currentTool = this.currentTool;
    this.renderer.render(this.doc, this._renderCtx, dirty);
  }

  setToolCursor(tool) {
    const cursors = {
      select: 'default',
      pan: 'grab',
      text: 'text',
      draw: 'crosshair',
      split: 'crosshair',
      door: 'crosshair',
      window: 'crosshair',
      archway: 'crosshair',
      stairs: 'crosshair',
      outlet: 'crosshair',
      switch: 'crosshair',
      panel: 'crosshair',
      sink: 'crosshair',
      toilet: 'crosshair',
      shutoff: 'crosshair',
      measure: 'crosshair',
      calibrate: 'crosshair',
      erase: 'pointer',
    };
    this.svgElement.style.cursor = cursors[tool] || 'default';
  }

  setTool(tool) {
    this.currentTool = tool;
    this._renderCtx.currentTool = tool;
    this._cancelInteraction();
    this.setToolCursor(tool);
    this.renderer.renderSelectionHandles(this.doc, this._renderCtx);
  }

  fitToView() {
    requestAnimationFrame(() => {
      const bounds = this.doc.getBounds();
      if (!bounds) return;

      const rect = this.svgElement.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;

      const dataWidth = bounds.maxX - bounds.minX;
      const dataHeight = bounds.maxY - bounds.minY;
      if (dataWidth <= 0 || dataHeight <= 0) return;

      const padding = Math.max(0.5, Math.min(2.0, Math.max(dataWidth, dataHeight) * 0.15));
      const scaleX = rect.width / (dataWidth + padding * 2);
      const scaleY = rect.height / (dataHeight + padding * 2);
      const scale = Math.min(scaleX, scaleY);

      const centerX = (bounds.minX + bounds.maxX) / 2;
      const centerY = (bounds.minY + bounds.maxY) / 2;

      const transform = zoomIdentity
        .translate(rect.width / 2, rect.height / 2)
        .scale(scale)
        .translate(-centerX, -centerY);

      this.svg.transition().duration(400).call(this.zoom.transform, transform);
    });
  }

  zoomIn() {
    this.svg.transition().duration(250).call(this.zoom.scaleBy, 1.3);
  }

  zoomOut() {
    this.svg.transition().duration(250).call(this.zoom.scaleBy, 0.7);
  }

  _emitHistory() {
    if (this.onHistoryChanged) {
      this.onHistoryChanged({
        canUndo: this.doc.undoStack.length > 0,
        canRedo: this.doc.redoStack.length > 0,
      });
    }
  }

  _emitMutated() {
    this.doc.syncActiveFloorReferences();
    if (this.onPlanMutated) {
      this.onPlanMutated(this.doc.getExportData());
    }
  }

  undo() {
    if (!this.doc.undo()) return false;
    this.render();
    this._emitHistory();
    this._emitSelection();
    this._emitMutated();
    return true;
  }

  redo() {
    if (!this.doc.redo()) return false;
    this.render();
    this._emitHistory();
    this._emitSelection();
    this._emitMutated();
    return true;
  }

  getSVGElement() {
    return this.svgElement;
  }

  getExportData() {
    return this.doc.getExportData();
  }

  /**
   * Clean up window keyboard listeners to prevent leaks if editor is unmounted.
   */
  dispose() {
    window.removeEventListener('keydown', this._onWindowKeyDown);
    window.removeEventListener('keyup', this._onWindowKeyUp);
    this.svg.on('.zoom', null);
    this.svg.on('pointerdown', null);
    this.svg.on('pointermove', null);
    this.svg.on('contextmenu', null);
  }
}
