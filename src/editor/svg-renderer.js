/**
 * SvgRenderer — dirty-flagged SVG layer renderer for the 2D CAD canvas.
 * - Uses a single SVG <pattern> rect for the 1m reference grid (1 DOM node vs ~600 lines)
 * - Supports optional architectural wall thickness rendering
 * - Supports O(1) direct attribute updates while dragging wall handles or notes
 * - Consumes unified computeSymbolGeometry() so symbols match PDF/SVG/DXF exports
 */
import { select } from 'd3-selection';
import { formatDistance, formatArea } from '../utils/geometry.js';
import { computeSymbolGeometry, MEP_SYMBOL_KINDS } from '../utils/symbol-geometry.js';
import { resolveRoomLabels } from '../room-detector.js';

const ALL_LAYERS = {
  grid: true,
  rooms: true,
  walls: true,
  symbols: true,
  dimensions: true,
  notes: true,
  handles: true,
};

export class SvgRenderer {
  constructor(svgElement) {
    this.svgElement = svgElement;
    this.svg = select(svgElement);
    this._setupDefsAndLayers();
  }

  _setupDefsAndLayers() {
    this.defs = this.svg.append('defs');
    const pattern = this.defs.append('pattern')
      .attr('id', 'editor-grid-pattern')
      .attr('width', 1)
      .attr('height', 1)
      .attr('patternUnits', 'userSpaceOnUse');
    pattern.append('path')
      .attr('d', 'M 1 0 L 0 0 0 1')
      .attr('fill', 'none')
      .attr('stroke', '#1e293b')
      .attr('stroke-width', 0.02);

    this.mainGroup = this.svg.append('g').attr('class', 'main-group');
    this.gridLayer = this.mainGroup.append('g').attr('class', 'grid-layer');
    this.roomLayer = this.mainGroup.append('g').attr('class', 'room-layer');
    this.wallLayer = this.mainGroup.append('g').attr('class', 'wall-layer');
    this.symbolLayer = this.mainGroup.append('g').attr('class', 'symbol-layer');
    this.dimensionLayer = this.mainGroup.append('g').attr('class', 'dimension-layer');
    this.labelLayer = this.mainGroup.append('g').attr('class', 'label-layer');
    this.handleLayer = this.mainGroup.append('g').attr('class', 'handle-layer');
    this.interactionLayer = this.mainGroup.append('g').attr('class', 'interaction-layer');
  }

  /**
   * Render all or a subset of layers specified in `dirty`.
   */
  render(doc, ctx, dirty = ALL_LAYERS) {
    const flags = dirty || ALL_LAYERS;
    const bounds = doc.getBounds();

    if (flags.grid) this.renderGrid(doc, bounds);
    if (flags.rooms) this.renderRooms(doc, bounds);
    if (flags.walls) this.renderWalls(doc);
    if (flags.symbols) this.renderSymbols(doc, ctx);
    if (flags.dimensions) this.renderDimensions(doc, bounds);
    if (flags.notes) this.renderTextNotes(doc, bounds, ctx);
    if (flags.handles) this.renderSelectionHandles(doc, ctx);
  }

  renderGrid(doc, bounds = doc.getBounds()) {
    this.gridLayer.selectAll('*').remove();
    if (!doc.layers.grid || !bounds) return;

    const startX = Math.floor(bounds.minX) - 2;
    const startY = Math.floor(bounds.minY) - 2;
    const width = Math.ceil(bounds.maxX) - startX + 2;
    const height = Math.ceil(bounds.maxY) - startY + 2;
    if (width > 300 || height > 300) return;

    this.gridLayer.append('rect')
      .attr('x', startX)
      .attr('y', startY)
      .attr('width', width)
      .attr('height', height)
      .attr('fill', 'url(#editor-grid-pattern)');
  }

