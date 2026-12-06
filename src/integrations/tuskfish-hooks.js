/**
 * Silent Multi-Trade Takeoff & Integration Hooks (no visible UI).
 * Computes structured trade takeoffs from Bay Scallop floor plans—supporting both
 * closed multi-room layouts and incomplete/open-wall homeowner sketches:
 *   - Painting & Drywall (gross/net wall area, ceiling area, open-wall fallback)
 *   - Trim & Carpentry (baseboard linear length minus openings, crown, door/window casing, stairs)
 *   - Flooring (floor area, perimeter, room list)
 *   - Electrical (outlets, switches, breaker panels, panel photos, disposals, HVAC power runs)
 *   - Plumbing (sinks, InSinkErator disposals, showers/tubs, toilets, water shutoffs, run estimates)
 *   - HVAC (mini-split indoor heads, in-wall/window AC units, outdoor heat pumps by ground/wall/crawlspace placement & line-set runs)
 *   - Homeowner annotations (manual measurements, room notes, fixture notes, attached reference photos)
 */
import { resolveRoomLabels } from '../room-detector.js';
import { distancePointToPoint, pointInPolygon } from '../utils/geometry.js';

const DEFAULT_DOOR_HEIGHT_M = 2.1;
const DEFAULT_WINDOW_HEIGHT_M = 1.2;
const DEFAULT_ARCHWAY_HEIGHT_M = 2.1;

const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

export const TUSKFISH_DEFAULT_CONFIG = {
  productName: 'TuskFish',
  estimateUrl: null,
  storeUrl: null,
  contractorMatchEnabled: false,
};

function findContainingRoomName(pos, labeledRooms) {
  if (!Array.isArray(pos) || !Array.isArray(labeledRooms)) return 'Unassigned / Open Plan';
  for (let i = 0; i < labeledRooms.length; i++) {
    const room = labeledRooms[i];
    if (room.polygon && pointInPolygon(pos, room.polygon)) {
      return room.displayName || room.name || `Room ${i + 1}`;
    }
  }
  return 'Unassigned / Open Plan';
}

function estimateNearestSourceRun(fixturePos, sources) {
  if (!Array.isArray(fixturePos) || !Array.isArray(sources) || sources.length === 0) return null;
  let best = null;
  for (let i = 0; i < sources.length; i++) {
    const src = sources[i];
    const dx = Math.abs(fixturePos[0] - src.pos[0]);
    const dy = Math.abs(fixturePos[1] - src.pos[1]);
    const straight = Math.hypot(dx, dy);
    const manhattan = dx + dy;
    if (!best || manhattan < best.manhattanRunM) {
      best = {
        sourceId: src.id || null,
        sourceLabel: src.note || src.defaultLabel,
        sourceRoom: src.room,
        straightLineM: r2(straight),
        manhattanRunM: r2(manhattan),
      };
    }
  }
  return best;
}

/**
 * Computes a complete multi-trade architectural, trim, electrical, and plumbing takeoff payload.
 * Works cleanly for both finished multi-room plans and incomplete/partial wall sketches.
 * @param {{ projectName?: string, floors?: Array<Object>, units?: 'imperial'|'metric', metadata?: Object }} opts
 */
