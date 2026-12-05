/**
 * Step 2: Confirm Orientation & Multi-Floor 3D Preview Controller.
 * Lazily loads Viewport3D, pauses WebGL when off Step 2, avoids redundant scene re-cloning,
 * and dispatches floor slicing through the background MeshWorkerClient.
 */
import { $, $$, state } from '../state/app-state.js';
import { detectUpDirection } from '../up-detector.js';
import { detectFloors } from '../floor-detector.js';
import { resolveRoomLabels } from '../room-detector.js';
import { formatDistance } from '../utils/units.js';
import { meshWorkerClient } from '../workers/mesh-worker-client.js';
import { renderEmptyState } from '../ui/empty-states.js';
import { showError } from '../ui/modals.js';

let viewportModulePromise = null;
function loadViewportModule() {
  return (viewportModulePromise ||= import('../viewport-3d.js'));
}

export function computeFallbackFloor() {
  const b = state.modelData.bounds;
  const axisChar = state.upAxis.slice(-1).toLowerCase();
  const sign = state.upAxis[0] === '-' ? -1 : 1;
  const floorH = sign > 0 ? b.min[axisChar] : b.max[axisChar];
  const offset = state.settings.defaultSliceOffset;
  return {
    name: 'Floor 1',
    floorHeight: floorH,
    ceilingHeight: floorH + sign * 3.0,
    sliceHeight: floorH + sign * offset,
    sliceOffset: offset,
  };
}

export function updateOrientFloorPlanes() {
  if (!state.modelData || !state.upAxis) return;
  let floors = detectFloors(state.modelData.meshes, state.upAxis, {
    sliceOffset: state.settings.defaultSliceOffset,
  });
  if (floors.length === 0) {
    floors = [computeFallbackFloor()];
  }
  state.detectedFloors = floors;

  const floorsStat = $('#stat-floors');
  if (floorsStat) {
    floorsStat.textContent = `${floors.length} ${floors.length === 1 ? 'floor' : 'floors'}`;
  }

  state.viewport?.showFloorPlanes(floors, state.upAxis, state.modelData.bounds);
  state.viewport?.setFloorPlanesVisible(state.show3DFloorPlanes);
}

export function updateOrientStatsDisplay() {
  if (!state.modelData) return;
  const b = state.modelData.bounds;
  const u = state.settings.units;
  const sizeX = formatDistance(b.max.x - b.min.x, u);
  const sizeY = formatDistance(b.max.y - b.min.y, u);
  const sizeZ = formatDistance(b.max.z - b.min.z, u);
  const boundsEl = $('#stat-bounds');
  if (boundsEl) boundsEl.textContent = `${sizeX} × ${sizeY} × ${sizeZ}`;
}

export async function processAllFloors() {
  const floors = state.detectedFloors.length > 0 ? state.detectedFloors : [computeFallbackFloor()];
  const simplifyEpsilon = state.settings.wallSimplification || 0;
  const roomTolerance = state.settings.roomMergeTolerance;

  const builtFloors = [];
  for (const floor of floors) {
    const { crossSection, rooms } = await meshWorkerClient.slice(
      state.modelData,
      floor.sliceHeight,
      state.upAxis,
      { simplifyEpsilon, roomTolerance }
    );
    const bounds = crossSection.bounds;
    const spanX = bounds.maxX - bounds.minX;
    const spanY = bounds.maxY - bounds.minY;

    let warning = null;
    if (crossSection.segments.length === 0) {
      warning = `No wall segments detected on ${floor.name} at this slice offset. Try adjusting the Slice Offset slider in the editor.`;
    } else if (spanX > 200 || spanY > 200) {
      warning = 'Model spans over 200m. This appears to be a large outdoor area rather than a building.';
    }

    builtFloors.push({
      name: floor.name,
      floorHeight: floor.floorHeight,
      ceilingHeight: floor.ceilingHeight,
      sliceHeight: floor.sliceHeight,
      sliceOffset: floor.sliceOffset ?? state.settings.defaultSliceOffset,
      segments: crossSection.segments,
      walls: crossSection.segments,
      scanWalls: crossSection.segments,
      draftedWalls: [],
      rooms: resolveRoomLabels(rooms || [], []),
      bounds,
      warning,
      measurements: [],
      textNotes: [],
      symbols: [],
    });
  }

  state.floorPlans = builtFloors;
  state.activeFloorIndex = 0;
  state.exportPreviewIndex = 0;
  if (state.editor) {
    state.editor.setFloorData(state.floorPlans, { resetHistory: true, activeIndex: 0 });
  }
}