  renderRooms(doc, bounds = doc.getBounds()) {
    this.roomLayer.selectAll('*').remove();
    if (!doc.layers.rooms || !doc.rooms || doc.rooms.length === 0) return;

    const fills = [
      'rgba(56, 189, 248, 0.08)',
      'rgba(16, 185, 129, 0.08)',
      'rgba(139, 92, 246, 0.08)',
      'rgba(245, 158, 11, 0.08)',
    ];

    const b = bounds || { minX: 0, maxX: 10, minY: 0, maxY: 10 };
    const minDim = Math.min(b.maxX - b.minX, b.maxY - b.minY) || 5;
    const fontSize = Math.max(0.12, Math.min(0.32, minDim * 0.055));
    const labeledRooms = resolveRoomLabels(doc.rooms, doc.textNotes);

    labeledRooms.forEach((room, idx) => {
      if (!room.polygon || room.polygon.length < 3) return;
      const pts = room.polygon.map(([x, y]) => `${x},${y}`).join(' ');
      this.roomLayer.append('polygon')
        .attr('class', 'room-polygon')
        .attr('points', pts)
        .attr('fill', fills[idx % fills.length]);

      const anchor = room.interiorPoint || room.centroid;
      if (!anchor) return;

      if (!room.hasManualNote) {
        this.roomLayer.append('text')
          .attr('class', 'room-overlay-label')
          .attr('x', anchor[0])
          .attr('y', anchor[1] - fontSize * 0.35)
          .attr('font-size', fontSize)
          .text(room.displayName);
      }

      this.roomLayer.append('text')
        .attr('class', 'room-overlay-area')
        .attr('x', anchor[0])
        .attr('y', anchor[1] + (room.hasManualNote ? fontSize * 1.35 : fontSize * 0.9))
        .attr('font-size', fontSize * 0.82)
        .text(formatArea(room.area, doc.settings.units));
    });
  }

  renderWalls(doc) {
    this.wallLayer.selectAll('*').remove();
    const thickness = doc.settings.wallThickness || 0;
    const useThick = thickness > 0;

    const appendLayer = (list, layerName, cls) => {
      const sel = this.wallLayer.selectAll(`.${cls}`)
        .data(list)
        .enter()
        .append('line')
        .attr('class', (_, i) => `wall-line ${cls}${useThick ? ' wall-thick' : ''}${doc.isItemSelected('wall', i, layerName) ? ' selected' : ''}`)
        .attr('data-type', 'wall')
        .attr('data-layer', layerName)
        .attr('data-index', (_, i) => i)
        .attr('x1', (d) => d[0][0])
        .attr('y1', (d) => d[0][1])
        .attr('x2', (d) => d[1][0])
        .attr('y2', (d) => d[1][1]);

      if (useThick) {
        sel.style('stroke-width', `${thickness}px`).style('vector-effect', 'none');
      }
    };

    if (doc.layers.scan) appendLayer(doc.scanWalls, 'scan', 'wall-scan');
    if (doc.layers.drafted) appendLayer(doc.draftedWalls, 'drafted', 'wall-drafted');
  }

  /**
   * O(1) DOM update for a single wall segment while dragging its handle.
   */
  updateWallElement(layer, index, seg) {
    const el = this.wallLayer.node()?.querySelector(`line[data-layer="${layer}"][data-index="${index}"]`);
    if (!el) return false;
    el.setAttribute('x1', String(seg[0][0]));
    el.setAttribute('y1', String(seg[0][1]));
    el.setAttribute('x2', String(seg[1][0]));
    el.setAttribute('y2', String(seg[1][1]));
    return true;
  }

  renderSelectionHandles(doc, ctx) {
    this.handleLayer.selectAll('*').remove();
    if (ctx.currentTool !== 'select' || doc.selectedItems.length !== 1 || doc.selectedItem?.type !== 'wall') {
      return;
    }

    const { layer, index } = doc.selectedItem;
    const list = layer === 'scan' ? doc.scanWalls : doc.draftedWalls;
    const seg = list[index];
    if (!seg) return;

    const r = Math.max(0.06, Math.min(0.24, 6 / (ctx.getZoomScale() || 40)));

    [0, 1].forEach((endIdx) => {
      const pt = seg[endIdx];
      const handle = this.handleLayer.append('circle')
        .attr('class', 'wall-handle')
        .attr('cx', pt[0])
        .attr('cy', pt[1])
        .attr('r', r);

      handle.on('pointerdown', (event) => {
        ctx.onWallHandlePointerDown(event, { layer, index, seg, endIdx, handle });
      });
    });
  }

