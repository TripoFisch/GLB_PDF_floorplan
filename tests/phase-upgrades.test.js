import { describe, it, expect } from 'vitest';
import {
  pointInPolygon,
  polygonAreaAndCentroid,
  polygonInteriorPoint,
  douglasPeucker,
  splitSegmentsAtIntersections,
  splitSegmentAtPoint,
  computeDominantWallAngle,
  rotatePoint,
  parseLengthInputMeters,
} from '../src/utils/geometry.js';
import { computeSymbolGeometry } from '../src/utils/symbol-geometry.js';
import { extractMultiSliceCrossSection, detectWallMountedACUnits } from '../src/cross-section.js';
import { detectRooms, resolveRoomLabels } from '../src/room-detector.js';
import { PlanDocument } from '../src/editor/plan-document.js';
import { buildDXF, buildSVG } from '../src/vector-exporter.js';
import { buildPlanData, parsePlanData } from '../src/plan-data-exporter.js';
import { exportPDF } from '../src/pdf-exporter.js';
import fs from 'node:fs';
import path from 'node:path';
import { buildTuskFishTakeoff, dispatchTuskFishHook } from '../src/integrations/tuskfish-hooks.js';
import {
  BRIDGE_CHANNEL,
  mountBayScallopBridge,
  isTrustedOrigin,
} from '../src/integrations/bridge-transport.js';
import {
  FLOOR_PLANS_COLLECTION,
  createMemoryRecordStore,
  setStorageDriver,
  resetStorageDriver,
  saveProjectSnapshot,
  listProjectSnapshots,
  loadProjectSnapshot,
  saveAutosaveDraft,
  loadAutosaveDraft,
} from '../src/state/project-db.js';
import { MeshWorkerClient } from '../src/workers/mesh-worker-client.js';

