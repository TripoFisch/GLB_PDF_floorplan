/**
 * TuskFish Integration & Estimation Hooks
 * Computes structured architectural takeoffs (floor area, perimeter, gross/net wall surface area,
 * door/window openings) from extracted floor plans and exposes clean pluggable hooks for
 * TuskFish quoting and future contractor-matching flows.
 */
import { resolveRoomLabels } from '../room-detector.js';

const DEFAULT_DOOR_AREA_M2 = 1.9;   // ~0.9m x 2.1m standard door opening
const DEFAULT_WINDOW_AREA_M2 = 1.44; // ~1.2m x 1.2m standard window opening
const DEFAULT_ARCHWAY_AREA_M2 = 2.5;

export const TUSKFISH_DEFAULT_CONFIG = {
  productName: 'TuskFish',
  estimateUrl: 'https://tuskfish.us/',
  storeUrl: 'https://tripofisch.com/store/tusk-fish/',
  contractorMatchEnabled: true,
  scopes: [
    { id: 'interior-painting', label: 'Interior Painting' },
    { id: 'flooring', label: 'Flooring & Trim' },
    { id: 'drywall-remodel', label: 'Drywall / Remodel' },
    { id: 'full-estimate', label: 'Full Room-by-Room Estimate' },
  ],
};

/**
 * Computes a complete room, wall-area, and openings takeoff payload ready for TuskFish.
 * @param {{ projectName?: string, floors?: Array<Object>, units?: 'imperial'|'metric', metadata?: Object }} opts
 */
export function buildTuskFishTakeoff({ projectName = 'Floor Plan', floors = [], units = 'imperial', metadata = {} } = {}) {
  let totalFloorAreaM2 = 0;
  let totalPerimeterM = 0;
  let totalGrossWallAreaM2 = 0;
  let totalOpeningDeductionM2 = 0;
  let doorCount = 0;
  let windowCount = 0;
  let archwayCount = 0;
  let stairsCount = 0;
  const roomTakeoffs = [];

  for (let fi = 0; fi < floors.length; fi++) {
    const floor = floors[fi];
    const ceilingSpan = Math.max(
      2.0,
      Math.abs((floor.ceilingHeight ?? (floor.floorHeight ?? 0) + 2.74) - (floor.floorHeight ?? 0)) || 2.74
    );
    const labeledRooms = resolveRoomLabels(floor.rooms || [], floor.textNotes || []);

    for (const sym of floor.symbols || []) {
      if (sym.kind === 'door') {
        doorCount++;
        totalOpeningDeductionM2 += (sym.width || 0.9) * 2.1 || DEFAULT_DOOR_AREA_M2;
      } else if (sym.kind === 'window') {
        windowCount++;
        totalOpeningDeductionM2 += (sym.width || 1.2) * 1.2 || DEFAULT_WINDOW_AREA_M2;
      } else if (sym.kind === 'archway') {
        archwayCount++;
        totalOpeningDeductionM2 += (sym.width || 1.2) * 2.1 || DEFAULT_ARCHWAY_AREA_M2;
      } else if (sym.kind === 'stairs') {
        stairsCount++;
      }
    }

    for (const room of labeledRooms) {
      const areaM2 = Number(room.area) || 0;
      const perimM = Number(room.perimeter) || 0;
      const grossWallM2 = perimM * ceilingSpan;

      totalFloorAreaM2 += areaM2;
      totalPerimeterM += perimM;
      totalGrossWallAreaM2 += grossWallM2;

      roomTakeoffs.push({
        floorName: floor.name || `Floor ${fi + 1}`,
        name: room.displayName || room.name || 'Room',
        type: room.type || 'room',
        floorAreaM2: Math.round(areaM2 * 100) / 100,
        perimeterM: Math.round(perimM * 100) / 100,
        ceilingHeightM: Math.round(ceilingSpan * 100) / 100,
        grossWallAreaM2: Math.round(grossWallM2 * 100) / 100,
      });
    }
  }

  const netWallAreaM2 = Math.max(0, totalGrossWallAreaM2 - totalOpeningDeductionM2);

  return {
    schema: 'tuskfish-takeoff-v1',
    projectName,
    units,
    floorCount: floors.length,
    roomCount: roomTakeoffs.length,
    totals: {
      floorAreaM2: Math.round(totalFloorAreaM2 * 100) / 100,
      perimeterM: Math.round(totalPerimeterM * 100) / 100,
      grossWallAreaM2: Math.round(totalGrossWallAreaM2 * 100) / 100,
      openingDeductionM2: Math.round(totalOpeningDeductionM2 * 100) / 100,
      netWallAreaM2: Math.round(netWallAreaM2 * 100) / 100,
      openings: { doors: doorCount, windows: windowCount, archways: archwayCount, stairs: stairsCount },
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
 * Dispatches a TuskFish hook event (supports both programmatic window.__TUSKFISH_HOOKS__
 * callbacks and standard DOM CustomEvents so external wrappers/landing pages can integrate).
 * @param {'estimate'|'contractor-match'} action
 * @param {{ takeoff: Object, answers?: Object }} detail
 */
export function dispatchTuskFishHook(action, detail) {
  const hookMap = typeof window !== 'undefined' ? window.__TUSKFISH_HOOKS__ : null;
  if (hookMap) {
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