  drawSymbolShape(parentLayer, sym, isPreview = false, isSelected = false) {
    const geom = computeSymbolGeometry(sym);

    const g = parentLayer.append('g')
      .attr('class', `symbol-group symbol-${geom.kind} symbol-trade-${geom.trade}${isSelected ? ' selected' : ''}${isPreview ? ' preview' : ''}`)
      .attr('data-type', isPreview ? null : 'symbol')
      .attr('data-id', isPreview ? null : sym.id);

    const tag = (el) => el.attr('data-type', isPreview ? null : 'symbol').attr('data-id', isPreview ? null : sym.id);

    if (MEP_SYMBOL_KINDS.has(geom.kind)) {
      const strokeColor = geom.trade === 'electrical'
        ? '#f59e0b'
        : geom.trade === 'hvac'
          ? '#a855f7'
          : '#06b6d4';
      const fillColor = geom.trade === 'electrical'
        ? 'rgba(245, 158, 11, 0.32)'
        : geom.trade === 'hvac'
          ? 'rgba(168, 85, 247, 0.28)'
          : 'rgba(6, 182, 212, 0.28)';

      for (const poly of geom.polygons || []) {
        tag(g.append('polygon'))
          .attr('class', 'symbol-mep-shape')
          .attr('points', poly.points.map(([x, y]) => `${x},${y}`).join(' '))
          .attr('fill', poly.filled ? strokeColor : fillColor)
          .attr('stroke', strokeColor);
      }
      for (const [a, b] of geom.lines || []) {
        tag(g.append('line'))
          .attr('class', 'symbol-mep-line')
          .attr('x1', a[0]).attr('y1', a[1])
          .attr('x2', b[0]).attr('y2', b[1])
          .attr('stroke', strokeColor);
      }
      for (const c of geom.circles || []) {
        tag(g.append('circle'))
          .attr('class', 'symbol-mep-shape')
          .attr('cx', c.center[0]).attr('cy', c.center[1])
          .attr('r', c.radius)
          .attr('fill', c.filled ? strokeColor : fillColor)
          .attr('stroke', strokeColor);
      }
      const labelText = geom.label || sym.note;
      const labelAnchor = geom.labelPos || (sym.note ? geom.center : null);
      if (labelText && labelAnchor) {
        tag(g.append('text'))
          .attr('class', 'symbol-mep-label')
          .attr('x', labelAnchor[0])
          .attr('y', labelAnchor[1])
          .attr('font-size', Math.max(0.11, Math.min(0.22, geom.width * 0.42)))
          .attr('fill', strokeColor)
          .text(labelText);
      }
      if (sym.photoDataUrl && geom.center) {
        tag(g.append('circle'))
          .attr('class', 'symbol-photo-badge')
          .attr('cx', geom.center[0] + Math.max(0.14, geom.width * 0.35))
          .attr('cy', geom.center[1] - Math.max(0.14, geom.width * 0.35))
          .attr('r', 0.08)
          .attr('fill', '#10b981')
          .attr('stroke', '#ffffff');
      }
      return g;
    }

    if (geom.kind === 'stairs') {
      tag(g.append('polygon'))
        .attr('class', 'symbol-stairs-box')
        .attr('points', geom.corners.map(([x, y]) => `${x},${y}`).join(' '));

      for (const [t1, t2] of geom.treads) {
        tag(g.append('line'))
          .attr('class', 'symbol-tread')
          .attr('x1', t1[0]).attr('y1', t1[1])
          .attr('x2', t2[0]).attr('y2', t2[1]);
      }

      const [a0, a1] = geom.arrowShaft;
      tag(g.append('line')).attr('class', 'symbol-arrow')
        .attr('x1', a0[0]).attr('y1', a0[1]).attr('x2', a1[0]).attr('y2', a1[1]);
      for (const [ha, hb] of geom.arrowHeads) {
        tag(g.append('line')).attr('class', 'symbol-arrow')
          .attr('x1', ha[0]).attr('y1', ha[1]).attr('x2', hb[0]).attr('y2', hb[1]);
      }

      tag(g.append('text'))
        .attr('class', 'symbol-up-text')
        .attr('x', geom.labelPos[0])
        .attr('y', geom.labelPos[1])
        .attr('font-size', Math.max(0.14, Math.min(0.28, geom.width * 0.22)))
        .text(geom.label);

      return g;
    }

    const [x1, y1] = geom.p1;
    const [x2, y2] = geom.p2;
    tag(g.append('line'))
      .attr('class', 'symbol-mask')
      .attr('x1', x1).attr('y1', y1)
      .attr('x2', x2).attr('y2', y2);

    if (geom.kind === 'archway') {
      for (const [ja, jb] of geom.jambs) {
        tag(g.append('line')).attr('class', 'symbol-jamb')
          .attr('x1', ja[0]).attr('y1', ja[1]).attr('x2', jb[0]).attr('y2', jb[1]);
      }
      tag(g.append('line')).attr('class', 'symbol-opening-line')
        .attr('x1', x1).attr('y1', y1).attr('x2', x2).attr('y2', y2);
    } else if (geom.kind === 'window') {
      for (const [fa, fb] of geom.frames) {
        tag(g.append('line')).attr('class', 'symbol-frame')
          .attr('x1', fa[0]).attr('y1', fa[1]).attr('x2', fb[0]).attr('y2', fb[1]);
      }
      tag(g.append('line')).attr('class', 'symbol-glass')
        .attr('x1', x1).attr('y1', y1).attr('x2', x2).attr('y2', y2);
    } else {
      const [tx, ty] = geom.tip;
      tag(g.append('line')).attr('class', 'symbol-leaf')
        .attr('x1', x1).attr('y1', y1).attr('x2', tx).attr('y2', ty);
      tag(g.append('path')).attr('class', 'symbol-arc')
        .attr('d', `M ${tx} ${ty} A ${geom.width} ${geom.width} 0 0 ${geom.arc.sweepFlag} ${x2} ${y2}`);
    }

    return g;
  }