describe('Phase 1–3 Optimizations, Refactored Seams & TuskFish Hooks', () => {
  it('computes a guaranteed interior point for concave L-shaped rooms where centroid lies outside', () => {
    // Narrow L-shape whose geometric centroid falls outside the concave corner
    const lRoom = [
      [0, 0], [6, 0], [6, 1], [1, 1], [1, 6], [0, 6],
    ];
    const { centroid } = polygonAreaAndCentroid(lRoom);
    expect(pointInPolygon(centroid, lRoom)).toBe(false);

    const interior = polygonInteriorPoint(lRoom, centroid);
    expect(pointInPolygon(interior, lRoom)).toBe(true);

    // Build segments from L-room and verify detectRooms uses an interior centroid
    const segs = lRoom.map((p, i) => [p, lRoom[(i + 1) % lRoom.length]]);
    const rooms = detectRooms(segs, 0.05);
    expect(rooms).toHaveLength(1);
    expect(pointInPolygon(rooms[0].centroid, lRoom)).toBe(true);
    expect(pointInPolygon(rooms[0].interiorPoint, lRoom)).toBe(true);
  });

  it('spatial-grid splitSegmentsAtIntersections handles >60 grid segments accurately', () => {
    // 10x10 crossing grid (20 lines) + 40 extra isolated segments (> 48 threshold triggers spatial grid)
    const segs = [];
    for (let i = 0; i < 10; i++) {
      segs.push([[i, 0], [i, 9]]);
      segs.push([[0, i], [9, i]]);
    }
    for (let k = 0; k < 40; k++) {
      segs.push([[20 + k * 2, 0], [20 + k * 2 + 1, 0]]);
    }
    const split = splitSegmentsAtIntersections(segs, 0.02);
    // Each of the 20 grid lines crosses 8 interior perpendicular lines -> 9 sub-segments each = 180 + 40 = 220
    expect(split.length).toBe(220);
  });

  it('runs iterative Douglas-Peucker safely on a 5,000-point polyline', () => {
    const pts = [];
    for (let i = 0; i < 5000; i++) {
      pts.push([i * 0.01, Math.sin(i * 0.001) * 0.005]);
    }
    const simplified = douglasPeucker(pts, 0.02);
    expect(simplified.length).toBe(2);
    expect(simplified[0]).toEqual(pts[0]);
    expect(simplified[1]).toEqual(pts[pts.length - 1]);
  });

  it('single-pass trig-free computeDominantWallAngle aligns negative and positive rotations', () => {
    for (const deg of [-22, -7, 15, 33]) {
      const rad = (deg * Math.PI) / 180;
      const center = [5, 5];
      const walls = [
        [[0, 0], [8, 0]],
        [[8, 0], [8, 5]],
        [[8, 5], [0, 5]],
        [[0, 5], [0, 0]],
      ].map(([a, b]) => [rotatePoint(a, center, rad), rotatePoint(b, center, rad)]);
      const correction = computeDominantWallAngle(walls);
      expect((correction * 180) / Math.PI).toBeCloseTo(-deg, 0);
    }
  });

  it('parses imperial and metric length inputs accurately', () => {
    expect(parseLengthInputMeters("10' 6\"", 'imperial')).toBeCloseTo(10.5 * 0.3048, 4);
    expect(parseLengthInputMeters('36"', 'imperial')).toBeCloseTo(0.9144, 4);
    expect(parseLengthInputMeters('250 cm', 'imperial')).toBeCloseTo(2.5, 4);
    expect(parseLengthInputMeters('3.2m', 'imperial')).toBeCloseTo(3.2, 4);
    expect(parseLengthInputMeters('4.5', 'metric')).toBeCloseTo(4.5, 4);
    expect(parseLengthInputMeters('', 'imperial')).toBeNull();
  });

  it('extractMultiSliceCrossSection keeps full-height walls and filters low furniture', () => {
    const pos = [];
    const idx = [];
    let v = 0;
    const addQuadWall = (x0, z0, x1, z1, y0, y1) => {
      pos.push(x0, y0, z0, x1, y0, z1, x1, y1, z1, x0, y1, z0);
      idx.push(v, v + 1, v + 2, v, v + 2, v + 3);
      v += 4;
    };

    // Full-height room walls (y = 0 .. 2.6m)
    addQuadWall(0, 0, 5, 0, 0, 2.6);
    addQuadWall(5, 0, 5, 4, 0, 2.6);
    addQuadWall(5, 4, 0, 4, 0, 2.6);
    addQuadWall(0, 4, 0, 0, 0, 2.6);

    // Low furniture box in center of room (only exists at y = 0.0 .. 1.0m -> absent at 1.3m & 1.75m)
    addQuadWall(2, 1.5, 3, 1.5, 0, 1.0);
    addQuadWall(3, 1.5, 3, 2.5, 0, 1.0);
    addQuadWall(3, 2.5, 2, 2.5, 0, 1.0);
    addQuadWall(2, 2.5, 2, 1.5, 0, 1.0);

    const meshes = [{ positions: new Float32Array(pos), indices: new Uint32Array(idx) }];
    const filtered = extractMultiSliceCrossSection(meshes, 0, '+y', {
      offsets: [0.85, 1.3, 1.75],
      minConsensus: 2,
      simplifyEpsilon: 0.02,
    });

    expect(filtered.segments).toHaveLength(4);
    const rooms = detectRooms(filtered.segments, 0.05);
    expect(rooms).toHaveLength(1);
    expect(rooms[0].area).toBeCloseTo(20, 1);
  });

  it('computes unified architectural symbol geometry for door, window, archway, and stairs', () => {
    const door = computeSymbolGeometry({ kind: 'door', pos: [2, 0], angle: 0, width: 0.9, swing: 1 });
    expect(door.arc.samplePoints(8)).toHaveLength(9);

    const win = computeSymbolGeometry({ kind: 'window', pos: [2, 0], angle: 0, width: 1.2 });
    expect(win.frames).toHaveLength(2);
    expect(win.endCaps).toHaveLength(2);

    const arch = computeSymbolGeometry({ kind: 'archway', pos: [2, 0], angle: 0, width: 1.4 });
    expect(arch.jambs).toHaveLength(2);

    const stairs = computeSymbolGeometry({ kind: 'stairs', pos: [2, 2], angle: 0, width: 1.0, length: 2.8 });
    expect(stairs.corners).toHaveLength(4);
    expect(stairs.treads.length).toBeGreaterThanOrEqual(4);
    expect(stairs.label).toBe('UP');
  });

  it('PlanDocument uses copy-on-write undo, splits walls, and cleans intersections', () => {
    const doc = new PlanDocument();
    doc.scanWalls = [[[0, 0], [6, 0]], [[6, 0], [6, 4]]];
    doc.draftedWalls = [[[0, 2], [6, 2]]];

    const originalScanRef = doc.scanWalls;
    // Mutating only notes should share the scanWalls reference without cloning it
    doc.pushUndo({ notes: true });
    doc.textNotes.push({ id: 't1', pos: [3, 1], text: 'Den' });
    expect(doc.scanWalls).toBe(originalScanRef);
    expect(doc.undo()).toBe(true);
    expect(doc.textNotes).toHaveLength(0);

    // Split drafted wall at midpoint
    expect(splitSegmentAtPoint([[0, 2], [6, 2]], [3, 2])).toHaveLength(2);
    expect(doc.splitWallAt('drafted', 0, [3, 2])).toBe(true);
    expect(doc.draftedWalls).toHaveLength(2);

    // Clean crossing walls
    doc.draftedWalls = [[[0, 2], [4, 2]], [[2, 0], [2, 4]]];
    expect(doc.cleanWallIntersections(0.05)).toBe(2);
    expect(doc.draftedWalls).toHaveLength(4);
  });

  it('exports multi-floor side-by-side DXF and thick-wall SVG', () => {
    const f1 = {
      name: 'Ground Floor',
      walls: [[[0, 0], [4, 0]], [[4, 0], [4, 3]], [[4, 3], [0, 3]], [[0, 3], [0, 0]]],
      rooms: [],
      bounds: { minX: 0, minY: 0, maxX: 4, maxY: 3 },
    };
    const f2 = {
      name: 'Upper Floor',
      walls: [[[0, 0], [3, 0]], [[3, 0], [3, 3]], [[3, 3], [0, 3]], [[0, 3], [0, 0]]],
      rooms: [],
      bounds: { minX: 0, minY: 0, maxX: 3, maxY: 3 },
    };

    const dxf = buildDXF({ floors: [f1, f2], units: 'imperial' });
    expect(dxf).toContain('Ground Floor');
    expect(dxf).toContain('Upper Floor');

    const svg = buildSVG({ floor: f1, wallThickness: 0.18 });
    expect(svg).toContain('stroke-width="0.180"');
  });

  it('builds TuskFish takeoff payload and dispatches custom integration hooks', () => {
    const walls = [[[0, 0], [5, 0]], [[5, 0], [5, 4]], [[5, 4], [0, 4]], [[0, 4], [0, 0]]];
    const textNotes = [{ id: 'n1', pos: [2.5, 2], text: 'Master Bedroom' }];
    const rooms = resolveRoomLabels(detectRooms(walls, 0.05), textNotes);

    const takeoff = buildTuskFishTakeoff({
      projectName: 'Coastal Remodel',
      units: 'imperial',
      metadata: { client: 'Alex', address: '10 Ocean Ave' },
      floors: [
        {
          name: 'Floor 1',
          floorHeight: 0,
          ceilingHeight: 3.0,
          rooms,
          textNotes,
          symbols: [
            { kind: 'door', pos: [2.5, 0], angle: 0, width: 0.9, swing: 1 },
            { kind: 'window', pos: [5, 2], angle: Math.PI / 2, width: 1.2, swing: 1 },
          ],
        },
      ],
    });

    expect(takeoff.schema).toBe('tuskfish-takeoff-v1');
    expect(takeoff.roomCount).toBe(1);
    expect(takeoff.rooms[0].name).toBe('Master Bedroom');
    expect(takeoff.totals.floorAreaM2).toBeCloseTo(20, 1);
    expect(takeoff.totals.perimeterM).toBeCloseTo(18, 1);
    // Gross wall area = 18m * 3m = 54 m², minus 1 door (1.89) and 1 window (1.44) => ~50.67 m²
    expect(takeoff.totals.grossWallAreaM2).toBeCloseTo(54, 1);
    expect(takeoff.totals.netWallAreaM2).toBeCloseTo(50.67, 1);
    expect(takeoff.totals.openings.doors).toBe(1);
    expect(takeoff.totals.openings.windows).toBe(1);

    const res = dispatchTuskFishHook('estimate', { takeoff, answers: { scope: 'interior-painting' } });
    expect(res.dispatched).toBe(true);
  });

  it('supports Electrical & Plumbing utility markers across geometry, JSON round-trip, SVG, DXF, and PDF', () => {
    const mepSymbols = [
      { id: 'e1', kind: 'panel', pos: [0, 2], angle: Math.PI / 2, width: 0.55, swing: 1, note: '200A Main' },
      { id: 'e2', kind: 'outlet', pos: [4, 0], angle: 0, width: 0.28, swing: 1, note: 'GFCI' },
      { id: 'e3', kind: 'switch', pos: [2, 0], angle: 0, width: 0.28, swing: 1 },
      { id: 'p1', kind: 'shutoff', pos: [0, 3], angle: Math.PI / 2, width: 0.34, swing: 1, note: 'Main Valve' },
      { id: 'p2', kind: 'sink', pos: [5, 2], angle: Math.PI / 2, width: 0.65, swing: -1, note: 'Kitchen Sink' },
      { id: 'p3', kind: 'toilet', pos: [5, 3.5], angle: Math.PI / 2, width: 0.45, swing: -1 },
    ];

    for (const s of mepSymbols) {
      const geom = computeSymbolGeometry(s);
      expect(geom.kind).toBe(s.kind);
      expect(['electrical', 'plumbing']).toContain(geom.trade);
    }

    const floor = {
      name: 'Floor 1',
      walls: [[[0, 0], [5, 0]], [[5, 0], [5, 4]], [[5, 4], [0, 4]], [[0, 4], [0, 0]]],
      symbols: mepSymbols,
      bounds: { minX: 0, minY: 0, maxX: 5, maxY: 4 },
    };

    const json = buildPlanData({ projectName: 'MEP Test', floors: [floor] });
    const parsed = parsePlanData(JSON.stringify(json));
    expect(parsed.floors[0].symbols).toHaveLength(6);
    expect(parsed.floors[0].symbols[0].note).toBe('200A Main');
    expect(parsed.floors[0].symbols[4].note).toBe('Kitchen Sink');

    const svg = buildSVG({ floor: parsed.floors[0] });
    expect(svg).toContain('200A Main');
    expect(svg).toContain('Kitchen Sink');

    const dxf = buildDXF({ floor: parsed.floors[0], units: 'imperial' });
    expect(dxf).toContain('ELECTRICAL');
    expect(dxf).toContain('PLUMBING');
    expect(dxf).toContain('CIRCLE');

    const { doc } = exportPDF({ projectName: 'MEP Test', floors: [parsed.floors[0]] });
    expect(doc.output('arraybuffer').byteLength).toBeGreaterThan(1500);
  });

  it('computes trim, electrical/plumbing routing runs, and works for incomplete open-wall houses', () => {
    // Incomplete house: only 2 walls (no closed room loop!), plus breaker panel, outlet, shutoff, sink, door, and manual ruler
    const takeoff = buildTuskFishTakeoff({
      projectName: 'Partial Kitchen Remodel',
      units: 'imperial',
      floors: [
        {
          name: 'Floor 1',
          floorHeight: 0,
          ceilingHeight: 3.0,
          walls: [[[0, 0], [5, 0]], [[5, 0], [5, 4]]], // 9m open wall length, 0 closed rooms
          rooms: [],
          measurements: [{ id: 'm1', p1: [0, 0], p2: [3, 0], text: "9' 10\"" }],
          textNotes: [{ id: 'n1', pos: [2, 1], text: 'Island goes here' }],
          symbols: [
            { id: 'd1', kind: 'door', pos: [1, 0], angle: 0, width: 0.9, swing: 1 },
            { id: 'e0', kind: 'panel', pos: [0, 0], angle: 0, width: 0.55, swing: 1, note: '200A' },
            { id: 'e1', kind: 'outlet', pos: [3, 4], angle: 0, width: 0.28, swing: 1, note: 'Fridge 20A' },
            { id: 'p0', kind: 'shutoff', pos: [0, 1], angle: 0, width: 0.34, swing: 1 },
            { id: 'p1', kind: 'sink', pos: [4, 4], angle: 0, width: 0.65, swing: 1 },
          ],
        },
      ],
    });

    expect(takeoff.completeness.hasClosedRooms).toBe(false);
    expect(takeoff.completeness.isIncompletePlan).toBe(true);
    expect(takeoff.completeness.totalWallLengthM).toBeCloseTo(9, 2);
    // Open-wall painting estimate: 9m * 3m = 27 m², minus 1 door (0.9 * 2.1 = 1.89) = 25.11 m²
    expect(takeoff.trades.painting.basedOnOpenWalls).toBe(true);
    expect(takeoff.trades.painting.grossWallAreaM2).toBeCloseTo(27, 1);
    expect(takeoff.trades.painting.netWallAreaM2).toBeCloseTo(25.11, 1);
    // Trim baseboard: 9m - 0.9m door = 8.1m
    expect(takeoff.trades.trimCarpentry.baseboardLinearM).toBeCloseTo(8.1, 1);
    expect(takeoff.trades.trimCarpentry.doorCasingCount).toBe(1);
    // Electrical run from panel (0,0) -> outlet (3,4): straight = 5m, manhattan = 7m
    expect(takeoff.trades.electrical.panelCount).toBe(1);
    expect(takeoff.trades.electrical.outletCount).toBe(1);
    expect(takeoff.trades.electrical.fixtures[0].nearestPanelRun.straightLineM).toBeCloseTo(5, 2);
    expect(takeoff.trades.electrical.fixtures[0].nearestPanelRun.manhattanRunM).toBeCloseTo(7, 2);
    // Plumbing run from shutoff (0,1) -> sink (4,4): straight = 5m, manhattan = 7m
    expect(takeoff.trades.plumbing.shutoffCount).toBe(1);
    expect(takeoff.trades.plumbing.sinkCount).toBe(1);
    expect(takeoff.trades.plumbing.fixtures[0].nearestShutoffRun.straightLineM).toBeCloseTo(5, 2);
    expect(takeoff.trades.plumbing.fixtures[0].nearestShutoffRun.manhattanRunM).toBeCloseTo(7, 2);
    // Annotations & trade flags
    expect(takeoff.annotations.measurements).toHaveLength(1);
    expect(takeoff.annotations.textNotes).toHaveLength(1);
    expect(takeoff.detectedTrades).toEqual(expect.arrayContaining(['painting', 'trim-carpentry', 'electrical', 'plumbing']));
  });

  it('MeshWorkerClient gracefully falls back to main-thread slicing in Node', async () => {
    const client = new MeshWorkerClient();
    const pos = new Float32Array([
      0, 0, 0, 4, 0, 0, 4, 3, 0, 0, 3, 0,
    ]);
    const idx = new Uint32Array([0, 1, 2, 0, 2, 3]);
    const modelData = { meshes: [{ positions: pos, indices: idx, triangleCount: 2 }] };

    const { crossSection } = await client.slice(modelData, 1.5, '+y', { simplifyEpsilon: 0.02 });
    expect(crossSection.segments).toHaveLength(1);
    client.dispose();
  });

  it('supports InSinkErator garbage disposal on sink, shower/tub symbol, and breaker panel photo callout across exports & hooks', () => {
    // Valid 1x1 PNG data URL so jsPDF.addImage parses headers cleanly in Node tests
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

    const walls = [
      [[0, 0], [5, 0]],
      [[5, 0], [5, 4]],
      [[5, 4], [0, 4]],
      [[0, 4], [0, 0]],
    ];
    const symbols = [
      { id: 's_sink', kind: 'sink', pos: [2.0, 0], angle: 0, width: 0.65, swing: 1, note: 'Kitchen', hasDisposal: true },
      { id: 's_shower', kind: 'shower', pos: [4.0, 2.0], angle: Math.PI / 2, width: 0.95, length: 1.4, swing: 1, note: 'Walk-In' },
      { id: 's_shutoff', kind: 'shutoff', pos: [0.5, 0], angle: 0, width: 0.34, swing: 1, note: 'Main Valve' },
      { id: 's_panel', kind: 'panel', pos: [0, 2.0], angle: Math.PI / 2, width: 0.55, swing: 1, note: '200A Box', photoDataUrl: tinyPng },
    ];

    const sinkGeom = computeSymbolGeometry(symbols[0]);
    expect(sinkGeom.hasDisposal).toBe(true);
    expect(sinkGeom.label).toBe('Kitchen (GD)');

    const showerGeom = computeSymbolGeometry(symbols[1]);
    expect(showerGeom.lines).toHaveLength(2);
    expect(showerGeom.circles).toHaveLength(1);
    expect(showerGeom.length).toBe(1.4);

    // JSON round-trip preserves hasDisposal, shower length, and panel photoDataUrl
    const exported = buildPlanData({ projectName: 'Plumbing & Panel Test', walls, symbols });
    const parsed = parsePlanData(JSON.stringify(exported));
    const pSyms = parsed.floors[0].symbols;
    expect(pSyms.find((s) => s.kind === 'sink')?.hasDisposal).toBe(true);
    expect(pSyms.find((s) => s.kind === 'shower')?.length).toBeCloseTo(1.4, 2);
    expect(pSyms.find((s) => s.kind === 'panel')?.photoDataUrl).toBe(tinyPng);

    // SVG & DXF include GD badge and PLUMBING layer
    const floor = parsed.floors[0];
    const svg = buildSVG({ projectName: 'Test', floor });
    expect(svg).toContain('Kitchen (GD)');
    expect(svg).toContain('Walk-In');

    const dxf = buildDXF({ floor });
    expect(dxf).toContain('PLUMBING');
    expect(dxf).toContain('Kitchen (GD)');

    // PDF export embeds framed breaker panel photo callout without throwing
    const { doc } = exportPDF({ projectName: 'Test', floors: [floor], includeRoomSchedule: true });
    expect(doc.getNumberOfPages()).toBe(1);

    // Silent takeoff captures disposal count, shower count, panel photo, and flags electrical even with only a disposal sink
    const takeoff = buildTuskFishTakeoff({ projectName: 'Test', floors: [floor] });
    expect(takeoff.totals.utilities.disposals).toBe(1);
    expect(takeoff.totals.utilities.showers).toBe(1);
    expect(takeoff.totals.utilities.panelPhotos).toBe(1);
    expect(takeoff.trades.plumbing.disposalCount).toBe(1);
    expect(takeoff.trades.plumbing.showerCount).toBe(1);
    expect(takeoff.trades.electrical.panelPhotoCount).toBe(1);
    expect(takeoff.trades.electrical.panels[0].hasPhoto).toBe(true);
    expect(takeoff.trades.plumbing.fixtures.find((f) => f.kind === 'shower')?.nearestShutoffRun).not.toBeNull();

    // Disposal alone triggers electrical trade opportunity even when no panels/outlets exist
    const disposalOnlyTakeoff = buildTuskFishTakeoff({
      projectName: 'Kitchen Only',
      floors: [{ name: 'Floor 1', walls: [[[0, 0], [3, 0]]], symbols: [symbols[0]] }],
    });
    expect(disposalOnlyTakeoff.detectedTrades).toContain('electrical');
    expect(disposalOnlyTakeoff.detectedTrades).toContain('plumbing');
  });

  it('supports Mini-Split, In-Wall, Window AC, and Heat Pump placements (ground / wall / crawlspace) across exports & hooks', () => {
    const walls = [
      [[0, 0], [6, 0]],
      [[6, 0], [6, 4]],
      [[6, 4], [0, 4]],
      [[0, 4], [0, 0]],
    ];
    const symbols = [
      { id: 'h_ms', kind: 'mini_split', pos: [2.0, 0], angle: 0, width: 0.85, swing: 1, note: '12k Head' },
      { id: 'h_wac', kind: 'wall_ac', pos: [6, 2.0], angle: Math.PI / 2, width: 0.66, swing: 1 },
      { id: 'h_win', kind: 'window_ac', pos: [3.0, 4.0], angle: 0, width: 0.58, swing: -1 },
      { id: 'h_hp1', kind: 'heat_pump', pos: [2.0, 0], angle: 0, width: 0.9, swing: -1, placement: 'ground', note: 'Main HP' },
      { id: 'h_hp2', kind: 'heat_pump', pos: [5.0, 0], angle: 0, width: 0.9, swing: -1, placement: 'wall_bracket' },
      { id: 'h_hp3', kind: 'heat_pump', pos: [1.0, 2.0], angle: 0, width: 0.9, swing: 1, placement: 'crawlspace' },
      { id: 'e_pnl', kind: 'panel', pos: [0, 1.0], angle: Math.PI / 2, width: 0.55, swing: 1, note: '200A' },
    ];

    expect(computeSymbolGeometry(symbols[0]).label).toBe('12k Head');
    expect(computeSymbolGeometry(symbols[1]).label).toBe('AC');
    expect(computeSymbolGeometry(symbols[2]).label).toBe('WAC');
    expect(computeSymbolGeometry(symbols[3]).label).toBe('Main HP (GND)');
    expect(computeSymbolGeometry(symbols[4]).label).toBe('HP (WALL)');
    expect(computeSymbolGeometry(symbols[5]).label).toBe('HP (CRAWL)');

    // JSON round-trip preserves heat_pump placement options
    const exported = buildPlanData({ projectName: 'HVAC Plan', walls, symbols });
    const parsed = parsePlanData(JSON.stringify(exported));
    const floor = parsed.floors[0];
    expect(floor.symbols.find((s) => s.id === 'h_hp1')?.placement).toBe('ground');
    expect(floor.symbols.find((s) => s.id === 'h_hp2')?.placement).toBe('wall_bracket');
    expect(floor.symbols.find((s) => s.id === 'h_hp3')?.placement).toBe('crawlspace');

    // DXF emits dedicated HVAC layer with AC labels
    const dxf = buildDXF({ floor });
    expect(dxf).toContain('HVAC');
    expect(dxf).toContain('Main HP (GND)');
    expect(dxf).toContain('HP (WALL)');
    expect(dxf).toContain('HP (CRAWL)');

    // Silent takeoff summarizes HVAC counts, placements, line-set run, and electrical power run
    const takeoff = buildTuskFishTakeoff({ projectName: 'HVAC Plan', floors: [floor] });
    expect(takeoff.detectedTrades).toContain('hvac');
    expect(takeoff.detectedTrades).toContain('electrical');
    expect(takeoff.trades.hvac.miniSplitCount).toBe(1);
    expect(takeoff.trades.hvac.wallAcCount).toBe(1);
    expect(takeoff.trades.hvac.windowAcCount).toBe(1);
    expect(takeoff.trades.hvac.heatPumpCount).toBe(3);
    expect(takeoff.trades.hvac.placementBreakdown).toEqual({ ground: 1, wall_bracket: 1, crawlspace: 1 });
    const msEntry = takeoff.trades.hvac.indoorUnits.find((u) => u.kind === 'mini_split');
    expect(msEntry.nearestOutdoorUnitRun).not.toBeNull();
    expect(msEntry.nearestPanelRun).not.toBeNull();
    expect(takeoff.trades.hvac.outdoorUnits[0].nearestPanelRun).not.toBeNull();
  });

  it('auto-detects wall-mounted mini-split, in-wall AC, and window AC protrusions from 3D meshes while ignoring full-height columns', () => {
    // Helper to build a closed vertical 4-wall box mesh in +y up space (u = z, v = x in extractCrossSection for +y)
    // Wait: for upAxis '+y', axisIndex=1, uIndex=2 (z), vIndex=0 (x) -> 2D point is [z, x]
    const makeBoxMesh = (uMin, uMax, vMin, vMax, yMin, yMax) => {
      // 4 vertical quads (front/back along v, left/right along u)
      const verts = [];
      const indices = [];
      const addQuad = (a, b, c, d) => {
        const base = verts.length / 3;
        // [x=v, y=y, z=u]
        verts.push(a[1], a[2], a[0], b[1], b[2], b[0], c[1], c[2], c[0], d[1], d[2], d[0]);
        indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      };
      addQuad([uMin, vMin, yMin], [uMax, vMin, yMin], [uMax, vMin, yMax], [uMin, vMin, yMax]);
      addQuad([uMin, vMax, yMin], [uMax, vMax, yMin], [uMax, vMax, yMax], [uMin, vMax, yMax]);
      addQuad([uMin, vMin, yMin], [uMin, vMax, yMin], [uMin, vMax, yMax], [uMin, vMin, yMax]);
      addQuad([uMax, vMin, yMin], [uMax, vMax, yMin], [uMax, vMax, yMax], [uMax, vMin, yMax]);
      return { positions: new Float32Array(verts), indices: new Uint32Array(indices) };
    };

    // Main wall runs along u in [0, 8], v = 0
    const walls = [[[0, 0], [8, 0]]];
    const meshes = [
      // High-wall mini-split box (u in [1.0, 1.9], protrudes to v = 0.24, y in [1.85, 2.3])
      makeBoxMesh(1.0, 1.9, 0.0, 0.24, 1.85, 2.3),
      // Mid-wall in-wall AC box (u in [3.5, 4.15], protrudes to v = 0.28, y in [0.65, 1.25])
      makeBoxMesh(3.5, 4.15, 0.0, 0.28, 0.65, 1.25),
      // Window-mounted AC box right on a window at u = 6.0 (u in [5.7, 6.3], v = 0.26, y in [0.7, 1.2])
      makeBoxMesh(5.7, 6.3, 0.0, 0.26, 0.7, 1.2),
      // Full-height structural pilaster/column (u in [7.0, 7.6], v = 0.25, y in [0.0, 2.7]) -> must NOT be detected!
      makeBoxMesh(7.0, 7.6, 0.0, 0.25, 0.0, 2.7),
    ];

    const detected = detectWallMountedACUnits(meshes, 0, 2.74, walls, '+y', {
      existingSymbols: [{ kind: 'window', pos: [6.0, 0], angle: 0, width: 1.0 }],
    });

    const kinds = detected.map((d) => d.kind).sort();
    expect(kinds).toEqual(['mini_split', 'wall_ac', 'window_ac']);
    expect(detected.every((d) => d.autoDetected === true)).toBe(true);
  });

  it('mounts silent tripo-bridge-v1 RPC API for co-installed TuskFish and Bigfin Squid with strict origin allowlist', async () => {
    const sampleFloor = {
      name: 'Main Floor',
      floorHeight: 0,
      ceilingHeight: 2.74,
      walls: [[[0, 0], [4, 0]], [[4, 0], [4, 3]], [[4, 3], [0, 3]], [[0, 3], [0, 0]]],
      rooms: [{ name: 'Kitchen', polygon: [[0, 0], [4, 0], [4, 3], [0, 3]], area: 12, perimeter: 14 }],
      symbols: [{ id: 's1', kind: 'sink', pos: [2, 1], hasDisposal: true }],
      measurements: [],
      textNotes: [],
    };
    const origWindow = globalThis.window;
    const listeners = new Map();
    const fakeWindow = {
      location: { origin: 'https://floorplan.11mosswood.us' },
      addEventListener: (type, fn) => listeners.set(type, fn),
      removeEventListener: (type) => listeners.delete(type),
      dispatchEvent: () => true,
    };
    globalThis.window = fakeWindow;

    let bridge = null;
    try {
      expect(isTrustedOrigin('https://tuskfish.us')).toBe(true);
      expect(isTrustedOrigin('https://projectmanager.11mosswood.us')).toBe(true);
      expect(isTrustedOrigin('http://localhost:5173')).toBe(true);
      expect(isTrustedOrigin('https://evil.example.com')).toBe(false);

      bridge = mountBayScallopBridge({
        getFloors: () => [sampleFloor],
        getProjectName: () => 'Bridge Test Plan',
        getUnits: () => 'imperial',
        getMetadata: () => ({ client: 'Homeowner', address: '11 Mosswood' }),
      });

      expect(fakeWindow.__BAY_SCALLOP_API__).toBeDefined();
      expect(fakeWindow.__BAY_SCALLOP_API__.ping().app).toBe('bay-scallop');

      const onMsg = listeners.get('message');
      const trustedReplies = [];
      await onMsg({
        origin: 'https://tuskfish.us',
        source: { postMessage: (data, origin) => trustedReplies.push({ data, origin }) },
        data: { channel: BRIDGE_CHANNEL, target: 'bay-scallop', id: 'm1', method: 'getTakeoff' },
      });
      expect(trustedReplies).toHaveLength(1);
      expect(trustedReplies[0].data.ok).toBe(true);
      expect(trustedReplies[0].data.result.schema).toBe('tuskfish-takeoff-v1');
      expect(trustedReplies[0].data.result.trades.plumbing.disposalCount).toBe(1);

      const evilReplies = [];
      await onMsg({
        origin: 'https://evil.example.com',
        source: { postMessage: (data, origin) => evilReplies.push({ data, origin }) },
        data: { channel: BRIDGE_CHANNEL, target: 'bay-scallop', id: 'm2', method: 'getTakeoff' },
      });
      expect(evilReplies).toHaveLength(0);
    } finally {
      bridge?.unmount();
      globalThis.window = origWindow;
    }
  });

  it('traps RecordStore swap onto canonical TuskFish floor_plans collection, *.tripofisch.com origins, and zero visible TuskFish leak in index.html', async () => {
    // 1. Domain-move origin readiness
    expect(isTrustedOrigin('https://floorplan.tripofisch.com')).toBe(true);
    expect(isTrustedOrigin('https://projectmanager.tripofisch.com')).toBe(true);
    expect(isTrustedOrigin('https://tuskfish.tripofisch.com')).toBe(true);
    expect(isTrustedOrigin('https://evil.example.com')).toBe(false);

    // 2. Zero visible TuskFish strings in standalone Bay Scallop index.html
    const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
    expect(html).not.toMatch(/tuskfish/i);

    // 3. Swappable dumb RecordStore driver writes canonical version:1 records directly into `floor_plans`
    const mem = createMemoryRecordStore();
    setStorageDriver(mem);
    try {
      const ok = await saveProjectSnapshot('fp-1', { name: 'Kona House', floorsSnapshot: [{ name: 'Main' }] });
      expect(ok).toBe(true);

      const loaded = await loadProjectSnapshot('fp-1');
      expect(loaded.version).toBe(1);
      expect(loaded.id).toBe('fp-1');
      expect(typeof loaded.createdAt).toBe('string');
      expect(typeof loaded.updatedAt).toBe('string');

      const direct = await mem.list(FLOOR_PLANS_COLLECTION);
      expect(direct).toHaveLength(1);
      expect(direct[0].id).toBe('fp-1');
      expect((await listProjectSnapshots()).map((p) => p.id)).toEqual(['fp-1']);

      await saveAutosaveDraft({ name: 'Draft House', floorsSnapshot: [] });
      const draft = await loadAutosaveDraft();
      expect(draft.version).toBe(1);
      expect(draft.name).toBe('Draft House');
    } finally {
      resetStorageDriver();
    }
  });
});
