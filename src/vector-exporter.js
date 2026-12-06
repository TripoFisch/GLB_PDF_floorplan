/**
 * Vector Exporters — generates standalone architectural SVG, AutoCAD R12 DXF
 * (single-floor and multi-floor side-by-side), and high-DPI PNG files.
 */
import { formatDistance, formatArea } from './utils/geometry.js';
import { computeSymbolGeometry, MEP_SYMBOL_KINDS, getSymbolMeta } from './utils/symbol-geometry.js';
import { saveBlobFile, saveTextFile } from './utils/file-save.js';
import { resolveRoomLabels } from './room-detector.js';

export { saveTextFile };

const METERS_TO_FEET = 3.28084;

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getBoundsFallback(floor) {
  if (floor?.bounds) return floor.bounds;
  return { minX: 0, minY: 0, maxX: 10, maxY: 10 };
}

/**
 * Builds a clean, layered architectural SVG document for a floor plan.
 * Coordinates are in meters (1 SVG unit = 1 meter, with viewBox padded around plan).
 * @param {{ projectName?: string, floor: Object, units?: 'imperial'|'metric', showRooms?: boolean, showNorth?: boolean, northAngle?: number, wallThickness?: number }} opts
 * @returns {string}
 */
export function buildSVG({
  projectName = 'Floor Plan',
  floor,
  units = 'imperial',
  showRooms = true,
  showNorth = false,
  northAngle = 0,
  wallThickness = 0,
}) {
  const walls = floor?.walls || floor?.segments || [];
  const rooms = floor?.rooms || [];
  const symbols = floor?.symbols || [];
  const measurements = floor?.measurements || [];
  const textNotes = floor?.textNotes || [];
  const labeledRooms = resolveRoomLabels(rooms, textNotes);
  const bounds = getBoundsFallback(floor);

  const dataW = Math.max(1, bounds.maxX - bounds.minX);
  const dataH = Math.max(1, bounds.maxY - bounds.minY);
  const pad = Math.max(0.8, Math.min(2.5, Math.max(dataW, dataH) * 0.14));
  const vbX = bounds.minX - pad;
  const vbY = bounds.minY - pad;
  const vbW = dataW + pad * 2;
  const vbH = dataH + pad * 2;
  const wallStroke = wallThickness > 0 ? Math.max(0.08, Math.min(0.35, wallThickness)) : 0.08;

  const lines = [];
  lines.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  lines.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vbX.toFixed(4)} ${vbY.toFixed(4)} ${vbW.toFixed(4)} ${vbH.toFixed(4)}" width="${Math.round(vbW * 80)}" height="${Math.round(vbH * 80)}">`
  );
  lines.push(`  <title>${escapeXml(projectName)} — ${escapeXml(floor?.name || 'Floor 1')}</title>`);
  lines.push(`  <rect x="${vbX.toFixed(4)}" y="${vbY.toFixed(4)}" width="${vbW.toFixed(4)}" height="${vbH.toFixed(4)}" fill="#ffffff" />`);

  // Rooms layer
  if (showRooms && labeledRooms.length > 0) {
    const fills = ['#f1f5f9', '#ecfdf5', '#f5f3ff', '#fffbeb'];
    lines.push('  <g id="rooms">');
    labeledRooms.forEach((room, idx) => {
      if (!room.polygon || room.polygon.length < 3) return;
      const pts = room.polygon.map(([x, y]) => `${x.toFixed(4)},${y.toFixed(4)}`).join(' ');
      lines.push(`    <polygon points="${pts}" fill="${fills[idx % fills.length]}" stroke="none" />`);
    });
    lines.push('  </g>');
  }

  // Walls layer
  lines.push(`  <g id="walls" stroke="#0f172a" stroke-width="${wallStroke.toFixed(3)}" stroke-linecap="round" fill="none">`);
  for (const [a, b] of walls) {
    lines.push(`    <line x1="${a[0].toFixed(4)}" y1="${a[1].toFixed(4)}" x2="${b[0].toFixed(4)}" y2="${b[1].toFixed(4)}" />`);
  }
  lines.push('  </g>');

  // Architectural symbols (doors, windows, archways, stairs)
  if (symbols.length > 0) {
    lines.push('  <g id="symbols">');
    for (const sym of symbols) {
      const g = computeSymbolGeometry(sym);
      if (MEP_SYMBOL_KINDS.has(g.kind)) {
        const stroke = g.trade === 'electrical' ? '#b45309' : g.trade === 'hvac' ? '#6d28d9' : '#0e7490';
        const tint = g.trade === 'electrical' ? '#fef3c7' : g.trade === 'hvac' ? '#f3e8ff' : '#ecfeff';
        for (const poly of g.polygons || []) {
          const pts = poly.points.map(([x, y]) => `${x.toFixed(4)},${y.toFixed(4)}`).join(' ');
          lines.push(`    <polygon points="${pts}" fill="${poly.filled ? stroke : tint}" stroke="${stroke}" stroke-width="0.03" />`);
        }
        for (const [a, b] of g.lines || []) {
          lines.push(`    <line x1="${a[0].toFixed(4)}" y1="${a[1].toFixed(4)}" x2="${b[0].toFixed(4)}" y2="${b[1].toFixed(4)}" stroke="${stroke}" stroke-width="0.03" />`);
        }
        for (const c of g.circles || []) {
          lines.push(`    <circle cx="${c.center[0].toFixed(4)}" cy="${c.center[1].toFixed(4)}" r="${c.radius.toFixed(4)}" fill="${c.filled ? stroke : tint}" stroke="${stroke}" stroke-width="0.03" />`);
        }
        const labelText = g.label || sym.note;
        const labelAnchor = g.labelPos || (sym.note ? g.center : null);
        if (labelText && labelAnchor) {
          lines.push(`    <text x="${labelAnchor[0].toFixed(4)}" y="${labelAnchor[1].toFixed(4)}" font-size="0.16" font-weight="700" font-family="sans-serif" text-anchor="middle" dominant-baseline="central" fill="${stroke}">${escapeXml(labelText)}</text>`);
        }
        continue;
      }
      if (g.kind === 'stairs') {
        lines.push(`    <polygon points="${g.corners.map(([x, y]) => `${x.toFixed(4)},${y.toFixed(4)}`).join(' ')}" fill="#ffffff" stroke="#0f172a" stroke-width="0.045" />`);
        for (const [t1, t2] of g.treads) {
          lines.push(`    <line x1="${t1[0].toFixed(4)}" y1="${t1[1].toFixed(4)}" x2="${t2[0].toFixed(4)}" y2="${t2[1].toFixed(4)}" stroke="#64748b" stroke-width="0.025" />`);
        }
        const [a0, a1] = g.arrowShaft;
        lines.push(`    <line x1="${a0[0].toFixed(4)}" y1="${a0[1].toFixed(4)}" x2="${a1[0].toFixed(4)}" y2="${a1[1].toFixed(4)}" stroke="#0f172a" stroke-width="0.04" />`);
        for (const [ha, hb] of g.arrowHeads) {
          lines.push(`    <line x1="${ha[0].toFixed(4)}" y1="${ha[1].toFixed(4)}" x2="${hb[0].toFixed(4)}" y2="${hb[1].toFixed(4)}" stroke="#0f172a" stroke-width="0.04" />`);
        }
        lines.push(`    <text x="${g.labelPos[0].toFixed(4)}" y="${g.labelPos[1].toFixed(4)}" font-size="0.22" font-weight="700" font-family="sans-serif" text-anchor="middle" dominant-baseline="central" fill="#0f172a">${g.label}</text>`);
        continue;
      }

      const [x1, y1] = g.p1;
      const [x2, y2] = g.p2;
      lines.push(`    <line x1="${x1.toFixed(4)}" y1="${y1.toFixed(4)}" x2="${x2.toFixed(4)}" y2="${y2.toFixed(4)}" stroke="#ffffff" stroke-width="${Math.max(0.14, wallStroke + 0.04).toFixed(3)}" />`);

      if (g.kind === 'archway') {
        for (const [ja, jb] of g.jambs) {
          lines.push(`    <line x1="${ja[0].toFixed(4)}" y1="${ja[1].toFixed(4)}" x2="${jb[0].toFixed(4)}" y2="${jb[1].toFixed(4)}" stroke="#0f172a" stroke-width="0.04" />`);
        }
        lines.push(`    <line x1="${x1.toFixed(4)}" y1="${y1.toFixed(4)}" x2="${x2.toFixed(4)}" y2="${y2.toFixed(4)}" stroke="#64748b" stroke-width="0.025" stroke-dasharray="0.08 0.06" />`);
      } else if (g.kind === 'window') {
        for (const [fa, fb] of g.frames) {
          lines.push(`    <line x1="${fa[0].toFixed(4)}" y1="${fa[1].toFixed(4)}" x2="${fb[0].toFixed(4)}" y2="${fb[1].toFixed(4)}" stroke="#0f172a" stroke-width="0.03" />`);
        }
        lines.push(`    <line x1="${x1.toFixed(4)}" y1="${y1.toFixed(4)}" x2="${x2.toFixed(4)}" y2="${y2.toFixed(4)}" stroke="#2563eb" stroke-width="0.025" />`);
      } else {
        const [tx, ty] = g.tip;
        lines.push(`    <line x1="${x1.toFixed(4)}" y1="${y1.toFixed(4)}" x2="${tx.toFixed(4)}" y2="${ty.toFixed(4)}" stroke="#0f172a" stroke-width="0.045" />`);
        lines.push(`    <path d="M ${tx.toFixed(4)} ${ty.toFixed(4)} A ${g.width.toFixed(4)} ${g.width.toFixed(4)} 0 0 ${g.arc.sweepFlag} ${x2.toFixed(4)} ${y2.toFixed(4)}" fill="none" stroke="#64748b" stroke-width="0.025" stroke-dasharray="0.08 0.06" />`);
      }
    }
    lines.push('  </g>');
  }

  // Dimensions layer
  const dimOff = Math.max(0.3, Math.min(1.0, Math.min(dataW, dataH) * 0.1));
  const fontSize = Math.max(0.14, Math.min(0.32, Math.min(dataW, dataH) * 0.05));
  lines.push('  <g id="dimensions" stroke="#64748b" stroke-width="0.02" fill="#475569" font-family="sans-serif">');
  lines.push(`    <line x1="${bounds.minX.toFixed(4)}" y1="${(bounds.maxY + dimOff).toFixed(4)}" x2="${bounds.maxX.toFixed(4)}" y2="${(bounds.maxY + dimOff).toFixed(4)}" />`);
  lines.push(`    <text x="${((bounds.minX + bounds.maxX) / 2).toFixed(4)}" y="${(bounds.maxY + dimOff + fontSize * 1.2).toFixed(4)}" font-size="${fontSize.toFixed(3)}" text-anchor="middle" stroke="none">${escapeXml(formatDistance(dataW, units))}</text>`);
  lines.push(`    <line x1="${(bounds.maxX + dimOff).toFixed(4)}" y1="${bounds.minY.toFixed(4)}" x2="${(bounds.maxX + dimOff).toFixed(4)}" y2="${bounds.maxY.toFixed(4)}" />`);
  const hx = bounds.maxX + dimOff + fontSize * 1.2;
  const hy = (bounds.minY + bounds.maxY) / 2;
  lines.push(`    <text x="${hx.toFixed(4)}" y="${hy.toFixed(4)}" font-size="${fontSize.toFixed(3)}" text-anchor="middle" stroke="none" transform="rotate(-90 ${hx.toFixed(4)} ${hy.toFixed(4)})">${escapeXml(formatDistance(dataH, units))}</text>`);

  for (const m of measurements) {
    const mx = (m.p1[0] + m.p2[0]) / 2;
    const my = (m.p1[1] + m.p2[1]) / 2;
    lines.push(`    <line x1="${m.p1[0].toFixed(4)}" y1="${m.p1[1].toFixed(4)}" x2="${m.p2[0].toFixed(4)}" y2="${m.p2[1].toFixed(4)}" stroke="#2563eb" />`);
    lines.push(`    <text x="${mx.toFixed(4)}" y="${(my - fontSize * 0.4).toFixed(4)}" font-size="${fontSize.toFixed(3)}" text-anchor="middle" fill="#1e3a8a" stroke="none">${escapeXml(m.text)}</text>`);
  }
  lines.push('  </g>');

  // Room labels & Notes layer
  lines.push('  <g id="notes" font-family="sans-serif" text-anchor="middle">');
  if (showRooms) {
    for (const room of labeledRooms) {
      const anchor = room.interiorPoint || room.centroid;
      if (!anchor) continue;
      if (!room.hasManualNote) {
        lines.push(`    <text x="${anchor[0].toFixed(4)}" y="${(anchor[1] - fontSize * 0.3).toFixed(4)}" font-size="${(fontSize * 1.05).toFixed(3)}" font-weight="600" fill="#1e293b">${escapeXml(room.displayName)}</text>`);
      }
      lines.push(`    <text x="${anchor[0].toFixed(4)}" y="${(anchor[1] + (room.hasManualNote ? fontSize * 1.3 : fontSize * 0.9)).toFixed(4)}" font-size="${(fontSize * 0.85).toFixed(3)}" fill="#64748b">${escapeXml(formatArea(room.area, units))}</text>`);
    }
  }
  for (const n of textNotes) {
    lines.push(`    <text x="${n.pos[0].toFixed(4)}" y="${n.pos[1].toFixed(4)}" font-size="${(fontSize * 1.1).toFixed(3)}" font-weight="600" fill="#0f172a">${escapeXml(n.text)}</text>`);
  }
  lines.push('  </g>');

  if (showNorth) {
    const r = Math.max(0.28, Math.min(0.5, Math.min(dataW, dataH) * 0.06));
    const nx = vbX + vbW - pad * 0.5;
    const ny = vbY + pad * 0.5;
    lines.push(`  <g id="north-arrow" transform="rotate(${northAngle} ${nx.toFixed(4)} ${ny.toFixed(4)})">`);
    lines.push(`    <circle cx="${nx.toFixed(4)}" cy="${ny.toFixed(4)}" r="${r.toFixed(4)}" fill="none" stroke="#0f172a" stroke-width="0.025" />`);
    lines.push(`    <polygon points="${nx.toFixed(4)},${(ny - r * 0.85).toFixed(4)} ${(nx - r * 0.35).toFixed(4)},${(ny + r * 0.4).toFixed(4)} ${nx.toFixed(4)},${(ny + r * 0.15).toFixed(4)}" fill="#0f172a" />`);
    lines.push(`    <polygon points="${nx.toFixed(4)},${(ny - r * 0.85).toFixed(4)} ${(nx + r * 0.35).toFixed(4)},${(ny + r * 0.4).toFixed(4)} ${nx.toFixed(4)},${(ny + r * 0.15).toFixed(4)}" fill="none" stroke="#0f172a" stroke-width="0.02" />`);
    lines.push(`    <text x="${nx.toFixed(4)}" y="${(ny - r * 1.15).toFixed(4)}" font-size="${(r * 0.7).toFixed(3)}" font-weight="700" font-family="sans-serif" text-anchor="middle" fill="#0f172a">N</text>`);
    lines.push('  </g>');
  }

  lines.push('</svg>');
  return lines.join('\n');
}