  renderSymbols(doc, ctx) {
    this.symbolLayer.selectAll('*').remove();
    if (!doc.layers.symbols) return;

    for (const sym of doc.symbols) {
      const isSelected = doc.isItemSelected('symbol', sym.id);
      const group = this.drawSymbolShape(this.symbolLayer, sym, false, isSelected);
      group.on('pointerdown', (event) => ctx.onSymbolPointerDown(event, sym, group));
      group.on('dblclick', (event) => ctx.onSymbolDblClick(event, sym));
    }
  }

  /**
   * Re-renders only a single dragged symbol group in place without touching sibling symbols.
   */
  updateDraggedSymbol(sym, ctx) {
    const existing = this.symbolLayer.node()?.querySelector(`g.symbol-group[data-id="${sym.id}"]`);
    if (existing) existing.remove();
    const group = this.drawSymbolShape(this.symbolLayer, sym, false, true);
    group.on('pointerdown', (event) => ctx.onSymbolPointerDown(event, sym, group));
    group.on('dblclick', (event) => ctx.onSymbolDblClick(event, sym));
    return group;
  }

  renderDimensions(doc, bounds = doc.getBounds()) {
    this.dimensionLayer.selectAll('*').remove();
    if (!bounds) return;

    const width = bounds.maxX - bounds.minX;
    const height = bounds.maxY - bounds.minY;
    if (width <= 0 || height <= 0) return;

    const minDim = Math.min(width, height);
    const offset = Math.max(0.3, Math.min(1.2, minDim * 0.12));
    const fontSize = Math.max(0.12, Math.min(0.35, minDim * 0.06));

    this._drawDimension(
      [bounds.minX, bounds.maxY + offset], [bounds.maxX, bounds.maxY + offset],
      formatDistance(width, doc.settings.units), fontSize, null
    );
    this._drawDimension(
      [bounds.maxX + offset, bounds.minY], [bounds.maxX + offset, bounds.maxY],
      formatDistance(height, doc.settings.units), fontSize, null
    );

    if (!doc.layers.measurements) return;
    for (const m of doc.measurements) {
      const isSelected = doc.isItemSelected('measurement', m.id);
      this._drawDimension(m.p1, m.p2, m.text, fontSize, m.id, isSelected);
    }
  }