export function bindOrientStepEvents({ goToStep, recordCurrentPlanInRecent }) {
  $$('.btn-axis').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.upAxis = btn.dataset.axis;
      $$('.btn-axis').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.viewport?.showUpArrow(state.upAxis);
      updateOrientFloorPlanes();
    });
  });

  $('#toggle-3d-planes')?.addEventListener('change', (e) => {
    state.show3DFloorPlanes = Boolean(e.target.checked);
    state.viewport?.setFloorPlanesVisible(state.show3DFloorPlanes);
  });

  const confirmBtn = $('#btn-confirm-orient');
  confirmBtn?.addEventListener('click', async () => {
    if (!state.modelData) {
      goToStep(1);
      return;
    }

    if (confirmBtn.disabled) return;
    confirmBtn.disabled = true;
    try {
      if (!state.detectedFloors || state.detectedFloors.length === 0) {
        updateOrientFloorPlanes();
      }

      await processAllFloors();
      recordCurrentPlanInRecent?.();
      goToStep(3);
    } catch (err) {
      console.error('Failed to extract cross-section:', err);
      showError('Cross-Section Failed', `Could not slice the 3D scan: ${err.message}`);
    } finally {
      confirmBtn.disabled = false;
    }
  });

  $('#btn-back-to-load')?.addEventListener('click', () => {
    const uploadZone = $('#upload-zone');
    const loadingOverlay = $('#loading-overlay');
    if (uploadZone) uploadZone.hidden = false;
    if (loadingOverlay) loadingOverlay.hidden = true;
    const progressFill = $('#progress-fill');
    if (progressFill) progressFill.style.width = '0%';
    goToStep(1);
  });
}

export async function initOrientStep({ goToStep, loadSampleScan }) {
  const splitView = $('#orient-split-view');
  const emptyView = $('#orient-empty-view');

  if (!state.modelData) {
    if (splitView) splitView.hidden = true;
    if (emptyView) emptyView.hidden = false;
    renderEmptyState(emptyView, {
      title: 'No 3D Scan Loaded Yet',
      description: 'Upload a .glb 3D scan or open a built-in sample to preview the 3D geometry and verify which axis points up.',
      actionLabel: 'Load Sample Room (245 KB)',
      onAction: () => loadSampleScan('samples/sample_room.glb'),
      secondaryLabel: 'Go to Load Step',
      onSecondary: () => goToStep(1),
    });
    return;
  }

  if (splitView) splitView.hidden = false;
  if (emptyView) emptyView.hidden = true;

  // Warm the background worker with the loaded meshes in parallel with Viewport3D init
  const workerSync = meshWorkerClient.syncModel(state.modelData);
  if (!state.viewport) {
    const [{ Viewport3D }] = await Promise.all([loadViewportModule(), workerSync]);
    if (state.currentStep !== 2 || !state.modelData) return;
    const container = $('#viewport-3d');
    if (!state.viewport && container) {
      state.viewport = new Viewport3D(container);
    }
  } else {
    await workerSync;
  }

  if (state.currentStep !== 2 || !state.modelData || !state.viewport) return;

  state.viewport.setActive(true);

  // Only re-clone scene & re-run orientation/floor detection when a NEW model was loaded
  if (state.loadedViewportModel !== state.modelData) {
    state.loadedViewportModel = state.modelData;
    state.viewport.setModel(state.modelData.scene.clone(), state.modelData.bounds);

    const detection = detectUpDirection(state.modelData.meshes, state.modelData.bounds);
    state.upAxis = detection.axis;

    const axisEl = $('#detected-axis');
    const confEl = $('#detected-confidence');
    const trisEl = $('#stat-triangles');
    const meshesEl = $('#stat-meshes');
    if (axisEl) axisEl.textContent = detection.axis.toUpperCase();
    if (confEl) confEl.textContent = `${Math.round(detection.confidence * 100)}%`;
    if (trisEl) trisEl.textContent = state.modelData.totalTriangles.toLocaleString();
    if (meshesEl) meshesEl.textContent = state.modelData.meshCount.toString();

    state.viewport.showUpArrow(state.upAxis);
    updateOrientFloorPlanes();

    $$('.btn-axis').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.axis === state.upAxis);
    });
  } else {
    state.viewport.resize();
  }

  updateOrientStatsDisplay();
}