export function buildTuskFishTakeoff({ projectName = 'Floor Plan', floors = [], units = 'imperial', metadata = {} } = {}) {
  let totalFloorAreaM2 = 0;
  let totalPerimeterM = 0;
  let totalGrossWallAreaM2 = 0;
  let totalOpeningDeductionM2 = 0;
  let totalWallLengthM = 0;
  let totalOpenWallAreaEstimateM2 = 0;
  let totalWallSegments = 0;

  let doorCount = 0;
  let windowCount = 0;
  let archwayCount = 0;
  let stairsCount = 0;
  let totalDoorArchWidthM = 0;
  let totalCasingLinearM = 0;

  let outletCount = 0;
  let switchCount = 0;
  let panelCount = 0;
  let panelPhotoCount = 0;
  let sinkCount = 0;
  let disposalCount = 0;
  let showerCount = 0;
  let toiletCount = 0;
  let shutoffCount = 0;
  let miniSplitCount = 0;
  let wallAcCount = 0;
  let windowAcCount = 0;
  let heatPumpCount = 0;
  const hvacPlacementCounts = { ground: 0, wall_bracket: 0, crawlspace: 0 };

  const roomTakeoffs = [];
  const electricalPanels = [];
  const electricalFixtures = [];
  const plumbingShutoffs = [];
  const plumbingFixtures = [];
  const hvacOutdoorUnits = [];
  const hvacIndoorUnits = [];
  const manualMeasurements = [];
  const allTextNotes = [];
  const allSymbolNotes = [];

  for (let fi = 0; fi < floors.length; fi++) {
    const floor = floors[fi];
    const floorName = floor.name || `Floor ${fi + 1}`;
    const ceilingSpan = Math.max(
      2.0,
      Math.abs((floor.ceilingHeight ?? (floor.floorHeight ?? 0) + 2.74) - (floor.floorHeight ?? 0)) || 2.74
    );
    const walls = floor.walls || floor.segments || [];
    const labeledRooms = resolveRoomLabels(floor.rooms || [], floor.textNotes || []);

    // Measure raw wall length even when house is incomplete / has no closed rooms
    let floorWallLengthM = 0;
    for (let wi = 0; wi < walls.length; wi++) {
      const seg = walls[wi];
      if (seg && seg[0] && seg[1]) {
        floorWallLengthM += distancePointToPoint(seg[0], seg[1]);
      }
    }
    totalWallSegments += walls.length;
    totalWallLengthM += floorWallLengthM;
    totalOpenWallAreaEstimateM2 += floorWallLengthM * ceilingSpan;

    // Collect rooms
    for (const room of labeledRooms) {
      const areaM2 = Number(room.area) || 0;
      const perimM = Number(room.perimeter) || 0;
      const grossWallM2 = perimM * ceilingSpan;

      totalFloorAreaM2 += areaM2;
      totalPerimeterM += perimM;
      totalGrossWallAreaM2 += grossWallM2;

      roomTakeoffs.push({
        floorName,
        name: room.displayName || room.name || 'Room',
        type: room.type || 'room',
        floorAreaM2: r2(areaM2),
        perimeterM: r2(perimM),
        ceilingHeightM: r2(ceilingSpan),
        grossWallAreaM2: r2(grossWallM2),
      });
    }

    // First pass on floor symbols: locate panels, water shutoffs, and outdoor heat pumps for run-distance math
    const floorPanels = [];
    const floorShutoffs = [];
    const floorHeatPumps = [];
    const symbols = floor.symbols || [];
    for (const sym of symbols) {
      const roomName = findContainingRoomName(sym.pos, labeledRooms);
      const hasPhoto = typeof sym.photoDataUrl === 'string' && sym.photoDataUrl.startsWith('data:image/');
      if (sym.note && String(sym.note).trim()) {
        allSymbolNotes.push({
          floorName,
          room: roomName,
          kind: sym.kind,
          note: String(sym.note).trim(),
        });
      }

      if (sym.kind === 'panel') {
        panelCount++;
        if (hasPhoto) panelPhotoCount++;
        const entry = {
          id: sym.id || null,
          floorName,
          room: roomName,
          pos: [r2(sym.pos[0]), r2(sym.pos[1])],
          note: sym.note || '',
          hasPhoto,
          defaultLabel: 'Breaker Panel',
        };
        floorPanels.push(entry);
        electricalPanels.push({
          id: entry.id,
          floorName,
          room: roomName,
          pos: entry.pos,
          note: entry.note,
          hasPhoto,
        });
      } else if (sym.kind === 'shutoff') {
        shutoffCount++;
        const entry = {
          id: sym.id || null,
          floorName,
          room: roomName,
          pos: [r2(sym.pos[0]), r2(sym.pos[1])],
          note: sym.note || '',
          hasPhoto,
          defaultLabel: 'Water Shutoff',
        };
        floorShutoffs.push(entry);
        plumbingShutoffs.push({
          id: entry.id,
          floorName,
          room: roomName,
          pos: entry.pos,
          note: entry.note,
          hasPhoto,
        });
      } else if (sym.kind === 'heat_pump') {
        heatPumpCount++;
        const placement = sym.placement === 'wall_bracket' || sym.placement === 'crawlspace' ? sym.placement : 'ground';
        hvacPlacementCounts[placement]++;
        const entry = {
          id: sym.id || null,
          floorName,
          room: roomName,
          pos: [r2(sym.pos[0]), r2(sym.pos[1])],
          placement,
          note: sym.note || '',
          hasPhoto,
          defaultLabel: `Heat Pump (${placement})`,
        };
        floorHeatPumps.push(entry);
      }
    }

    // Record outdoor heat pumps with panel power-run estimates
    for (const hp of floorHeatPumps) {
      hvacOutdoorUnits.push({
        id: hp.id,
        kind: 'heat_pump',
        floorName: hp.floorName,
        room: hp.room,
        pos: hp.pos,
        placement: hp.placement,
        note: hp.note,
        hasPhoto: hp.hasPhoto,
        nearestPanelRun: estimateNearestSourceRun(hp.pos, floorPanels),
      });
    }

    // Second pass on floor symbols: count openings, trim, and MEP/HVAC fixtures + routing distances
    for (const sym of symbols) {
      const roomName = findContainingRoomName(sym.pos, labeledRooms);
      const hasPhoto = typeof sym.photoDataUrl === 'string' && sym.photoDataUrl.startsWith('data:image/');

      if (sym.kind === 'door') {
        const w = sym.width || 0.9;
        doorCount++;
        totalDoorArchWidthM += w;
        totalOpeningDeductionM2 += w * DEFAULT_DOOR_HEIGHT_M;
        totalCasingLinearM += (DEFAULT_DOOR_HEIGHT_M * 2 + w) * 2; // both sides of door casing
      } else if (sym.kind === 'window') {
        const w = sym.width || 1.2;
        windowCount++;
        totalOpeningDeductionM2 += w * DEFAULT_WINDOW_HEIGHT_M;
        totalCasingLinearM += (w + DEFAULT_WINDOW_HEIGHT_M) * 2; // interior window casing
      } else if (sym.kind === 'archway') {
        const w = sym.width || 1.2;
        archwayCount++;
        totalDoorArchWidthM += w;
        totalOpeningDeductionM2 += w * DEFAULT_ARCHWAY_HEIGHT_M;
        totalCasingLinearM += (DEFAULT_ARCHWAY_HEIGHT_M * 2 + w) * 2;
      } else if (sym.kind === 'stairs') {
        stairsCount++;
      } else if (sym.kind === 'outlet' || sym.kind === 'switch') {
        if (sym.kind === 'outlet') outletCount++;
        else switchCount++;
        electricalFixtures.push({
          id: sym.id || null,
          kind: sym.kind,
          floorName,
          room: roomName,
          pos: [r2(sym.pos[0]), r2(sym.pos[1])],
          note: sym.note || '',
          nearestPanelRun: estimateNearestSourceRun(sym.pos, floorPanels),
        });
      } else if (sym.kind === 'sink' || sym.kind === 'shower' || sym.kind === 'toilet') {
        const hasDisposal = sym.kind === 'sink' && Boolean(sym.hasDisposal);
        if (sym.kind === 'sink') {
          sinkCount++;
          if (hasDisposal) disposalCount++;
        } else if (sym.kind === 'shower') {
          showerCount++;
        } else {
          toiletCount++;
        }
        plumbingFixtures.push({
          id: sym.id || null,
          kind: sym.kind,
          floorName,
          room: roomName,
          pos: [r2(sym.pos[0]), r2(sym.pos[1])],
          note: sym.note || '',
          ...(sym.kind === 'sink' ? { hasDisposal } : {}),
          nearestShutoffRun: estimateNearestSourceRun(sym.pos, floorShutoffs),
        });
      } else if (sym.kind === 'mini_split' || sym.kind === 'wall_ac' || sym.kind === 'window_ac') {
        if (sym.kind === 'mini_split') miniSplitCount++;
        else if (sym.kind === 'wall_ac') wallAcCount++;
        else windowAcCount++;
        hvacIndoorUnits.push({
          id: sym.id || null,
          kind: sym.kind,
          floorName,
          room: roomName,
          pos: [r2(sym.pos[0]), r2(sym.pos[1])],
          note: sym.note || '',
          autoDetected: Boolean(sym.autoDetected),
          hasPhoto,
          nearestOutdoorUnitRun: sym.kind === 'mini_split' ? estimateNearestSourceRun(sym.pos, floorHeatPumps) : null,
          nearestPanelRun: estimateNearestSourceRun(sym.pos, floorPanels),
        });
      }
    }

    // Capture homeowner manual ruler measurements & sticky notes
    for (const m of floor.measurements || []) {
      if (m?.p1 && m?.p2) {
        manualMeasurements.push({
          floorName,
          lengthM: r2(distancePointToPoint(m.p1, m.p2)),
          label: m.text || '',
        });
      }
    }
    for (const n of floor.textNotes || []) {
      if (n?.text && String(n.text).trim()) {
        allTextNotes.push({
          floorName,
          room: findContainingRoomName(n.pos, labeledRooms),
          text: String(n.text).trim(),
        });
      }
    }
  }

  // Fallback to open-wall surface estimate when homeowner uploaded/sketched an incomplete house
  const effectiveGrossWallAreaM2 = totalGrossWallAreaM2 > 0 ? totalGrossWallAreaM2 : totalOpenWallAreaEstimateM2;
  const netWallAreaM2 = Math.max(0, effectiveGrossWallAreaM2 - totalOpeningDeductionM2);
  const effectiveBaseboardSourceM = totalPerimeterM > 0 ? totalPerimeterM : totalWallLengthM;
  const baseboardLinearM = Math.max(0, effectiveBaseboardSourceM - totalDoorArchWidthM);

  const hasClosedRooms = roomTakeoffs.length > 0;
  const totalHvacCount = miniSplitCount + wallAcCount + windowAcCount + heatPumpCount;
  const isIncompletePlan = !hasClosedRooms && (
    totalWallSegments > 0 ||
    electricalFixtures.length > 0 ||
    plumbingFixtures.length > 0 ||
    totalHvacCount > 0 ||
    manualMeasurements.length > 0
  );

  // Flag trade opportunities automatically based on geometry & markers present
  const detectedTrades = [];
  if (effectiveGrossWallAreaM2 > 0) detectedTrades.push('painting', 'drywall');
  if (baseboardLinearM > 0 || doorCount > 0 || windowCount > 0 || archwayCount > 0 || stairsCount > 0) {
    detectedTrades.push('trim-carpentry');
  }
  if (totalFloorAreaM2 > 0) detectedTrades.push('flooring');
  if (outletCount > 0 || switchCount > 0 || panelCount > 0 || disposalCount > 0 || miniSplitCount > 0 || heatPumpCount > 0) {
    detectedTrades.push('electrical');
  }
  if (sinkCount > 0 || showerCount > 0 || toiletCount > 0 || shutoffCount > 0) {
    detectedTrades.push('plumbing');
  }
  if (totalHvacCount > 0) {
    detectedTrades.push('hvac');
  }

  return {
    schema: 'tuskfish-takeoff-v1',
    projectName,
    units,
    floorCount: floors.length,
    roomCount: roomTakeoffs.length,
    completeness: {
      hasClosedRooms,
      isIncompletePlan,
      wallSegmentCount: totalWallSegments,
      totalWallLengthM: r2(totalWallLengthM),
    },
    detectedTrades,
    totals: {
      floorAreaM2: r2(totalFloorAreaM2),
      perimeterM: r2(totalPerimeterM),
      totalWallLengthM: r2(totalWallLengthM),
      grossWallAreaM2: r2(effectiveGrossWallAreaM2),
      openingDeductionM2: r2(totalOpeningDeductionM2),
      netWallAreaM2: r2(netWallAreaM2),
      openings: { doors: doorCount, windows: windowCount, archways: archwayCount, stairs: stairsCount },
      utilities: {
        outlets: outletCount,
        switches: switchCount,
        panels: panelCount,
        panelPhotos: panelPhotoCount,
        sinks: sinkCount,
        disposals: disposalCount,
        showers: showerCount,
        toilets: toiletCount,
        shutoffs: shutoffCount,
        miniSplits: miniSplitCount,
        wallAcs: wallAcCount,
        windowAcs: windowAcCount,
        heatPumps: heatPumpCount,
      },
    },
    trades: {
      painting: {
        grossWallAreaM2: r2(effectiveGrossWallAreaM2),
        openingDeductionM2: r2(totalOpeningDeductionM2),
        netWallAreaM2: r2(netWallAreaM2),
        ceilingAreaM2: r2(totalFloorAreaM2),
        basedOnOpenWalls: !hasClosedRooms && totalWallSegments > 0,
      },
      trimCarpentry: {
        baseboardLinearM: r2(baseboardLinearM),
        crownLinearM: r2(effectiveBaseboardSourceM),
        doorCasingCount: doorCount,
        windowCasingCount: windowCount,
        archwayCasingCount: archwayCount,
        estimatedCasingLinearM: r2(totalCasingLinearM),
        stairsCount,
      },
      flooring: {
        floorAreaM2: r2(totalFloorAreaM2),
        perimeterM: r2(totalPerimeterM),
        roomCount: roomTakeoffs.length,
      },
      electrical: {
        outletCount,
        switchCount,
        panelCount,
        panelPhotoCount,
        disposalPowerCount: disposalCount,
        panels: electricalPanels,
        fixtures: electricalFixtures,
      },
      plumbing: {
        sinkCount,
        disposalCount,
        showerCount,
        toiletCount,
        shutoffCount,
        shutoffs: plumbingShutoffs,
        fixtures: plumbingFixtures,
      },
      hvac: {
        miniSplitCount,
        wallAcCount,
        windowAcCount,
        heatPumpCount,
        totalUnitCount: totalHvacCount,
        placementBreakdown: { ...hvacPlacementCounts },
        outdoorUnits: hvacOutdoorUnits,
        indoorUnits: hvacIndoorUnits,
      },
    },
    annotations: {
      measurements: manualMeasurements,
      textNotes: allTextNotes,
      symbolNotes: allSymbolNotes,
    },
    rooms: roomTakeoffs,
    metadata: {
      client: metadata?.client || '',
      address: metadata?.address || '',
      author: metadata?.author || '',
    },
    generatedAt: new Date().toISOString(),
  };
}

/**
 * Dispatches a silent programmatic hook event (supports window.__TUSKFISH_HOOKS__
 * callbacks and standard DOM CustomEvents without rendering any UI).
 * @param {'takeoff-ready'|'estimate'|'contractor-match'} action
 * @param {{ takeoff: Object, answers?: Object }} detail
 */
export function dispatchTuskFishHook(action, detail) {
  const hookMap = typeof window !== 'undefined' ? window.__TUSKFISH_HOOKS__ : null;
  if (hookMap) {
    if (action === 'takeoff-ready' && typeof hookMap.onTakeoffReady === 'function') {
      return hookMap.onTakeoffReady(detail);
    }
    if (action === 'estimate' && typeof hookMap.onRequestEstimate === 'function') {
      return hookMap.onRequestEstimate(detail);
    }
    if (action === 'contractor-match' && typeof hookMap.onFindContractor === 'function') {
      return hookMap.onFindContractor(detail);
    }
  }

  if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
    window.dispatchEvent(new CustomEvent(`tuskfish:${action}`, { detail }));
  }

  return { dispatched: true, action, detail };
}
