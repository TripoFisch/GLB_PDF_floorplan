/**
 * PDF Exporter — generates architectural blueprint-style PDF floor plans
 * Uses jsPDF for traditional black/white architectural drawing output.
 */
import { jsPDF } from 'jspdf';
import { formatDistance, formatArea } from './utils/geometry.js';
import { computeSymbolGeometry, MEP_SYMBOL_KINDS, getSymbolMeta } from './utils/symbol-geometry.js';
import { saveBlobFile } from './utils/file-save.js';
import { resolveRoomLabels } from './room-detector.js';
import {
  PAPER_SIZES,
  getPaperDimensions,
  formatScaleLabel,
  computeBlueprintScale,
  niceScaleBarLength,
  computeScaleBar,
} from './utils/blueprint-layout.js';

export {
  PAPER_SIZES,
  getPaperDimensions,
  formatScaleLabel,
  computeBlueprintScale,
  niceScaleBarLength,
  computeScaleBar,
};

/**
 * Draw an architectural door, window, archway, or stairs symbol onto jsPDF.
 */
function drawPDFSymbol(doc, sym, toPage, mmPerMeter) {
  const g = computeSymbolGeometry(sym);

  if (MEP_SYMBOL_KINDS.has(g.kind)) {
    const rgb = g.trade === 'electrical'
      ? [180, 83, 9]
      : g.trade === 'hvac'
        ? [109, 40, 217]
        : [14, 116, 144];
    doc.setDrawColor(rgb[0], rgb[1], rgb[2]);
    doc.setLineWidth(0.3);

    for (const poly of g.polygons || []) {
      const pts = poly.points.map(([x, y]) => toPage(x, y));
      if (pts.length < 3) continue;
      if (poly.filled) doc.setFillColor(rgb[0], rgb[1], rgb[2]);
      else doc.setFillColor(255, 255, 255);
      doc.moveTo(pts[0].x, pts[0].y);
      for (let k = 1; k < pts.length; k++) doc.lineTo(pts[k].x, pts[k].y);
      doc.close();
      doc.fillStroke();
    }
    for (const [a, b] of g.lines || []) {
      const pa = toPage(a[0], a[1]);
      const pb = toPage(b[0], b[1]);
      doc.line(pa.x, pa.y, pb.x, pb.y);
    }
    for (const c of g.circles || []) {
      const pc = toPage(c.center[0], c.center[1]);
      const rMm = Math.max(0.3, c.radius * mmPerMeter);
      if (c.filled) {
        doc.setFillColor(rgb[0], rgb[1], rgb[2]);
        doc.circle(pc.x, pc.y, rMm, 'FD');
      } else {
        doc.setFillColor(255, 255, 255);
        doc.circle(pc.x, pc.y, rMm, 'FD');
      }
    }
    const labelText = g.label || sym.note;
    const labelAnchor = g.labelPos || (sym.note ? g.center : null);
    if (labelText && labelAnchor) {
      const lp = toPage(labelAnchor[0], labelAnchor[1]);
      doc.setFontSize(4.5);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(rgb[0], rgb[1], rgb[2]);
      doc.text(labelText, lp.x, lp.y + 0.7, { align: 'center' });
    }
    return;
  }

  if (g.kind === 'stairs') {
    const [c1, c2, c3, c4] = g.corners.map(([x, y]) => toPage(x, y));

    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.35);
    doc.moveTo(c1.x, c1.y);
    doc.lineTo(c2.x, c2.y);
    doc.lineTo(c3.x, c3.y);
    doc.lineTo(c4.x, c4.y);
    doc.close();
    doc.fillStroke();

    doc.setDrawColor(100, 116, 139);
    doc.setLineWidth(0.2);
    for (const [a, b] of g.treads) {
      const t1 = toPage(a[0], a[1]);
      const t2 = toPage(b[0], b[1]);
      doc.line(t1.x, t1.y, t2.x, t2.y);
    }

    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.35);
    const [a0, a1] = g.arrowShaft.map(([x, y]) => toPage(x, y));
    doc.line(a0.x, a0.y, a1.x, a1.y);
    for (const [ha, hb] of g.arrowHeads) {
      const pA = toPage(ha[0], ha[1]);
      const pB = toPage(hb[0], hb[1]);
      doc.line(pA.x, pA.y, pB.x, pB.y);
    }

    const lblPt = toPage(g.labelPos[0], g.labelPos[1]);
    doc.setFontSize(5);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42);
    doc.text(g.label, lblPt.x, lblPt.y + 0.8, { align: 'center' });
    return;
  }

  const pStart = toPage(g.p1[0], g.p1[1]);
  const pEnd = toPage(g.p2[0], g.p2[1]);

  // Break the underlying wall with white gap
  doc.setDrawColor(255, 255, 255);
  doc.setLineWidth(1.1);
  doc.line(pStart.x, pStart.y, pEnd.x, pEnd.y);

  if (g.kind === 'archway') {
    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.35);
    for (const [ja, jb] of g.jambs) {
      const pa = toPage(ja[0], ja[1]);
      const pb = toPage(jb[0], jb[1]);
      doc.line(pa.x, pa.y, pb.x, pb.y);
    }
    doc.setDrawColor(100, 116, 139);
    doc.setLineWidth(0.2);
    doc.setLineDashPattern([1.2, 1.0], 0);
    doc.line(pStart.x, pStart.y, pEnd.x, pEnd.y);
    doc.setLineDashPattern([], 0);
    return;
  }

  if (g.kind === 'window') {
    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.25);
    for (const [fa, fb] of [...g.frames, ...g.endCaps]) {
      const pa = toPage(fa[0], fa[1]);
      const pb = toPage(fb[0], fb[1]);
      doc.line(pa.x, pa.y, pb.x, pb.y);
    }
    doc.setDrawColor(59, 130, 246);
    doc.setLineWidth(0.2);
    doc.line(pStart.x, pStart.y, pEnd.x, pEnd.y);
    return;
  }

  // Door leaf + quarter-circle swing arc
  const pTip = toPage(g.tip[0], g.tip[1]);
  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.45);
  doc.line(pStart.x, pStart.y, pTip.x, pTip.y);

  doc.setDrawColor(100, 116, 139);
  doc.setLineWidth(0.2);
  const arcPts = g.arc.samplePoints(12).map(([x, y]) => toPage(x, y));
  for (let s = 1; s < arcPts.length; s++) {
    doc.line(arcPts[s - 1].x, arcPts[s - 1].y, arcPts[s].x, arcPts[s].y);
  }
}

