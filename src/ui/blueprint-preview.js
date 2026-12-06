/**
 * Live Blueprint SVG Preview (Step 4)
 * Renders an accurate vector preview matching PDF export output, or a helpful empty state.
 */
import { getPaperDimensions, formatScaleLabel, computeBlueprintScale, computeScaleBar } from '../utils/blueprint-layout.js';
import { formatDistance, formatArea } from '../utils/geometry.js';
import { computeSymbolGeometry, MEP_SYMBOL_KINDS, getSymbolMeta } from '../utils/symbol-geometry.js';
import { resolveRoomLabels } from '../room-detector.js';
import { renderEmptyState } from './empty-states.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}, textContent = null) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  if (textContent !== null) {
    el.textContent = textContent;
  }
  return el;
}

/**
 * Render the Step 4 blueprint preview SVG into `#export-preview`.
 */
export function renderBlueprintPreview(container, opts) {
  if (!container) return;

  const {
    floor,
    projectName = 'Floor Plan',
    paperSize = 'a3',
    orientation = 'landscape',
    scale: requestedScale = 'auto',
    units = 'imperial',
    showRooms = true,
    showNorth = true,
    northAngle = 0,
    includeRoomSchedule = false,
    wallThickness = 0,
    metadata = {},
    pageIndex = 0,
    totalPages = 1,
    onLoadSample,
    onGoToEditor,
  } = opts;

  const walls = floor?.walls || floor?.segments || [];
  const measurements = floor?.measurements || [];
  const textNotes = floor?.textNotes || [];
  const symbols = floor?.symbols || [];
  const rooms = floor?.rooms || [];
  const bounds = floor?.bounds;

  const hasContent = Boolean(bounds && (walls.length > 0 || measurements.length > 0 || textNotes.length > 0));

  if (!hasContent) {
    container.classList.add('is-empty');
    container.style.aspectRatio = orientation === 'portrait' ? '0.707' : '1.414';
    renderEmptyState(container, {
      title: 'No Floor Plan Ready for Preview',
      description: 'This preview displays your scaled blueprint sheet, dimension lines, and title block once walls are present.',
      actionLabel: 'Load Sample House Plan',
      onAction: onLoadSample,
      secondaryLabel: 'Draw Walls in Editor',
      onSecondary: onGoToEditor,
    });
    return;
  }

  container.classList.remove('is-empty');
  container.innerHTML = '';

  const labeledRooms = resolveRoomLabels(rooms, textNotes);
  const paper = getPaperDimensions(paperSize, orientation);
  container.style.aspectRatio = `${paper.width} / ${paper.height}`;

  const baseMargin = { top: 20, right: 20, bottom: 35, left: 20 };
  const photoSymbols = symbols.filter(
    (s) => typeof s.photoDataUrl === 'string' && s.photoDataUrl.startsWith('data:image/')
  );
  const hasSchedule = Boolean(includeRoomSchedule && labeledRooms.length > 0);
  const hasRightCol = hasSchedule || photoSymbols.length > 0;
  const scheduleWidth = 58;
  const scheduleGap = 4;
  const margin = hasRightCol
    ? { ...baseMargin, right: baseMargin.right + scheduleWidth + scheduleGap }
    : baseMargin;

  const { scale, drawWidth, drawHeight, dataWidth, dataHeight } = computeBlueprintScale(
    bounds,
    paper,
    margin,
    requestedScale === 'auto' ? 'auto' : Number(requestedScale),
    units
  );

  const outerWidth = paper.width - baseMargin.left - baseMargin.right;
  const outerHeight = paper.height - baseMargin.top - baseMargin.bottom;

  const mmPerMeter = 1000 / scale;
  const drawingWidth = dataWidth * mmPerMeter;
  const drawingHeight = dataHeight * mmPerMeter;
  const offsetX = margin.left + (drawWidth - drawingWidth) / 2;
  const offsetY = margin.top + (drawHeight - drawingHeight) / 2;

  const toPage = (x, y) => ({
    x: offsetX + (x - bounds.minX) * mmPerMeter,
    y: offsetY + (y - bounds.minY) * mmPerMeter,
  });

  const svg = svgEl('svg', {
    viewBox: `0 0 ${paper.width} ${paper.height}`,
    class: 'blueprint-preview-svg',
    role: 'img',
    'aria-label': `Blueprint preview for ${projectName || 'Floor Plan'}`,
  });

  svg.appendChild(svgEl('rect', { x: 0, y: 0, width: paper.width, height: paper.height, fill: '#ffffff' }));

  const defs = svgEl('defs');
  const clip = svgEl('clipPath', { id: 'blueprint-draw-clip' });
  clip.appendChild(svgEl('rect', {
    x: margin.left - 5,
    y: margin.top - 5,
    width: drawWidth + 10,
    height: drawHeight + 10,
  }));
  defs.appendChild(clip);
  svg.appendChild(defs);

  svg.appendChild(svgEl('rect', {
    x: baseMargin.left - 5,
    y: baseMargin.top - 5,
    width: outerWidth + 10,
    height: outerHeight + 10,
    fill: 'none',
    stroke: '#0f172a',
    'stroke-width': 0.5,
  }));

  const drawingGroup = svgEl('g', { 'clip-path': 'url(#blueprint-draw-clip)' });

  // Room fills
  if (showRooms && labeledRooms.length > 0) {
    const fills = ['#f1f5f9', '#ecfdf5', '#f5f3ff', '#fffbeb'];
    labeledRooms.forEach((room, rIdx) => {
      if (!room.polygon || room.polygon.length < 3) return;
      const pts = room.polygon
        .map(([x, y]) => {
          const p = toPage(x, y);
          return `${p.x},${p.y}`;
        })
        .join(' ');
      drawingGroup.appendChild(svgEl('polygon', { points: pts, fill: fills[rIdx % fills.length] }));
    });
  }

  // Walls (rendered as single combined <path> for faster DOM creation on dense scans)
  const wallStrokeMm = wallThickness > 0 ? Math.max(0.7, Math.min(3.5, wallThickness * mmPerMeter)) : 0.7;
  if (walls.length > 0) {
    const dParts = new Array(walls.length);
    for (let i = 0; i < walls.length; i++) {
      const seg = walls[i];
      const p1 = toPage(seg[0][0], seg[0][1]);
      const p2 = toPage(seg[1][0], seg[1][1]);
      dParts[i] = `M${p1.x.toFixed(2)} ${p1.y.toFixed(2)}L${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
    }
    drawingGroup.appendChild(svgEl('path', {
      d: dParts.join(''),
      fill: 'none',
      stroke: '#0f172a',
      'stroke-width': wallStrokeMm,
      'stroke-linecap': 'round',
    }));
  }

  // Doors, Windows, Archways, Stairs & Utility (MEP) Markers via unified symbol geometry
  for (const sym of symbols) {
    const g = computeSymbolGeometry(sym);
    if (MEP_SYMBOL_KINDS.has(g.kind)) {
      const stroke = g.trade === 'electrical' ? '#b45309' : g.trade === 'hvac' ? '#6d28d9' : '#0e7490';
      const tint = g.trade === 'electrical' ? '#fef3c7' : g.trade === 'hvac' ? '#f3e8ff' : '#ecfeff';
      for (const poly of g.polygons || []) {
        const pts = poly.points.map(([x, y]) => {
          const p = toPage(x, y);
          return `${p.x},${p.y}`;
        }).join(' ');
        drawingGroup.appendChild(svgEl('polygon', {
          points: pts,
          fill: poly.filled ? stroke : tint,
          stroke,
          'stroke-width': 0.3,
        }));
      }
      for (const [a, b] of g.lines || []) {
        const pa = toPage(a[0], a[1]);
        const pb = toPage(b[0], b[1]);
        drawingGroup.appendChild(svgEl('line', { x1: pa.x, y1: pa.y, x2: pb.x, y2: pb.y, stroke, 'stroke-width': 0.3 }));
      }
      for (const c of g.circles || []) {
        const pc = toPage(c.center[0], c.center[1]);
        drawingGroup.appendChild(svgEl('circle', {
          cx: pc.x, cy: pc.y, r: c.radius * mmPerMeter,
          fill: c.filled ? stroke : tint, stroke, 'stroke-width': 0.3,
        }));
      }
      const labelText = g.label || sym.note;
      const labelAnchor = g.labelPos || (sym.note ? g.center : null);
      if (labelText && labelAnchor) {
        const lp = toPage(labelAnchor[0], labelAnchor[1]);
        drawingGroup.appendChild(svgEl('text', {
          x: lp.x, y: lp.y,
          'text-anchor': 'middle', 'dominant-baseline': 'central',
          'font-size': 2.2, 'font-weight': 700, 'font-family': 'sans-serif', fill: stroke,
        }, labelText));
      }
      continue;
    }
    if (g.kind === 'stairs') {
      const corners = g.corners.map(([x, y]) => toPage(x, y));
      drawingGroup.appendChild(svgEl('polygon', {
        points: corners.map((c) => `${c.x},${c.y}`).join(' '),
        fill: '#ffffff', stroke: '#0f172a', 'stroke-width': 0.35,
      }));
      for (const [ta, tb] of g.treads) {
        const t1 = toPage(ta[0], ta[1]);
        const t2 = toPage(tb[0], tb[1]);
        drawingGroup.appendChild(svgEl('line', { x1: t1.x, y1: t1.y, x2: t2.x, y2: t2.y, stroke: '#64748b', 'stroke-width': 0.2 }));
      }
      const [a0, a1] = g.arrowShaft.map(([x, y]) => toPage(x, y));
      drawingGroup.appendChild(svgEl('line', { x1: a0.x, y1: a0.y, x2: a1.x, y2: a1.y, stroke: '#0f172a', 'stroke-width': 0.35 }));
      for (const [ha, hb] of g.arrowHeads) {
        const pA = toPage(ha[0], ha[1]);
        const pB = toPage(hb[0], hb[1]);
        drawingGroup.appendChild(svgEl('line', { x1: pA.x, y1: pA.y, x2: pB.x, y2: pB.y, stroke: '#0f172a', 'stroke-width': 0.35 }));
      }
      const lblPt = toPage(g.labelPos[0], g.labelPos[1]);
      drawingGroup.appendChild(svgEl('text', {
        x: lblPt.x, y: lblPt.y,
        'text-anchor': 'middle', 'dominant-baseline': 'central',
        'font-size': 2.5, 'font-weight': 700, 'font-family': 'sans-serif', fill: '#0f172a',
      }, g.label));
      continue;
    }

    const p1 = toPage(g.p1[0], g.p1[1]);
    const p2 = toPage(g.p2[0], g.p2[1]);
    drawingGroup.appendChild(svgEl('line', {
      x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y,
      stroke: '#ffffff', 'stroke-width': Math.max(1.2, wallStrokeMm + 0.5),
    }));

    if (g.kind === 'archway') {
      for (const [ja, jb] of g.jambs) {
        const pa = toPage(ja[0], ja[1]);
        const pb = toPage(jb[0], jb[1]);
        drawingGroup.appendChild(svgEl('line', { x1: pa.x, y1: pa.y, x2: pb.x, y2: pb.y, stroke: '#0f172a', 'stroke-width': 0.35 }));
      }
      drawingGroup.appendChild(svgEl('line', { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, stroke: '#64748b', 'stroke-width': 0.22, 'stroke-dasharray': '1.2 1' }));
    } else if (g.kind === 'window') {
      for (const [fa, fb] of g.frames) {
        const pa = toPage(fa[0], fa[1]);
        const pb = toPage(fb[0], fb[1]);
        drawingGroup.appendChild(svgEl('line', { x1: pa.x, y1: pa.y, x2: pb.x, y2: pb.y, stroke: '#0f172a', 'stroke-width': 0.25 }));
      }
      drawingGroup.appendChild(svgEl('line', { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, stroke: '#2563eb', 'stroke-width': 0.2 }));
    } else {
      const pTip = toPage(g.tip[0], g.tip[1]);
      const rMm = g.width * mmPerMeter;
      drawingGroup.appendChild(svgEl('line', { x1: p1.x, y1: p1.y, x2: pTip.x, y2: pTip.y, stroke: '#0f172a', 'stroke-width': 0.45 }));
      drawingGroup.appendChild(svgEl('path', {
        d: `M ${pTip.x} ${pTip.y} A ${rMm} ${rMm} 0 0 ${g.arc.sweepFlag} ${p2.x} ${p2.y}`,
        fill: 'none', stroke: '#64748b', 'stroke-width': 0.22, 'stroke-dasharray': '1.2 1',
      }));
    }
  }

  // Room labels & areas
  if (showRooms && labeledRooms.length > 0) {
    for (const room of labeledRooms) {
      const anchor = room.interiorPoint || room.centroid;
      if (!anchor) continue;
      const c = toPage(anchor[0], anchor[1]);
      if (!room.hasManualNote) {
        drawingGroup.appendChild(svgEl('text', {
          x: c.x,
          y: c.y - 1.2,
          'text-anchor': 'middle',
          'font-size': 3.6,
          'font-weight': 600,
          'font-family': 'sans-serif',
          fill: '#1e293b',
        }, room.displayName));
      }
      drawingGroup.appendChild(svgEl('text', {
        x: c.x,
        y: room.hasManualNote ? c.y + 4.2 : c.y + 2.6,
        'text-anchor': 'middle',
        'font-size': 3.0,
        'font-family': 'sans-serif',
        fill: '#64748b',
      }, formatArea(room.area, units)));
    }
  }

  // Overall dimensions
  const dimOffset = 0.3;
  const tickH = 1.2;
  const wP1 = toPage(bounds.minX, bounds.maxY + dimOffset);
  const wP2 = toPage(bounds.maxX, bounds.maxY + dimOffset);
  drawingGroup.appendChild(svgEl('line', { x1: wP1.x, y1: wP1.y, x2: wP2.x, y2: wP2.y, stroke: '#64748b', 'stroke-width': 0.25 }));
  drawingGroup.appendChild(svgEl('line', { x1: wP1.x, y1: wP1.y - tickH, x2: wP1.x, y2: wP1.y + tickH, stroke: '#64748b', 'stroke-width': 0.25 }));
  drawingGroup.appendChild(svgEl('line', { x1: wP2.x, y1: wP2.y - tickH, x2: wP2.x, y2: wP2.y + tickH, stroke: '#64748b', 'stroke-width': 0.25 }));
  const wMid = toPage((bounds.minX + bounds.maxX) / 2, bounds.maxY + dimOffset);
  drawingGroup.appendChild(svgEl('text', {
    x: wMid.x,
    y: wMid.y + 4,
    'text-anchor': 'middle',
    'font-size': 3.5,
    'font-family': 'sans-serif',
    fill: '#475569',
  }, formatDistance(dataWidth, units)));

  const hP1 = toPage(bounds.maxX + dimOffset, bounds.minY);
  const hP2 = toPage(bounds.maxX + dimOffset, bounds.maxY);
  drawingGroup.appendChild(svgEl('line', { x1: hP1.x, y1: hP1.y, x2: hP2.x, y2: hP2.y, stroke: '#64748b', 'stroke-width': 0.25 }));
  drawingGroup.appendChild(svgEl('line', { x1: hP1.x - tickH, y1: hP1.y, x2: hP1.x + tickH, y2: hP1.y, stroke: '#64748b', 'stroke-width': 0.25 }));
  drawingGroup.appendChild(svgEl('line', { x1: hP2.x - tickH, y1: hP2.y, x2: hP2.x + tickH, y2: hP2.y, stroke: '#64748b', 'stroke-width': 0.25 }));
  const hMid = toPage(bounds.maxX + dimOffset, (bounds.minY + bounds.maxY) / 2);
  drawingGroup.appendChild(svgEl('text', {
    x: hMid.x + 4,
    y: hMid.y,
    'text-anchor': 'middle',
    'font-size': 3.5,
    'font-family': 'sans-serif',
    fill: '#475569',
    transform: `rotate(-90 ${hMid.x + 4} ${hMid.y})`,
  }, formatDistance(dataHeight, units)));

  // User measurements
  for (const m of measurements) {
    const mP1 = toPage(m.p1[0], m.p1[1]);
    const mP2 = toPage(m.p2[0], m.p2[1]);
    drawingGroup.appendChild(svgEl('line', { x1: mP1.x, y1: mP1.y, x2: mP2.x, y2: mP2.y, stroke: '#2563eb', 'stroke-width': 0.3 }));
    const mMid = toPage((m.p1[0] + m.p2[0]) / 2, (m.p1[1] + m.p2[1]) / 2);
    drawingGroup.appendChild(svgEl('text', {
      x: mMid.x,
      y: mMid.y - 1.5,
      'text-anchor': 'middle',
      'font-size': 3.6,
      'font-family': 'sans-serif',
      fill: '#1e3a8a',
    }, m.text));
  }

  // User text notes
  for (const note of textNotes) {
    const pt = toPage(note.pos[0], note.pos[1]);
    drawingGroup.appendChild(svgEl('text', {
      x: pt.x,
      y: pt.y,
      'text-anchor': 'middle',
      'dominant-baseline': 'central',
      'font-size': 4.4,
      'font-weight': 600,
      'font-family': 'sans-serif',
      fill: '#1e293b',
    }, note.text));
  }

  svg.appendChild(drawingGroup);

  // Right-side column: Room Schedule Table & Utility / Breaker Panel Photo Callouts
  const schedX = paper.width - baseMargin.right - scheduleWidth + 2;
  const schedW = scheduleWidth - 2;
  let rightColY = baseMargin.top;
  const rightColBottom = baseMargin.top + outerHeight - 10;

  if (hasSchedule) {
    const rowH = 5.5;
    const headerH = 7;
    const maxSchedH = photoSymbols.length > 0 ? Math.max(30, outerHeight - 10 - 58) : (outerHeight - 10);
    const maxRows = Math.max(1, Math.floor((maxSchedH - headerH - rowH - 2) / rowH));
    const visibleRooms = labeledRooms.slice(0, maxRows);
    const totalH = headerH + visibleRooms.length * rowH + rowH;

    svg.appendChild(svgEl('rect', { x: schedX, y: rightColY, width: schedW, height: totalH, fill: '#f8fafc', stroke: '#0f172a', 'stroke-width': 0.35 }));
    svg.appendChild(svgEl('rect', { x: schedX, y: rightColY, width: schedW, height: headerH, fill: '#e2e8f0', stroke: '#0f172a', 'stroke-width': 0.35 }));
    svg.appendChild(svgEl('text', { x: schedX + 2.5, y: rightColY + 4.7, 'font-size': 3.2, 'font-weight': 700, 'font-family': 'sans-serif', fill: '#0f172a' }, 'ROOM SCHEDULE'));

    let cy = rightColY + headerH;
    visibleRooms.forEach((room) => {
      const rawName = room.displayName || room.name || 'Room';
      const name = rawName.length > 16 ? `${rawName.slice(0, 15)}…` : rawName;
      svg.appendChild(svgEl('line', { x1: schedX, y1: cy, x2: schedX + schedW, y2: cy, stroke: '#cbd5e1', 'stroke-width': 0.2 }));
      svg.appendChild(svgEl('text', { x: schedX + 2.5, y: cy + 3.8, 'font-size': 2.8, 'font-family': 'sans-serif', fill: '#1e293b' }, name));
      svg.appendChild(svgEl('text', { x: schedX + schedW - 2.5, y: cy + 3.8, 'text-anchor': 'end', 'font-size': 2.8, 'font-family': 'sans-serif', fill: '#1e293b' }, formatArea(room.area, units)));
      cy += rowH;
    });

    const totalAreaSched = labeledRooms.reduce((sum, r) => sum + (r.area || 0), 0);
    svg.appendChild(svgEl('line', { x1: schedX, y1: cy, x2: schedX + schedW, y2: cy, stroke: '#0f172a', 'stroke-width': 0.3 }));
    svg.appendChild(svgEl('text', { x: schedX + 2.5, y: cy + 3.9, 'font-size': 2.9, 'font-weight': 700, 'font-family': 'sans-serif', fill: '#0f172a' }, `TOTAL (${labeledRooms.length})`));
    svg.appendChild(svgEl('text', { x: schedX + schedW - 2.5, y: cy + 3.9, 'text-anchor': 'end', 'font-size': 2.9, 'font-weight': 700, 'font-family': 'sans-serif', fill: '#0f172a' }, formatArea(totalAreaSched, units)));
    rightColY += totalH + 4;
  }

  if (photoSymbols.length > 0) {
    const availH = rightColBottom - rightColY;
    const gap = 3;
    let count = Math.min(3, photoSymbols.length);
    while (count > 1 && (availH - (count - 1) * gap) / count < 24) {
      count--;
    }
    const cardH = Math.min(54, (availH - (count - 1) * gap) / Math.max(1, count));
    if (cardH >= 18) {
      const headerH = 6;
      let py = rightColY;
      for (const sym of photoSymbols.slice(0, count)) {
        const meta = getSymbolMeta(sym.kind);
        const rawTitle = `${meta.label.toUpperCase()} PHOTO${sym.note ? ` · ${sym.note}` : ''}`;
        const title = rawTitle.length > 26 ? `${rawTitle.slice(0, 25)}…` : rawTitle;
        svg.appendChild(svgEl('rect', { x: schedX, y: py, width: schedW, height: cardH, fill: '#ffffff', stroke: '#0f172a', 'stroke-width': 0.35 }));
        svg.appendChild(svgEl('rect', { x: schedX, y: py, width: schedW, height: headerH, fill: '#e2e8f0', stroke: '#0f172a', 'stroke-width': 0.35 }));
        svg.appendChild(svgEl('text', {
          x: schedX + 2.2,
          y: py + 4.1,
          'font-size': 2.6,
          'font-weight': 700,
          'font-family': 'sans-serif',
          fill: '#0f172a',
        }, title));
        svg.appendChild(svgEl('image', {
          href: sym.photoDataUrl,
          x: schedX + 1.5,
          y: py + headerH + 1.5,
          width: schedW - 3,
          height: Math.max(8, cardH - headerH - 3),
          preserveAspectRatio: 'xMidYMid meet',
        }));
        py += cardH + gap;
      }
    }
  }

  // North Arrow
  if (showNorth) {
    const nx = margin.left + drawWidth - 6;
    const ny = baseMargin.top + 8;
    const r = 6;
    const gNorth = svgEl('g', { transform: `rotate(${northAngle} ${nx} ${ny})` });
    gNorth.appendChild(svgEl('circle', { cx: nx, cy: ny, r, fill: 'none', stroke: '#0f172a', 'stroke-width': 0.3 }));
    gNorth.appendChild(svgEl('polygon', { points: `${nx},${ny - r + 0.6} ${nx - 2.2},${ny + 2.2} ${nx},${ny + 0.8}`, fill: '#0f172a' }));
    gNorth.appendChild(svgEl('polygon', { points: `${nx},${ny - r + 0.6} ${nx + 2.2},${ny + 2.2} ${nx},${ny + 0.8}`, fill: 'none', stroke: '#0f172a', 'stroke-width': 0.25 }));
    gNorth.appendChild(svgEl('text', { x: nx, y: ny - r - 1.6, 'text-anchor': 'middle', 'font-size': 3.5, 'font-weight': 700, 'font-family': 'sans-serif', fill: '#0f172a' }, 'N'));
    svg.appendChild(gNorth);
  }

  // Title Block
  const tbHeight = 20;
  const tbY = paper.height - tbHeight - 5;
  const tbX = baseMargin.left;
  const tbWidth = outerWidth;

  svg.appendChild(svgEl('rect', { x: tbX, y: tbY, width: tbWidth, height: tbHeight, fill: '#f8fafc', stroke: '#0f172a', 'stroke-width': 0.45 }));
  svg.appendChild(svgEl('line', { x1: tbX + tbWidth * 0.5, y1: tbY, x2: tbX + tbWidth * 0.5, y2: tbY + tbHeight, stroke: '#0f172a', 'stroke-width': 0.35 }));
  svg.appendChild(svgEl('line', { x1: tbX + tbWidth * 0.75, y1: tbY, x2: tbX + tbWidth * 0.75, y2: tbY + tbHeight, stroke: '#0f172a', 'stroke-width': 0.35 }));

  svg.appendChild(svgEl('text', {
    x: tbX + 5,
    y: tbY + 7,
    'font-size': 5.6,
    'font-weight': 700,
    'font-family': 'sans-serif',
    fill: '#0f172a',
  }, projectName || 'Floor Plan'));

  const totalArea = labeledRooms.reduce((sum, r) => sum + (r.area || 0), 0);
  const floorSubtitle = labeledRooms.length > 0
    ? `${floor?.name || 'Floor 1'} · ${labeledRooms.length} ${labeledRooms.length === 1 ? 'room' : 'rooms'} · ${formatArea(totalArea, units)}`
    : (floor?.name || 'Floor 1');

  svg.appendChild(svgEl('text', {
    x: tbX + 5,
    y: tbY + 12.5,
    'font-size': 4.0,
    'font-family': 'sans-serif',
    fill: '#475569',
  }, floorSubtitle));

  const clientAddr = [metadata?.client, metadata?.address].filter(Boolean).join(' · ');
  if (clientAddr) {
    svg.appendChild(svgEl('text', {
      x: tbX + 5,
      y: tbY + 17.5,
      'font-size': 3.4,
      'font-family': 'sans-serif',
      fill: '#64748b',
    }, clientAddr));
  }

  svg.appendChild(svgEl('text', {
    x: tbX + tbWidth * 0.5 + 4,
    y: tbY + 7,
    'font-size': 4.2,
    'font-family': 'sans-serif',
    fill: '#0f172a',
  }, `Scale: ${formatScaleLabel(scale, units)}`));

  const dateStr = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  svg.appendChild(svgEl('text', {
    x: tbX + tbWidth * 0.5 + 4,
    y: tbY + 12.5,
    'font-size': 3.8,
    'font-family': 'sans-serif',
    fill: '#475569',
  }, dateStr));

  if (metadata?.author) {
    svg.appendChild(svgEl('text', {
      x: tbX + tbWidth * 0.5 + 4,
      y: tbY + 17.5,
      'font-size': 3.4,
      'font-family': 'sans-serif',
      fill: '#64748b',
    }, `Drawn by: ${metadata.author}`));
  }

  let rightTextX = tbX + tbWidth * 0.75 + 4;
  if (metadata?.logoDataUrl && typeof metadata.logoDataUrl === 'string' && metadata.logoDataUrl.startsWith('data:image/')) {
    svg.appendChild(svgEl('image', {
      href: metadata.logoDataUrl,
      x: rightTextX,
      y: tbY + 2.5,
      width: 14,
      height: 14,
      preserveAspectRatio: 'xMidYMid meet',
    }));
    rightTextX += 16.5;
  }

  svg.appendChild(svgEl('text', {
    x: rightTextX,
    y: tbY + 7,
    'font-size': 3.6,
    'font-family': 'sans-serif',
    fill: '#64748b',
  }, metadata?.sheetNumber ? `Sheet ${metadata.sheetNumber}` : 'Bay Scallop Extractor'));

  svg.appendChild(svgEl('text', {
    x: rightTextX,
    y: tbY + 12.5,
    'font-size': 3.6,
    'font-family': 'sans-serif',
    fill: '#64748b',
  }, `${paperSize.toUpperCase()} · Page ${pageIndex + 1} of ${totalPages}`));

  // Exact unit-accurate scale bar above title block
  const scaleBar = computeScaleBar(scale, units, 55);
  const sbY = tbY - 8;
  const scaleBarMm = scaleBar.widthMm;
  const sbX = paper.width - baseMargin.right - Math.max(scaleBarMm, 20);
  const segWidth = scaleBarMm / 4;
  for (let s = 0; s < 4; s++) {
    svg.appendChild(svgEl('rect', {
      x: sbX + s * segWidth,
      y: sbY,
      width: segWidth,
      height: 2,
      fill: s % 2 === 0 ? '#0f172a' : '#ffffff',
      stroke: '#0f172a',
      'stroke-width': 0.3,
    }));
  }
  svg.appendChild(svgEl('text', { x: sbX, y: sbY - 1.5, 'font-size': 3.5, 'font-family': 'sans-serif', fill: '#0f172a' }, '0'));
  svg.appendChild(svgEl('text', {
    x: sbX + scaleBarMm,
    y: sbY - 1.5,
    'text-anchor': 'end',
    'font-size': 3.5,
    'font-family': 'sans-serif',
    fill: '#0f172a',
  }, scaleBar.label));

  container.appendChild(svg);
}