function emitFloorEntitiesDXF(floor, { offsetX = 0, units, scaleFactor, textHeight, pushPair }) {
  const walls = floor?.walls || floor?.segments || [];
  const rooms = floor?.rooms || [];
  const symbols = floor?.symbols || [];
  const measurements = floor?.measurements || [];
  const textNotes = floor?.textNotes || [];
  const labeledRooms = resolveRoomLabels(rooms, textNotes);

  const toX = (x) => ((x + offsetX) * scaleFactor).toFixed(4);
  const toY = (y) => (-y * scaleFactor).toFixed(4);

  const emitLine = (layer, x1, y1, x2, y2) => {
    pushPair(0, 'LINE');
    pushPair(8, layer);
    pushPair(10, toX(x1));
    pushPair(20, toY(y1));
    pushPair(30, 0);
    pushPair(11, toX(x2));
    pushPair(21, toY(y2));
    pushPair(31, 0);
  };

  const emitText = (layer, x, y, text) => {
    pushPair(0, 'TEXT');
    pushPair(8, layer);
    pushPair(10, toX(x));
    pushPair(20, toY(y));
    pushPair(30, 0);
    pushPair(40, textHeight);
    pushPair(1, String(text));
  };

  for (const [a, b] of walls) {
    emitLine('WALLS', a[0], a[1], b[0], b[1]);
  }

  for (const sym of symbols) {
    const g = computeSymbolGeometry(sym);
    if (MEP_SYMBOL_KINDS.has(g.kind)) {
      const layer = getSymbolMeta(g.kind).dxfLayer;
      for (const poly of g.polygons || []) {
        const pts = poly.points;
        for (let k = 0; k < pts.length; k++) {
          const a = pts[k];
          const b = pts[(k + 1) % pts.length];
          emitLine(layer, a[0], a[1], b[0], b[1]);
        }
      }
      for (const [a, b] of g.lines || []) {
        emitLine(layer, a[0], a[1], b[0], b[1]);
      }
      for (const c of g.circles || []) {
        pushPair(0, 'CIRCLE');
        pushPair(8, layer);
        pushPair(10, toX(c.center[0]));
        pushPair(20, toY(c.center[1]));
        pushPair(30, 0);
        pushPair(40, (c.radius * scaleFactor).toFixed(4));
      }
      const labelText = g.label || sym.note;
      const labelAnchor = g.labelPos || (sym.note ? g.center : null);
      if (labelText && labelAnchor) {
        emitText(layer, labelAnchor[0], labelAnchor[1], labelText);
      }
      continue;
    }
    if (g.kind === 'stairs') {
      const [c1, c2, c3, c4] = g.corners;
      emitLine('STAIRS', c1[0], c1[1], c2[0], c2[1]);
      emitLine('STAIRS', c2[0], c2[1], c3[0], c3[1]);
      emitLine('STAIRS', c3[0], c3[1], c4[0], c4[1]);
      emitLine('STAIRS', c4[0], c4[1], c1[0], c1[1]);
      for (const [t1, t2] of g.treads) {
        emitLine('STAIRS', t1[0], t1[1], t2[0], t2[1]);
      }
      const [a0, a1] = g.arrowShaft;
      emitLine('STAIRS', a0[0], a0[1], a1[0], a1[1]);
      for (const [ha, hb] of g.arrowHeads) {
        emitLine('STAIRS', ha[0], ha[1], hb[0], hb[1]);
      }
      emitText('STAIRS', g.labelPos[0], g.labelPos[1], g.label);
      continue;
    }

    const [hx, hy] = g.p1;
    const [lx, ly] = g.p2;

    if (g.kind === 'archway') {
      for (const [ja, jb] of g.jambs) {
        emitLine('OPENINGS', ja[0], ja[1], jb[0], jb[1]);
      }
      emitLine('OPENINGS', hx, hy, lx, ly);
    } else if (g.kind === 'window') {
      for (const [fa, fb] of g.frames) {
        emitLine('WINDOWS', fa[0], fa[1], fb[0], fb[1]);
      }
      emitLine('WINDOWS', hx, hy, lx, ly);
    } else {
      const [tx, ty] = g.tip;
      emitLine('DOORS', hx, hy, tx, ty);

      const normDeg = (deg) => ((deg % 360) + 360) % 360;
      const aLatch = normDeg((Math.atan2(-(ly - hy), lx - hx) * 180) / Math.PI);
      const aTip = normDeg((Math.atan2(-(ty - hy), tx - hx) * 180) / Math.PI);
      const ccwSpan = normDeg(aTip - aLatch);
      const startAngle = ccwSpan <= 180 ? aLatch : aTip;
      const endAngle = ccwSpan <= 180 ? aTip : aLatch;

      pushPair(0, 'ARC');
      pushPair(8, 'DOORS');
      pushPair(10, toX(hx));
      pushPair(20, toY(hy));
      pushPair(30, 0);
      pushPair(40, (g.width * scaleFactor).toFixed(4));
      pushPair(50, startAngle.toFixed(2));
      pushPair(51, endAngle.toFixed(2));
    }
  }

  for (const m of measurements) {
    emitLine('DIMENSIONS', m.p1[0], m.p1[1], m.p2[0], m.p2[1]);
    emitText('DIMENSIONS', (m.p1[0] + m.p2[0]) * 0.5, (m.p1[1] + m.p2[1]) * 0.5, m.text);
  }

  for (const room of labeledRooms) {
    const anchor = room.interiorPoint || room.centroid;
    if (!anchor) continue;
    emitText('ROOMS', anchor[0], anchor[1], `${room.displayName} (${formatArea(room.area, units)})`);
  }
  for (const n of textNotes) {
    emitText('NOTES', n.pos[0], n.pos[1], n.text);
  }
}