/**
 * Draw a North Arrow compass on jsPDF at (cx, cy), rotated northAngle degrees clockwise.
 */
function drawPDFNorthArrow(doc, cx, cy, northAngle = 0) {
  const r = 6;
  const rad = (northAngle * Math.PI) / 180;
  const cosR = Math.cos(rad);
  const sinR = Math.sin(rad);
  const rot = (lx, ly) => ({
    x: cx + lx * cosR - ly * sinR,
    y: cy + lx * sinR + ly * cosR,
  });

  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.3);
  doc.circle(cx, cy, r, 'S');

  const tip = rot(0, -r + 0.6);
  const left = rot(-2.2, 2.2);
  const base = rot(0, 0.8);
  const right = rot(2.2, 2.2);

  doc.setFillColor(15, 23, 42);
  doc.moveTo(tip.x, tip.y);
  doc.lineTo(left.x, left.y);
  doc.lineTo(base.x, base.y);
  doc.close();
  doc.fill();

  doc.setDrawColor(15, 23, 42);
  doc.line(tip.x, tip.y, right.x, right.y);
  doc.line(right.x, right.y, base.x, base.y);

  const labelPt = rot(0, -r - 1.8);
  doc.setFontSize(6.5);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.text('N', labelPt.x, labelPt.y, { align: 'center' });
}

/**
 * Draw a Room Schedule table column on the right side of the sheet.
 */
