/**
 * Single source of truth for architectural & MEP/utility symbol geometry in 2D world space (meters).
 * Supports architectural openings/circulation (door, window, archway, stairs) and
 * contractor/trade utility markers (outlet, switch, panel, sink, toilet, shutoff).
 * Consumed by FloorPlanEditor, BlueprintPreview, PDFExporter, and VectorExporter (SVG & DXF).
 */

export const SYMBOL_CATALOG = {
  door:    { label: 'Door',          trade: 'architecture', dxfLayer: 'DOORS',      defaultWidth: 0.9,  wallSnapped: true,  breaksWall: true },
  window:  { label: 'Window',        trade: 'architecture', dxfLayer: 'WINDOWS',    defaultWidth: 1.2,  wallSnapped: true,  breaksWall: true },
  archway: { label: 'Archway',       trade: 'architecture', dxfLayer: 'OPENINGS',   defaultWidth: 1.2,  wallSnapped: true,  breaksWall: true },
  stairs:  { label: 'Stairs',        trade: 'architecture', dxfLayer: 'STAIRS',     defaultWidth: 1.0,  wallSnapped: false, breaksWall: false },
  outlet:  { label: 'Outlet',        trade: 'electrical',   dxfLayer: 'ELECTRICAL', defaultWidth: 0.28, wallSnapped: true,  breaksWall: false },
  switch:  { label: 'Light Switch',  trade: 'electrical',   dxfLayer: 'ELECTRICAL', defaultWidth: 0.28, wallSnapped: true,  breaksWall: false },
  panel:   { label: 'Breaker Panel', trade: 'electrical',   dxfLayer: 'ELECTRICAL', defaultWidth: 0.55, wallSnapped: true,  breaksWall: false },
  sink:       { label: 'Sink / Basin',  trade: 'plumbing',     dxfLayer: 'PLUMBING',   defaultWidth: 0.65, wallSnapped: true,  breaksWall: false },
  shower:     { label: 'Shower / Tub',  trade: 'plumbing',     dxfLayer: 'PLUMBING',   defaultWidth: 0.95, wallSnapped: true,  breaksWall: false },
  toilet:     { label: 'Toilet',        trade: 'plumbing',     dxfLayer: 'PLUMBING',   defaultWidth: 0.45, wallSnapped: true,  breaksWall: false },
  shutoff:    { label: 'Water Shutoff', trade: 'plumbing',     dxfLayer: 'PLUMBING',   defaultWidth: 0.34, wallSnapped: true,  breaksWall: false },
  mini_split: { label: 'Mini-Split AC',         trade: 'hvac',         dxfLayer: 'HVAC',       defaultWidth: 0.85, wallSnapped: true,  breaksWall: false },
  wall_ac:    { label: 'In-Wall AC',            trade: 'hvac',         dxfLayer: 'HVAC',       defaultWidth: 0.66, wallSnapped: true,  breaksWall: false },
  window_ac:  { label: 'Window AC',             trade: 'hvac',         dxfLayer: 'HVAC',       defaultWidth: 0.58, wallSnapped: true,  breaksWall: false },
  heat_pump:  { label: 'Heat Pump / Condenser', trade: 'hvac',         dxfLayer: 'HVAC',       defaultWidth: 0.90, wallSnapped: true,  breaksWall: false },
};

export const ALLOWED_SYMBOL_KINDS = new Set(Object.keys(SYMBOL_CATALOG));
export const MEP_SYMBOL_KINDS = new Set([
  'outlet', 'switch', 'panel',
  'sink', 'shower', 'toilet', 'shutoff',
  'mini_split', 'wall_ac', 'window_ac', 'heat_pump',
]);

export const HVAC_PLACEMENT_OPTIONS = [
  { value: 'ground', label: 'Ground / Pad', short: 'GND' },
  { value: 'wall_bracket', label: 'Hanging on Wall', short: 'WALL' },
  { value: 'crawlspace', label: 'In Crawlspace', short: 'CRAWL' },
];
export const ALLOWED_HVAC_PLACEMENTS = new Set(HVAC_PLACEMENT_OPTIONS.map((o) => o.value));