/**
 * Builds an AutoCAD R12 (AC1009) ASCII DXF document with layers for Walls, Doors, Windows,
 * Openings, Stairs, Rooms, Dimensions, and Notes. Supports single `floor` or side-by-side `floors`.
 * @param {{ floor?: Object, floors?: Array<Object>, units?: 'imperial'|'metric' }} opts
 * @returns {string}
 */
export function buildDXF({ floor, floors, units = 'imperial' }) {
  const floorList = Array.isArray(floors) && floors.length > 0 ? floors : (floor ? [floor] : []);
  const scaleFactor = units === 'metric' ? 1 : METERS_TO_FEET;
  const insUnits = units === 'metric' ? 6 : 2;
  const textHeight = (units === 'metric' ? 0.22 : 0.72).toFixed(4);

  const out = [];
  const pushPair = (code, val) => {
    out.push(String(code), String(val));
  };

  pushPair(0, 'SECTION');
  pushPair(2, 'HEADER');
  pushPair(9, '$ACADVER');
  pushPair(1, 'AC1009');
  pushPair(9, '$INSUNITS');
  pushPair(70, insUnits);
  pushPair(0, 'ENDSEC');

  const layers = [
    ['WALLS', 7],
    ['DOORS', 3],
    ['WINDOWS', 5],
    ['OPENINGS', 6],
    ['STAIRS', 1],
    ['ELECTRICAL', 40],
    ['PLUMBING', 140],
    ['HVAC', 200],
    ['ROOMS', 4],
    ['DIMENSIONS', 8],
    ['NOTES', 2],
  ];
  pushPair(0, 'SECTION');
  pushPair(2, 'TABLES');
  pushPair(0, 'TABLE');
  pushPair(2, 'LAYER');
  pushPair(70, layers.length);
  for (const [name, color] of layers) {
    pushPair(0, 'LAYER');
    pushPair(2, name);
    pushPair(70, 0);
    pushPair(62, color);
    pushPair(6, 'CONTINUOUS');
  }
  pushPair(0, 'ENDTAB');
  pushPair(0, 'ENDSEC');

  pushPair(0, 'SECTION');
  pushPair(2, 'ENTITIES');

  let cursorX = 0;
  for (let i = 0; i < floorList.length; i++) {
    const f = floorList[i];
    const b = getBoundsFallback(f);
    const offsetX = i === 0 ? 0 : cursorX - b.minX;
    emitFloorEntitiesDXF(f, { offsetX, units, scaleFactor, textHeight, pushPair });
    if (floorList.length > 1) {
      pushPair(0, 'TEXT');
      pushPair(8, 'NOTES');
      pushPair(10, ((b.minX + offsetX) * scaleFactor).toFixed(4));
      pushPair(20, (-(b.minY - 0.8) * scaleFactor).toFixed(4));
      pushPair(30, 0);
      pushPair(40, (Number(textHeight) * 1.4).toFixed(4));
      pushPair(1, String(f.name || `Floor ${i + 1}`));
    }
    cursorX = (b.maxX + offsetX) + 3.0;
  }

  pushPair(0, 'ENDSEC');
  pushPair(0, 'EOF');

  return out.join('\n');
}

/**
 * Renders an SVG DOM element (such as the live blueprint sheet preview) to a high-DPI PNG file.
 * @param {SVGSVGElement} svgElement
 * @param {string} fileName
 * @param {{ targetWidth?: number }} [options]
 */
export async function exportSVGElementToPNG(svgElement, fileName = 'floorplan.png', { targetWidth = 2400 } = {}) {
  if (!svgElement) throw new Error('No blueprint SVG available to render.');

  const clone = svgElement.cloneNode(true);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');

  const vb = svgElement.viewBox?.baseVal;
  const aspect = (vb && vb.width > 0 && vb.height > 0) ? vb.height / vb.width : 1 / 1.414;
  const width = Math.max(800, targetWidth);
  const height = Math.round(width * aspect);
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));

  const xml = new XMLSerializer().serializeToString(clone);
  const svgBlob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
  const svgUrl = URL.createObjectURL(svgBlob);

  try {
    const img = await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Failed to rasterize blueprint SVG.'));
      image.src = svgUrl;
    });

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const pngBlob = await new Promise((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG encoding failed.'))), 'image/png');
    });

    return await saveBlobFile(pngBlob, fileName, {
      mimeType: 'image/png',
      description: 'PNG Image',
      extension: '.png',
    });
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}