function drawPDFRoomSchedule(doc, labeledRooms, x, y, width, maxHeight, units) {
  const rowH = 5.5;
  const headerH = 7;
  const maxRows = Math.max(1, Math.floor((maxHeight - headerH - rowH - 2) / rowH));
  const visibleRooms = labeledRooms.slice(0, maxRows);
  const totalH = headerH + visibleRooms.length * rowH + rowH;

  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.35);
  doc.setFillColor(248, 250, 252);
  doc.rect(x, y, width, totalH, 'FD');

  doc.setFillColor(226, 232, 240);
  doc.rect(x, y, width, headerH, 'FD');

  doc.setFontSize(6.5);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.text('ROOM SCHEDULE', x + 2.5, y + 4.7);

  let cy = y + headerH;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(5.5);

  visibleRooms.forEach((room) => {
    const rawName = room.displayName || room.name || 'Room';
    const name = rawName.length > 16 ? `${rawName.slice(0, 15)}…` : rawName;
    const areaStr = formatArea(room.area, units);

    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.15);
    doc.line(x, cy, x + width, cy);

    doc.setTextColor(30, 41, 59);
    doc.text(name, x + 2.5, cy + 3.8);
    doc.text(areaStr, x + width - 2.5, cy + 3.8, { align: 'right' });
    cy += rowH;
  });

  const totalArea = labeledRooms.reduce((sum, r) => sum + (r.area || 0), 0);
  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.25);
  doc.line(x, cy, x + width, cy);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6);
  doc.setTextColor(15, 23, 42);
  doc.text(`TOTAL (${labeledRooms.length})`, x + 2.5, cy + 3.9);
  doc.text(formatArea(totalArea, units), x + width - 2.5, cy + 3.9, { align: 'right' });
  return totalH;
}

/**
 * Draw framed photo callout boxes (e.g., Breaker Panel / Fuse Box inside photo) in the right column.
 */
function drawPDFPhotoCallouts(doc, photoSymbols, x, startY, width, maxHeight) {
  if (!photoSymbols.length || maxHeight < 18) return;
  const gap = 3;
  let count = Math.min(3, photoSymbols.length);
  while (count > 1 && (maxHeight - (count - 1) * gap) / count < 24) {
    count--;
  }
  const cardH = Math.min(54, (maxHeight - (count - 1) * gap) / Math.max(1, count));
  if (cardH < 18) return;

  const headerH = 6;
  let py = startY;
  for (const sym of photoSymbols.slice(0, count)) {
    const meta = getSymbolMeta(sym.kind);
    const rawTitle = `${meta.label.toUpperCase()} PHOTO${sym.note ? ` · ${sym.note}` : ''}`;
    const title = rawTitle.length > 26 ? `${rawTitle.slice(0, 25)}…` : rawTitle;

    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.35);
    doc.setFillColor(255, 255, 255);
    doc.rect(x, py, width, cardH, 'FD');

    doc.setFillColor(226, 232, 240);
    doc.rect(x, py, width, headerH, 'FD');

    doc.setFontSize(5.4);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42);
    doc.text(title, x + 2.2, py + 4.1);

    const boxX = x + 1.5;
    const boxY = py + headerH + 1.5;
    const boxW = width - 3;
    const boxH = Math.max(8, cardH - headerH - 3);

    try {
      const imgType = sym.photoDataUrl.includes('image/png') ? 'PNG' : 'JPEG';
      let drawW = boxW;
      let drawH = boxH;
      let drawX = boxX;
      let drawY = boxY;
      if (typeof doc.getImageProperties === 'function') {
        const props = doc.getImageProperties(sym.photoDataUrl);
        if (props && props.width > 0 && props.height > 0) {
          const imgRatio = props.width / props.height;
          const boxRatio = boxW / boxH;
          if (imgRatio > boxRatio) {
            drawW = boxW;
            drawH = boxW / imgRatio;
            drawY = boxY + (boxH - drawH) / 2;
          } else {
            drawH = boxH;
            drawW = boxH * imgRatio;
            drawX = boxX + (boxW - drawW) / 2;
          }
        }
      }
      doc.addImage(sym.photoDataUrl, imgType, drawX, drawY, drawW, drawH);
    } catch {
      // Ignore malformed photo payloads cleanly without aborting PDF generation
    }
    py += cardH + gap;
  }
}

/**
 * Export floor plan data to a professional architectural blueprint PDF
 * @param {Object} options
 * @returns {{ doc: jsPDF, fileName: string }}
 */
