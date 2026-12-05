/**
 * Single source of truth for architectural symbol geometry (door, window, archway, stairs)
 * in 2D world space (meters). Consumed by FloorPlanEditor, BlueprintPreview, PDFExporter,
 * and VectorExporter (SVG & DXF) so every renderer stays 100% consistent.
 */

export function getDefaultSymbolWidth(kind) {
  if (kind === 'door') return 0.9;
  if (kind === 'stairs') return 1.0;
  return 1.2;
}

/**
 * Computes normalized world-space geometry primitives for an architectural symbol.
 * @param {{ kind: 'door'|'window'|'archway'|'stairs', pos: [number, number], angle?: number, width?: number, length?: number, swing?: number }} sym
 * @returns {Object}
 */
export function computeSymbolGeometry(sym) {
  const angle = sym.angle || 0;
  const swing = sym.swing === -1 ? -1 : 1;
  const ux = Math.cos(angle);
  const uy = Math.sin(angle);
  const posX = sym.pos[0];
  const posY = sym.pos[1];

  if (sym.kind === 'stairs') {
    const width = sym.width || 1.0;
    const length = sym.length || 2.8;
    const hw = width * 0.5;
    const hl = length * 0.5;
    const vx = -uy;
    const vy = ux;
    const pt = (u, v) => [posX + ux * u + vx * v, posY + uy * u + vy * v];

    const corners = [pt(-hl, -hw), pt(hl, -hw), pt(hl, hw), pt(-hl, hw)];
    const numTreads = Math.max(4, Math.min(18, Math.round(length / 0.28)));
    const treads = [];
    for (let t = 1; t < numTreads; t++) {
      const f = -hl + (t / numTreads) * length;
      treads.push([pt(f, -hw), pt(f, hw)]);
    }

    const a0 = pt(-swing * hl * 0.72, 0);
    const a1 = pt(swing * hl * 0.72, 0);
    const headLen = Math.min(0.24, width * 0.28);
    const h1 = pt(swing * hl * 0.72 - swing * headLen, headLen * 0.7);
    const h2 = pt(swing * hl * 0.72 - swing * headLen, -headLen * 0.7);
    const labelPos = pt(-swing * hl * 0.22, 0);

    return {
      kind: 'stairs',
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
      width,
      swing,
      p1,
      p2,
      frames: [[f1a, f1b], [f2a, f2b]],
      endCaps: [[f1a, f2a], [f1b, f2b]],
      glass: [p1, p2],
    };
  }

  // Door: leaf from hinge (p1) perpendicular by width, plus 90-deg quarter-circle swing arc to latch (p2)
  const tip = [p1[0] + nx * width, p1[1] + ny * width];
  const sweepFlag = swing === 1 ? 0 : 1;

  return {
    kind: 'door',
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