export function getSymbolMeta(kind) {
  return SYMBOL_CATALOG[kind] || SYMBOL_CATALOG.door;
}

export function getSymbolTrade(kind) {
  return (SYMBOL_CATALOG[kind] || SYMBOL_CATALOG.door).trade;
}

export function getDefaultSymbolWidth(kind) {
  return (SYMBOL_CATALOG[kind] || SYMBOL_CATALOG.door).defaultWidth;
}

/**
 * Computes normalized world-space geometry primitives for any architectural or MEP symbol.
 * @param {{ kind: string, pos: [number, number], angle?: number, width?: number, length?: number, swing?: number, note?: string }} sym
 * @returns {Object}
 */
export function computeSymbolGeometry(sym) {
  const angle = sym.angle || 0;
  const swing = sym.swing === -1 ? -1 : 1;
  const ux = Math.cos(angle);
  const uy = Math.sin(angle);
  const vx = -uy * swing;
  const vy = ux * swing;
  const posX = sym.pos[0];
  const posY = sym.pos[1];
  const pt = (u, v) => [posX + ux * u + vx * v, posY + uy * u + vy * v];
  const trade = getSymbolTrade(sym.kind);

  // --- Electrical: Duplex Outlet (circle offset from wall + 2 prong lines) ---
  if (sym.kind === 'outlet') {
    const size = sym.width || 0.28;
    const r = size * 0.38;
    const offset = r * 1.35;
    const center = pt(0, offset);
    const prongSep = r * 0.42;
    return {
      kind: 'outlet',
      trade,
      width: size,
      swing,
      center,
      radius: r,
      lines: [
        [pt(-prongSep, 0), pt(-prongSep, offset + r * 0.9)],
        [pt(prongSep, 0), pt(prongSep, offset + r * 0.9)],
      ],
      polygons: [],
      circles: [{ center, radius: r, filled: false }],
      labelPos: null,
      label: null,
    };
  }

  // --- Electrical: Light Switch (wall stem + circle + 'S' label) ---
  if (sym.kind === 'switch') {
    const size = sym.width || 0.28;
    const r = size * 0.42;
    const center = pt(0, r * 1.45);
    return {
      kind: 'switch',
      trade,
      width: size,
      swing,
      center,
      radius: r,
      lines: [[pt(0, 0), pt(0, r * 0.45)]],
      polygons: [],
      circles: [{ center, radius: r, filled: false }],
      labelPos: center,
      label: 'S',
    };
  }

  // --- Electrical: Breaker Panel / Main Box (half-shaded architectural panel box) ---
  if (sym.kind === 'panel') {
    const w = sym.width || 0.55;
    const d = Math.max(0.18, w * 0.42);
    const hw = w * 0.5;
    const box = [pt(-hw, 0), pt(hw, 0), pt(hw, d), pt(-hw, d)];
    const halfFill = [pt(-hw, 0), pt(hw, 0), pt(hw, d * 0.5), pt(-hw, d * 0.5)];
    return {
      kind: 'panel',
      trade,
      width: w,
      swing,
      center: pt(0, d * 0.5),
      lines: [],
      polygons: [
        { points: box, filled: false },
        { points: halfFill, filled: true },
      ],
      circles: [],
      labelPos: pt(0, d + 0.16),
      label: sym.note ? sym.note : 'PNL',
    };
  }

  // --- Plumbing: Sink / Basin (counter/rim rect + inner basin + drain dot + optional GD disposal badge) ---
  if (sym.kind === 'sink') {
    const w = sym.width || 0.65;
    const d = Math.max(0.42, w * 0.72);
    const hw = w * 0.5;
    const outer = [pt(-hw, 0), pt(hw, 0), pt(hw, d), pt(-hw, d)];
    const pad = Math.min(w, d) * 0.14;
    const inner = [pt(-hw + pad, pad), pt(hw - pad, pad), pt(hw - pad, d - pad), pt(-hw + pad, d - pad)];
    const drain = pt(0, d * 0.42);
    const disposalTag = sym.hasDisposal ? 'GD' : null;
    const label = sym.note
      ? (sym.hasDisposal ? `${sym.note} (GD)` : sym.note)
      : disposalTag;
    return {
      kind: 'sink',
      trade,
      width: w,
      swing,
      hasDisposal: Boolean(sym.hasDisposal),
      center: pt(0, d * 0.5),
      lines: [[pt(0, 0), pt(0, pad * 1.3)]],
      polygons: [
        { points: outer, filled: false },
        { points: inner, filled: false },
      ],
      circles: [{ center: drain, radius: Math.max(0.035, Math.min(w, d) * 0.08), filled: true }],
      labelPos: label ? pt(0, d + 0.14) : null,
      label,
    };
  }

  // --- Plumbing: Shower / Tub Stall (enclosure rect + diagonal floor slope lines + center drain) ---
  if (sym.kind === 'shower') {
    const w = sym.width || 0.95;
    const d = sym.length || w;
    const hw = w * 0.5;
    const c1 = pt(-hw, 0);
    const c2 = pt(hw, 0);
    const c3 = pt(hw, d);
    const c4 = pt(-hw, d);
    const center = pt(0, d * 0.5);
    const drainR = Math.max(0.05, Math.min(w, d) * 0.08);
    return {
      kind: 'shower',
      trade,
      width: w,
      length: d,
      swing,
      center,
      lines: [
        [c1, c3],
        [c2, c4],
      ],
      polygons: [{ points: [c1, c2, c3, c4], filled: false }],
      circles: [{ center, radius: drainR, filled: false }],
      labelPos: sym.note ? pt(0, d + 0.16) : null,
      label: sym.note || null,
    };
  }

  // --- Plumbing: Toilet (wall tank rect + front bowl circle) ---
  if (sym.kind === 'toilet') {
    const w = sym.width || 0.45;
    const tankD = w * 0.42;
    const hw = w * 0.5;
    const tank = [pt(-hw, 0), pt(hw, 0), pt(hw, tankD), pt(-hw, tankD)];
    const bowlR = w * 0.4;
    const bowlCenter = pt(0, tankD + bowlR * 0.85);
    return {
      kind: 'toilet',
      trade,
      width: w,
      swing,
      center: bowlCenter,
      lines: [],
      polygons: [{ points: tank, filled: false }],
      circles: [{ center: bowlCenter, radius: bowlR, filled: false }],
      labelPos: null,
      label: null,
    };
  }

  // --- Plumbing: Main Water Shutoff / Plumbing Stack (valve bowtie + 'W' badge) ---
  if (sym.kind === 'shutoff') {
    const size = sym.width || 0.34;
    const r = size * 0.44;
    const offset = r * 1.4;
    const center = pt(0, offset);
    const tri1 = [pt(-r, offset - r * 0.65), pt(-r, offset + r * 0.65), center];
    const tri2 = [pt(r, offset - r * 0.65), pt(r, offset + r * 0.65), center];
    return {
      kind: 'shutoff',
      trade,
      width: size,
      swing,
      center,
      radius: r,
      lines: [[pt(0, 0), pt(0, offset - r * 0.3)]],
      polygons: [
        { points: tri1, filled: false },
        { points: tri2, filled: true },
      ],
      circles: [],
      labelPos: pt(0, offset + r + 0.14),
      label: sym.note ? sym.note : 'W',
    };
  }

  // --- HVAC: Wall-Mounted Mini-Split AC Indoor Head ---
  if (sym.kind === 'mini_split') {
    const w = sym.width || 0.85;
    const d = Math.max(0.20, w * 0.28);
    const hw = w * 0.5;
    const box = [pt(-hw, 0), pt(hw, 0), pt(hw, d), pt(-hw, d)];
    return {
      kind: 'mini_split',
      trade,
      width: w,
      swing,
      center: pt(0, d * 0.5),
      lines: [
        [pt(-hw * 0.82, d * 0.56), pt(hw * 0.82, d * 0.56)],
        [pt(-hw * 0.82, d * 0.80), pt(hw * 0.82, d * 0.80)],
      ],
      polygons: [{ points: box, filled: false }],
      circles: [],
      labelPos: pt(0, d + 0.16),
      label: sym.note ? sym.note : 'MS',
    };
  }

  // --- HVAC: Through-Wall / In-Wall AC Sleeve Unit ---
  if (sym.kind === 'wall_ac') {
    const w = sym.width || 0.66;
    const d = Math.max(0.40, w * 0.62);
    const hw = w * 0.5;
    const vOut = -d * 0.45;
    const vIn = d * 0.55;
    const box = [pt(-hw, vOut), pt(hw, vOut), pt(hw, vIn), pt(-hw, vIn)];
    return {
      kind: 'wall_ac',
      trade,
      width: w,
      swing,
      center: pt(0, (vOut + vIn) * 0.5),
      lines: [
        [pt(-hw, 0), pt(hw, 0)],
        [pt(-hw, vOut), pt(hw, 0)],
        [pt(hw, vOut), pt(-hw, 0)],
        [pt(-hw * 0.78, vIn * 0.58), pt(hw * 0.78, vIn * 0.58)],
      ],
      polygons: [{ points: box, filled: false }],
      circles: [],
      labelPos: pt(0, vIn + 0.16),
      label: sym.note ? sym.note : 'AC',
    };
  }

  // --- HVAC: Window-Mounted AC Unit (with side sash wings) ---
  if (sym.kind === 'window_ac') {
    const w = sym.width || 0.58;
    const d = Math.max(0.40, w * 0.68);
    const hw = w * 0.5;
    const wing = 0.14;
    const vOut = -d * 0.45;
    const vIn = d * 0.55;
    const box = [pt(-hw, vOut), pt(hw, vOut), pt(hw, vIn), pt(-hw, vIn)];
    return {
      kind: 'window_ac',
      trade,
      width: w,
      swing,
      center: pt(0, (vOut + vIn) * 0.5),
      lines: [
        [pt(-hw - wing, 0), pt(-hw, 0)],
        [pt(hw, 0), pt(hw + wing, 0)],
        [pt(-hw - wing, -0.05), pt(-hw - wing, 0.05)],
        [pt(hw + wing, -0.05), pt(hw + wing, 0.05)],
        [pt(-hw * 0.78, vIn * 0.55), pt(hw * 0.78, vIn * 0.55)],
        [pt(-hw * 0.78, vOut * 0.55), pt(hw * 0.78, vOut * 0.55)],
      ],
      polygons: [{ points: box, filled: false }],
      circles: [],
      labelPos: pt(0, vIn + 0.16),
      label: sym.note ? sym.note : 'WAC',
    };
  }

  // --- HVAC: Outdoor Heat Pump / Split Condenser Unit (Ground Pad, Hanging on Wall, or Crawlspace) ---
  if (sym.kind === 'heat_pump') {
    const w = sym.width || 0.90;
    const d = Math.max(0.38, w * 0.48);
    const hw = w * 0.5;
    const placement = ALLOWED_HVAC_PLACEMENTS.has(sym.placement) ? sym.placement : 'ground';
    const standOff = placement === 'wall_bracket' ? 0.10 : placement === 'ground' ? 0.14 : 0.04;
    const v0 = standOff;
    const v1 = standOff + d;
    const c1 = pt(-hw, v0);
    const c2 = pt(hw, v0);
    const c3 = pt(hw, v1);
    const c4 = pt(-hw, v1);
    const center = pt(0, (v0 + v1) * 0.5);
    const fanR = Math.min(w, d) * 0.34;
    const lines = [];
    if (placement === 'wall_bracket') {
      lines.push(
        [pt(-hw * 0.62, 0), pt(-hw * 0.62, v0)],
        [pt(hw * 0.62, 0), pt(hw * 0.62, v0)]
      );
    } else if (placement === 'crawlspace') {
      lines.push([c1, c3], [c2, c4]);
    }
    // Fan cross-blades inside condenser circle
    const fDiag = fanR * 0.7;
    lines.push(
      [pt(-fDiag, (v0 + v1) * 0.5 - fDiag), pt(fDiag, (v0 + v1) * 0.5 + fDiag)],
      [pt(-fDiag, (v0 + v1) * 0.5 + fDiag), pt(fDiag, (v0 + v1) * 0.5 - fDiag)]
    );
    const shortTag = placement === 'wall_bracket' ? 'WALL' : placement === 'crawlspace' ? 'CRAWL' : 'GND';
    const label = sym.note ? `${sym.note} (${shortTag})` : `HP (${shortTag})`;
    return {
      kind: 'heat_pump',
      trade,
      width: w,
      swing,
      placement,
      center,
      lines,
      polygons: [{ points: [c1, c2, c3, c4], filled: false }],
      circles: [{ center, radius: fanR, filled: false }],
      labelPos: pt(0, v1 + 0.17),
      label,
    };
  }

  // --- Architecture: Stairs ---
  if (sym.kind === 'stairs') {
    const width = sym.width || 1.0;
    const length = sym.length || 2.8;
    const hw = width * 0.5;
    const hl = length * 0.5;
    const sx = -uy;
    const sy = ux;
    const spt = (u, v) => [posX + ux * u + sx * v, posY + uy * u + sy * v];

    const corners = [spt(-hl, -hw), spt(hl, -hw), spt(hl, hw), spt(-hl, hw)];
    const numTreads = Math.max(4, Math.min(18, Math.round(length / 0.28)));
    const treads = [];
    for (let t = 1; t < numTreads; t++) {
      const f = -hl + (t / numTreads) * length;
      treads.push([spt(f, -hw), spt(f, hw)]);
    }

    const a0 = spt(-swing * hl * 0.72, 0);
    const a1 = spt(swing * hl * 0.72, 0);
    const headLen = Math.min(0.24, width * 0.28);
    const h1 = spt(swing * hl * 0.72 - swing * headLen, headLen * 0.7);
    const h2 = spt(swing * hl * 0.72 - swing * headLen, -headLen * 0.7);
    const labelPos = spt(-swing * hl * 0.22, 0);

    return {
      kind: 'stairs',
      trade,
      width,
      length,
      swing,
      corners,
      treads,
      arrowShaft: [a0, a1],
      arrowHeads: [[a1, h1], [a1, h2]],
      labelPos,
      label: 'UP',
    };
  }

  // --- Architecture: Wall Openings (door, window, archway) ---
  const width = sym.width || getDefaultSymbolWidth(sym.kind);
  const half = width * 0.5;
  const nx = -uy * swing;
  const ny = ux * swing;

  const p1 = [posX - ux * half, posY - uy * half];
  const p2 = [posX + ux * half, posY + uy * half];

  if (sym.kind === 'archway') {
    const jx = -uy * 0.085;
    const jy = ux * 0.085;
    return {
      kind: 'archway',
      trade,
      width,
      swing,
      p1,
      p2,
      jambs: [
        [[p1[0] - jx, p1[1] - jy], [p1[0] + jx, p1[1] + jy]],
        [[p2[0] - jx, p2[1] - jy], [p2[0] + jx, p2[1] + jy]],
      ],
      centerLine: [p1, p2],
    };
  }

  if (sym.kind === 'window') {
    const px = -uy * 0.055;
    const py = ux * 0.055;
    const f1a = [p1[0] - px, p1[1] - py];
    const f1b = [p2[0] - px, p2[1] - py];
    const f2a = [p1[0] + px, p1[1] + py];
    const f2b = [p2[0] + px, p2[1] + py];
    return {
      kind: 'window',
      trade,
      width,
      swing,
      p1,
      p2,
      frames: [[f1a, f1b], [f2a, f2b]],
      endCaps: [[f1a, f2a], [f1b, f2b]],
      glass: [p1, p2],
    };
  }

  const tip = [p1[0] + nx * width, p1[1] + ny * width];
  const sweepFlag = swing === 1 ? 0 : 1;

  return {
    kind: 'door',
    trade,
    width,
    swing,
    p1,
    p2,
    tip,
    leaf: [p1, tip],
    arc: {
      hinge: p1,
      radius: width,
      start: tip,
      end: p2,
      sweepFlag,
      samplePoints(steps = 12) {
        const pts = [tip];
        for (let s = 1; s <= steps; s++) {
          const t = (s / steps) * (Math.PI / 2);
          const cosT = Math.cos(t);
          const sinT = Math.sin(t);
          pts.push([
            p1[0] + (nx * cosT + ux * sinT) * width,
            p1[1] + (ny * cosT + uy * sinT) * width,
          ]);
        }
        return pts;
      },
    },
  };
}
