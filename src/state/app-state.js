/**
 * Centralized client application state and DOM selector helpers.
 */
import { loadSettings, loadRecentItems } from './store.js';

export const $ = (sel) => document.querySelector(sel);
export const $$ = (sel) => document.querySelectorAll(sel);

const initialSettings = loadSettings();

export const state = {
  currentStep: 1,
  file: null,
  sourceMeta: null,     // { sourceType: 'sample'|'file'|'template'|'json', samplePath?: string }
  modelData: null,      // From GLBLoader
  loadedViewportModel: null, // Tracks which modelData is currently mounted in Viewport3D
  upAxis: null,         // Detected up direction
  detectedFloors: [],   // Array from detectFloors()
  floorPlans: [],       // Array of editable floor plan objects
  activeFloorIndex: 0,
  exportPreviewIndex: 0,
  show3DFloorPlanes: true,
  exportShowRooms: initialSettings.showRooms,
  exportMeta: {
    client: '',
    address: '',
    author: '',
    sheetNumber: '',
    orientation: 'landscape',
    showNorth: true,
    northAngle: 0,
    includeRoomSchedule: true,
    logoDataUrl: '',
  },
  viewport: null,
  editor: null,
  settings: initialSettings,
  recentItems: loadRecentItems(),
  roomsPanelOpen: typeof window !== 'undefined' ? window.innerWidth > 900 : true,
};

export function getActiveFloor() {
  return state.floorPlans[state.activeFloorIndex] || null;
}

export function applyImportedMetadata(meta = {}, onSynced = null) {
  state.exportMeta = {
    client: meta.client || '',
    address: meta.address || '',
    author: meta.author || '',
    sheetNumber: meta.sheetNumber || '',
    orientation: meta.orientation === 'portrait' ? 'portrait' : 'landscape',
    showNorth: typeof meta.showNorth === 'boolean' ? meta.showNorth : true,
    northAngle: typeof meta.northAngle === 'number' ? meta.northAngle : 0,
    includeRoomSchedule: typeof meta.includeRoomSchedule === 'boolean' ? meta.includeRoomSchedule : true,
    logoDataUrl: typeof meta.logoDataUrl === 'string' ? meta.logoDataUrl : '',
  };
  onSynced?.();
}

export function serializeFloorsSnapshot(floorPlans) {
  return (floorPlans || []).map((f, idx) => ({
    name: f.name || `Floor ${idx + 1}`,
    floorHeight: f.floorHeight ?? 0,
    ceilingHeight: f.ceilingHeight ?? (f.floorHeight ?? 0) + 3.0,
    sliceHeight: f.sliceHeight ?? 1.0,
    sliceOffset: f.sliceOffset ?? 1.0,
    segments: f.walls || f.segments || [],
    scanWalls: f.scanWalls || [],
    draftedWalls: f.draftedWalls || [],
    measurements: f.measurements || [],
    textNotes: f.textNotes || [],
    symbols: f.symbols || [],
    bounds: f.bounds || null,
  }));
}