  _drawDimension(p1, p2, text, fontSize = 0.18, id = null, isSelected = false) {
    const group = this.dimensionLayer.append('g')
      .attr('class', `dimension-group${isSelected ? ' selected' : ''}`);
    if (id) group.attr('data-type', 'measurement').attr('data-id', id);

    group.append('line')
      .attr('class', 'dimension-line')
      .attr('data-type', id ? 'measurement' : null)
      .attr('data-id', id || null)
      .attr('x1', p1[0]).attr('y1', p1[1])
      .attr('x2', p2[0]).attr('y2', p2[1]);

    const tickSize = fontSize * 0.6;
    const dx = p2[0] - p1[0];
    const dy = p2[1] - p1[1];
    const len = Math.hypot(dx, dy);
    if (len === 0) return;

    const nx = (-dy / len) * tickSize;
    const ny = (dx / len) * tickSize;

    group.append('line').attr('class', 'dimension-line')
      .attr('data-type', id ? 'measurement' : null).attr('data-id', id || null)
      .attr('x1', p1[0] - nx).attr('y1', p1[1] - ny)
      .attr('x2', p1[0] + nx).attr('y2', p1[1] + ny);
    group.append('line').attr('class', 'dimension-line')
      .attr('data-type', id ? 'measurement' : null).attr('data-id', id || null)
      .attr('x1', p2[0] - nx).attr('y1', p2[1] - ny)
      .attr('x2', p2[0] + nx).attr('y2', p2[1] + ny);

    const midX = (p1[0] + p2[0]) * 0.5;
    const midY = (p1[1] + p2[1]) * 0.5;
    group.append('text')
      .attr('class', 'dimension-text')
      .attr('data-type', id ? 'measurement' : null)
      .attr('data-id', id || null)
      .attr('x', midX + nx * 2.2)
      .attr('y', midY + ny * 2.2)
      .attr('font-size', fontSize)
      .attr('fill', isSelected ? '#38bdf8' : '#ffffff')
      .text(text);
  }

  renderTextNotes(doc, bounds = doc.getBounds(), ctx) {
    this.labelLayer.selectAll('*').remove();
    if (!doc.layers.notes) return;

    const b = bounds || { minX: 0, maxX: 10, minY: 0, maxY: 10 };
    const minDim = Math.min(b.maxX - b.minX, b.maxY - b.minY) || 5;
    const fontSize = Math.max(0.14, Math.min(0.4, minDim * 0.07));

    for (const note of doc.textNotes) {
      const isSelected = doc.isItemSelected('text', note.id);
      const textElem = this.labelLayer.append('text')
        .attr('class', `text-note${isSelected ? ' selected' : ''}`)
        .attr('data-type', 'text')
        .attr('data-id', note.id)
        .attr('x', note.pos[0])
        .attr('y', note.pos[1])
        .attr('font-size', fontSize)
        .attr('fill', isSelected ? '#38bdf8' : '#facc15')
        .text(note.text);

      textElem.on('pointerdown', (event) => ctx.onNotePointerDown(event, note, textElem));
      textElem.on('dblclick', (event) => ctx.onNoteDblClick(event, note));
    }
  }

  drawSnapIndicator(pt, kind, zoomScale) {
    if (!pt || !kind) return;
    const r = Math.max(0.06, Math.min(0.22, 6 / (zoomScale || 40)));
    const color = kind === 'endpoint' ? '#10b981' : kind === 'midpoint' ? '#f59e0b' : '#38bdf8';
    this.interactionLayer.append('circle')
      .attr('class', 'snap-indicator')
      .attr('cx', pt[0])
      .attr('cy', pt[1])
      .attr('r', r)
      .attr('fill', 'none')
      .attr('stroke', color)
      .attr('stroke-width', 2)
      .attr('vector-effect', 'non-scaling-stroke');
  }

  drawSplitIndicator(pt, zoomScale) {
    if (!pt) return;
    const r = Math.max(0.07, Math.min(0.26, 7 / (zoomScale || 40)));
    this.interactionLayer.append('circle')
      .attr('class', 'split-indicator')
      .attr('cx', pt[0])
      .attr('cy', pt[1])
      .attr('r', r)
      .attr('fill', 'rgba(245, 158, 11, 0.25)')
      .attr('stroke', '#f59e0b')
      .attr('stroke-width', 2)
      .attr('vector-effect', 'non-scaling-stroke');
  }

  clearInteraction() {
    this.interactionLayer.selectAll('*').remove();
  }
}