export function exportPDF(options) {
  const {
    projectName = 'Floor Plan',
    paperSize = 'a3',
    orientation = 'landscape',
    scale: requestedScale = 'auto',
    floors = [],
    units = 'imperial',
    showRooms = true,
    showNorth = true,
    northAngle = 0,
    includeRoomSchedule = false,
    wallThickness = 0,
    metadata = {},
    fileName = 'floorplan.pdf',
  } = options;

  const paper = getPaperDimensions(paperSize, orientation);

  const doc = new jsPDF({
    orientation,
    unit: 'mm',
    format: [paper.width, paper.height],
  });

  const baseMargin = { top: 20, right: 20, bottom: 35, left: 20 };

  for (let i = 0; i < floors.length; i++) {
    if (i > 0) doc.addPage([paper.width, paper.height], orientation);

    const floor = floors[i];
    const { walls = [], bounds, rooms = [], symbols = [] } = floor;
    if (!bounds) continue;

    const textNotes = floor.textNotes || [];
    const labeledRooms = resolveRoomLabels(rooms, textNotes);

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
      requestedScale,
      units
    );

    const mmPerMeter = 1000 / scale;
    const drawingWidth = dataWidth * mmPerMeter;
    const drawingHeight = dataHeight * mmPerMeter;
    const offsetX = margin.left + (drawWidth - drawingWidth) / 2;
    const offsetY = margin.top + (drawHeight - drawingHeight) / 2;

    const toPage = (x, y) => ({
      x: offsetX + (x - bounds.minX) * mmPerMeter,
      y: offsetY + (y - bounds.minY) * mmPerMeter,
    });

    const outerWidth = paper.width - baseMargin.left - baseMargin.right;
    const outerHeight = paper.height - baseMargin.top - baseMargin.bottom;

    // === Draw outer border ===
    doc.setDrawColor(0);
    doc.setLineWidth(0.5);
    doc.rect(baseMargin.left - 5, baseMargin.top - 5, outerWidth + 10, outerHeight + 10);

    // === Room fills ===
    if (showRooms && labeledRooms.length > 0) {
      const fills = [
        [241, 245, 249],
        [236, 253, 245],
        [245, 243, 255],
        [255, 251, 235],
      ];
      for (let rIdx = 0; rIdx < labeledRooms.length; rIdx++) {
        const room = labeledRooms[rIdx];
        if (!room.polygon || room.polygon.length < 3) continue;
        const c = fills[rIdx % fills.length];
        doc.setFillColor(c[0], c[1], c[2]);
        const p0 = toPage(room.polygon[0][0], room.polygon[0][1]);
        doc.moveTo(p0.x, p0.y);
        for (let k = 1; k < room.polygon.length; k++) {
          const pk = toPage(room.polygon[k][0], room.polygon[k][1]);
          doc.lineTo(pk.x, pk.y);
        }
        doc.close();
        doc.fill();
      }
    }

    // === Draw walls (single-line or architectural poche thickness) ===
    const wallWidthMm = wallThickness > 0 ? Math.max(0.6, Math.min(3.5, wallThickness * mmPerMeter)) : 0.6;
    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(wallWidthMm);

    for (const seg of walls) {
      const p1 = toPage(seg[0][0], seg[0][1]);
      const p2 = toPage(seg[1][0], seg[1][1]);
      doc.line(p1.x, p1.y, p2.x, p2.y);
    }

    // === Draw doors, windows, archways, stairs & utility markers ===
    for (const sym of symbols) {
      drawPDFSymbol(doc, sym, toPage, mmPerMeter);
    }

    // === Room labels & areas ===
    if (showRooms && labeledRooms.length > 0) {
      for (const room of labeledRooms) {
        const anchor = room.interiorPoint || room.centroid;
        if (!anchor) continue;
        const center = toPage(anchor[0], anchor[1]);
        if (!room.hasManualNote) {
          doc.setFontSize(7.5);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(30, 41, 59);
          doc.text(room.displayName, center.x, center.y - 1.2, { align: 'center' });
        }
        doc.setFontSize(6.5);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(100, 116, 139);
        doc.text(formatArea(room.area, units), center.x, room.hasManualNote ? center.y + 4.0 : center.y + 2.4, { align: 'center' });
      }
    }

    // === Overall dimension lines ===
    doc.setDrawColor(100, 100, 100);
    doc.setLineWidth(0.15);
    doc.setFontSize(5);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(80, 80, 80);

    const dimOffset = 0.3;
    const tickH = 1;

    const wP1 = toPage(bounds.minX, bounds.maxY + dimOffset);
    const wP2 = toPage(bounds.maxX, bounds.maxY + dimOffset);
    doc.line(wP1.x, wP1.y, wP2.x, wP2.y);
    doc.line(wP1.x, wP1.y - tickH, wP1.x, wP1.y + tickH);
    doc.line(wP2.x, wP2.y - tickH, wP2.x, wP2.y + tickH);
    const wMid = toPage((bounds.minX + bounds.maxX) / 2, bounds.maxY + dimOffset);
    doc.text(formatDistance(dataWidth, units), wMid.x, wMid.y + 3, { align: 'center' });

    const hP1 = toPage(bounds.maxX + dimOffset, bounds.minY);
    const hP2 = toPage(bounds.maxX + dimOffset, bounds.maxY);
    doc.line(hP1.x, hP1.y, hP2.x, hP2.y);
    doc.line(hP1.x - tickH, hP1.y, hP1.x + tickH, hP1.y);
    doc.line(hP2.x - tickH, hP2.y, hP2.x + tickH, hP2.y);
    const hMid = toPage(bounds.maxX + dimOffset, (bounds.minY + bounds.maxY) / 2);
    doc.text(formatDistance(dataHeight, units), hMid.x + 3, hMid.y, { align: 'center', angle: 90 });

    // === Custom user measurements ===
    if (floor.measurements && floor.measurements.length > 0) {
      doc.setDrawColor(80, 80, 80);
      doc.setLineWidth(0.15);
      doc.setFontSize(6);
      doc.setTextColor(60, 60, 60);

      for (const m of floor.measurements) {
        const mP1 = toPage(m.p1[0], m.p1[1]);
        const mP2 = toPage(m.p2[0], m.p2[1]);
        doc.line(mP1.x, mP1.y, mP2.x, mP2.y);
        doc.line(mP1.x - tickH, mP1.y - tickH, mP1.x + tickH, mP1.y + tickH);
        doc.line(mP2.x - tickH, mP2.y - tickH, mP2.x + tickH, mP2.y + tickH);
        const mMid = toPage((m.p1[0] + m.p2[0]) / 2, (m.p1[1] + m.p2[1]) / 2);
        doc.text(m.text, mMid.x, mMid.y - 1.5, { align: 'center' });
      }
    }

    // === Custom user text notes ===
    if (textNotes.length > 0) {
      doc.setFontSize(8);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(30, 41, 59);

      for (const note of textNotes) {
        const pt = toPage(note.pos[0], note.pos[1]);
        doc.text(note.text, pt.x, pt.y, { align: 'center' });
      }
    }

    // === Right-Side Column: Room Schedule & Attached Utility / Panel Photos ===
    const schedX = paper.width - baseMargin.right - scheduleWidth + 2;
    const schedW = scheduleWidth - 2;
    let rightColY = baseMargin.top;
    const rightColBottom = baseMargin.top + outerHeight - 10;

    if (hasSchedule) {
      const maxSchedH = photoSymbols.length > 0 ? Math.max(30, outerHeight - 10 - 58) : (outerHeight - 10);
      const schedH = drawPDFRoomSchedule(doc, labeledRooms, schedX, rightColY, schedW, maxSchedH, units);
      rightColY += schedH + 4;
    }

    if (photoSymbols.length > 0) {
      drawPDFPhotoCallouts(doc, photoSymbols, schedX, rightColY, schedW, rightColBottom - rightColY);
    }

    // === North Arrow ===
    if (showNorth) {
      const northX = margin.left + drawWidth - 6;
      const northY = baseMargin.top + 8;
      drawPDFNorthArrow(doc, northX, northY, northAngle);
    }

    // === Title Block ===
    const tbHeight = 20;
    const tbY = paper.height - tbHeight - 5;
    const tbX = baseMargin.left;
    const tbWidth = outerWidth;

    doc.setDrawColor(0);
    doc.setLineWidth(0.4);
    doc.rect(tbX, tbY, tbWidth, tbHeight);

    doc.line(tbX + tbWidth * 0.5, tbY, tbX + tbWidth * 0.5, tbY + tbHeight);
    doc.line(tbX + tbWidth * 0.75, tbY, tbX + tbWidth * 0.75, tbY + tbHeight);

    doc.setTextColor(0, 0, 0);
    doc.setFontSize(11);
    doc.setFont('helvetica', 'bold');
    doc.text(projectName, tbX + 5, tbY + 7);

    const totalArea = labeledRooms.reduce((sum, r) => sum + (r.area || 0), 0);
    const floorSubtitle = labeledRooms.length > 0
      ? `${floor.name || `Floor ${i + 1}`} · ${labeledRooms.length} ${labeledRooms.length === 1 ? 'room' : 'rooms'} · ${formatArea(totalArea, units)}`
      : (floor.name || `Floor ${i + 1}`);

    doc.setFontSize(8);
    doc.setFont('helvetica', 'normal');
    doc.text(floorSubtitle, tbX + 5, tbY + 12.5);

    const clientAddr = [metadata?.client, metadata?.address].filter(Boolean).join(' · ');
    if (clientAddr) {
      doc.setFontSize(7);
      doc.setTextColor(90, 90, 90);
      doc.text(clientAddr, tbX + 5, tbY + 17.5);
    }

    doc.setTextColor(0, 0, 0);
    doc.setFontSize(8.5);
    doc.text(`Scale: ${formatScaleLabel(scale, units)}`, tbX + tbWidth * 0.5 + 4, tbY + 7);

    const dateStr = new Date().toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
    doc.setFontSize(7.5);
    doc.text(dateStr, tbX + tbWidth * 0.5 + 4, tbY + 12.5);

    if (metadata?.author) {
      doc.setFontSize(7);
      doc.setTextColor(90, 90, 90);
      doc.text(`Drawn by: ${metadata.author}`, tbX + tbWidth * 0.5 + 4, tbY + 17.5);
    }

    // Optional custom logo in right title block cell
    let rightTextX = tbX + tbWidth * 0.75 + 4;
    if (metadata?.logoDataUrl && typeof metadata.logoDataUrl === 'string' && metadata.logoDataUrl.startsWith('data:image/')) {
      try {
        const imgType = metadata.logoDataUrl.includes('image/png') ? 'PNG' : 'JPEG';
        doc.addImage(metadata.logoDataUrl, imgType, rightTextX, tbY + 2.5, 14, 14);
        rightTextX += 16.5;
      } catch {
        // Ignore invalid/corrupt logo payloads cleanly
      }
    }

    doc.setFontSize(7);
    doc.setTextColor(100, 100, 100);
    const rightHeader = metadata?.sheetNumber
      ? `Sheet ${metadata.sheetNumber}`
      : 'Bay Scallop · FloorPlan Extractor';
    doc.text(rightHeader, rightTextX, tbY + 7);
    doc.text(`Page ${i + 1} of ${floors.length}`, rightTextX, tbY + 12.5);
    if (metadata?.sheetNumber) {
      doc.text('Bay Scallop Extractor', rightTextX, tbY + 17.5);
    }

    // === Exact Unit-Accurate Scale Bar ===
    const scaleBar = computeScaleBar(scale, units, 55);
    const sbY = tbY - 8;
    const scaleBarMm = scaleBar.widthMm;
    const sbX = paper.width - baseMargin.right - Math.max(scaleBarMm, 20);

    doc.setDrawColor(0);
    doc.setLineWidth(0.3);
    doc.setFillColor(0, 0, 0);

    const segments = 4;
    const segWidth = scaleBarMm / segments;
    for (let s = 0; s < segments; s++) {
      if (s % 2 === 0) {
        doc.rect(sbX + s * segWidth, sbY, segWidth, 2, 'F');
      } else {
        doc.rect(sbX + s * segWidth, sbY, segWidth, 2);
      }
    }

    doc.setFontSize(6);
    doc.setTextColor(0, 0, 0);
    doc.text('0', sbX, sbY - 1);
    doc.text(scaleBar.label, sbX + scaleBarMm, sbY - 1, { align: 'right' });
  }

  return { doc, fileName };
}

/**
 * Trigger PDF download or save via File System Access API
 * @param {jsPDF} doc - The PDF document
 * @param {string} fileName - Suggested file name
 */
export async function savePDF(doc, fileName) {
  const pdfBlob = doc.output('blob');
  return saveBlobFile(pdfBlob, fileName, {
    mimeType: 'application/pdf',
    description: 'PDF Document',
    extension: '.pdf',
  });
}
