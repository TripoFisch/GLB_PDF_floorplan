/**
 * Step 3: 2D CAD Editor Controller — Layers, Floor Tabs, Properties Bar, Rooms Drawer,
 * Web-Worker Slice Scrubbing, Multi-Slice Furniture Filtering, Wall Split/Trim, and Scale Calibration.
 */
import { $, $$, state, getActiveFloor } from '../state/app-state.js';
import { FloorPlanEditor } from '../floor-plan-editor.js';
import { detectRooms, resolveRoomLabels } from '../room-detector.js';
import { formatDistance, scalePoint } from '../utils/geometry.js';
import { meshWorkerClient } from '../workers/mesh-worker-client.js';
import { renderEmptyState } from '../ui/empty-states.js';
import { renderPropertiesBar } from '../ui/properties-bar.js';
import { renderRoomsSchedule } from '../ui/rooms-drawer.js';
import { showError } from '../ui/modals.js';
import { showSettingsToast } from '../ui/settings-modal.js';

let pendingCalibrationMeters = null;
let editingFloorIndex = 0;
let sliceRequestSeq = 0;
let deferredSliceUndo = false;
let stepHooks = {};

export function setEditStepHooks(hooks) {
  stepHooks = hooks;
}

export function ensureEditor() {
  if (state.editor) return state.editor;
  const svgElement = $('#floor-plan-svg');
  state.editor = new FloorPlanEditor(svgElement, state.settings);

  state.editor.onZoomChanged = (pct) => {
    const el = $('#zoom-level');
    if (el) el.textContent = `${pct}%`;
  };

  state.editor.onHistoryChanged = ({ canUndo, canRedo }) => {
    const undoBtn = $('#btn-undo');
    const redoBtn = $('#btn-redo');
    if (undoBtn) undoBtn.disabled = !canUndo;
    if (redoBtn) redoBtn.disabled = !canRedo;
  };

  state.editor.onPlanMutated = (exportData) => {
    syncFloorPlanFromEditor(exportData);
  };

  state.editor.onSelectionChanged = (summary) => {
    renderPropertiesBar(summary, { units: state.settings.units, ensureEditor });
  };

  state.editor.onCalibrationMeasured = (measuredMeters) => {
    openCalibrateModal(measuredMeters);
  };

  return state.editor;
}

export function updateLayerCounts() {
  const editor = state.editor;
  const scanCountEl = $('#layer-count-scan');
  const draftedCountEl = $('#layer-count-drafted');
  if (scanCountEl) scanCountEl.textContent = String(editor ? editor.scanWalls.length : 0);
  if (draftedCountEl) draftedCountEl.textContent = String(editor ? editor.draftedWalls.length : 0);

  if (editor) {
    $$('[data-layer-toggle]').forEach((cb) => {
      const key = cb.dataset.layerToggle;
      if (key in editor.layers) {
        cb.checked = editor.layers[key];
      }
    });
  }
}

export function syncFloorPlanFromEditor(exportData) {
  const walls = exportData?.walls || [];
  const scanWalls = exportData?.scanWalls || [];
  const draftedWalls = exportData?.draftedWalls || [];
  const measurements = exportData?.measurements || [];
  const textNotes = exportData?.textNotes || [];
  const symbols = exportData?.symbols || [];
  const rooms = detectRooms(walls, state.settings.roomMergeTolerance);
  const labeledRooms = resolveRoomLabels(rooms, textNotes);

  if (state.floorPlans.length === 0) {
    state.floorPlans.push({
      name: 'Floor 1',
      floorHeight: 0,
      ceilingHeight: 3.0,
      sliceHeight: state.settings.defaultSliceOffset,
      sliceOffset: state.settings.defaultSliceOffset,
      segments: walls,
      walls,
      scanWalls,
      draftedWalls,
      measurements,
      textNotes,
      symbols,
      rooms: labeledRooms,
      bounds: exportData?.bounds || null,
    });
    state.activeFloorIndex = 0;
    if (state.editor) {
      state.editor.floors = state.floorPlans;
      state.editor.activeFloorIndex = 0;
    }
    renderFloorTabs();
  } else {
    const active = getActiveFloor();
    if (active) {
      active.segments = walls;
      active.walls = walls;
      active.scanWalls = scanWalls;
      active.draftedWalls = draftedWalls;
      active.measurements = measurements;
      active.textNotes = textNotes;
      active.symbols = symbols;
      active.rooms = labeledRooms;
      active.bounds = exportData?.bounds || active.bounds;
    }
  }

  state.editor?.setRooms(labeledRooms);
  updateLayerCounts();
  updateEditorEmptyOverlay(walls, measurements, textNotes, symbols);
  renderRoomsSchedule(labeledRooms, walls.length, {
    units: state.settings.units,
    roomsPanelOpen: state.roomsPanelOpen,
    ensureEditor,
    onRecordRecent: stepHooks.recordCurrentPlanInRecent,
  });
  stepHooks.scheduleAutosave?.();
  if (state.currentStep === 4) {
    stepHooks.renderExportPreviewAndRooms?.();
  }
}

export function openFloorEditModal(idx) {
  const floor = state.floorPlans[idx];
  if (!floor) return;
  editingFloorIndex = idx;

  const modal = $('#floor-edit-modal');
  const nameInput = $('#floor-edit-name');
  const ceilInput = $('#floor-edit-ceiling');
  const unitSpan = $('#floor-edit-ceiling-unit');

  const isMetric = state.settings.units === 'metric';
  const heightMeters = Math.abs((floor.ceilingHeight ?? (floor.floorHeight ?? 0) + 3.0) - (floor.floorHeight ?? 0));
  if (unitSpan) unitSpan.textContent = isMetric ? 'm' : 'ft';
  if (nameInput) nameInput.value = floor.name || `Floor ${idx + 1}`;
  if (ceilInput) ceilInput.value = isMetric ? heightMeters.toFixed(2) : (heightMeters * 3.28084).toFixed(2);

  modal.hidden = false;
  requestAnimationFrame(() => {
    nameInput?.focus();
    nameInput?.select();
  });
}

function saveFloorEditModal() {
  const floor = state.floorPlans[editingFloorIndex];
  if (!floor) return;
  const nameVal = ($('#floor-edit-name')?.value || '').trim();
  const rawCeil = parseFloat($('#floor-edit-ceiling')?.value || '');

  if (nameVal) floor.name = nameVal;
  if (rawCeil > 0) {
    const heightMeters = state.settings.units === 'metric' ? rawCeil : rawCeil * 0.3048;
    const sign = state.upAxis?.startsWith('-') ? -1 : 1;
    floor.ceilingHeight = (floor.floorHeight ?? 0) + sign * heightMeters;
  }

  $('#floor-edit-modal').hidden = true;
  renderFloorTabs();
  syncSliceSliderToActiveFloor();
  stepHooks.recordCurrentPlanInRecent?.();
  showSettingsToast($('#app-toast'), 'Floor updated', floor.name);
}

export function renderFloorTabs() {
  const listEl = $('#floor-tabs-list');
  if (!listEl) return;
  listEl.innerHTML = '';

  const floors = state.floorPlans.length > 0 ? state.floorPlans : [{ name: 'Floor 1' }];

  floors.forEach((floor, idx) => {
    const tab = document.createElement('div');
    tab.className = `floor-tab${idx === state.activeFloorIndex ? ' active' : ''}`;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', String(idx === state.activeFloorIndex));
    tab.tabIndex = 0;

    const label = document.createElement('span');
    label.textContent = floor.name || `Floor ${idx + 1}`;
    tab.appendChild(label);

    tab.addEventListener('click', () => switchActiveFloor(idx));
    tab.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      if (state.floorPlans[idx]) openFloorEditModal(idx);
    });
    tab.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        switchActiveFloor(idx);
      }
    });

    if (state.floorPlans[idx]) {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'floor-tab-edit';
      editBtn.title = 'Rename floor / set ceiling height';
      editBtn.setAttribute('aria-label', `Edit ${floor.name || `Floor ${idx + 1}`}`);
      editBtn.textContent = '✎';
      editBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openFloorEditModal(idx);
      });
      tab.appendChild(editBtn);
    }

    if (state.floorPlans.length > 1) {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'floor-tab-delete';
      delBtn.title = `Remove ${floor.name || `Floor ${idx + 1}`}`;
      delBtn.setAttribute('aria-label', `Remove ${floor.name || `Floor ${idx + 1}`}`);
      delBtn.textContent = '×';
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        removeFloorAt(idx);
      });
      tab.appendChild(delBtn);
    }

    listEl.appendChild(tab);
  });
}

export function switchActiveFloor(index) {
  if (index < 0 || index >= state.floorPlans.length) return;
  state.activeFloorIndex = index;
  ensureEditor().switchFloor(index);
  renderFloorTabs();
  syncSliceSliderToActiveFloor();
}

export function addBlankFloor() {
  const nextNum = state.floorPlans.length + 1;
  const lastFloor = state.floorPlans[state.floorPlans.length - 1];
  const baseHeight = lastFloor ? (lastFloor.floorHeight ?? 0) + 3.0 : 0;
  const newFloor = {
    name: `Floor ${nextNum}`,
    floorHeight: baseHeight,
    ceilingHeight: baseHeight + 3.0,
    sliceHeight: baseHeight + state.settings.defaultSliceOffset,
    sliceOffset: state.settings.defaultSliceOffset,
    segments: [],
    walls: [],
    scanWalls: [],
    draftedWalls: [],
    measurements: [],
    textNotes: [],
    symbols: [],
    rooms: [],
    bounds: null,
    warning: null,
  };

  if (state.floorPlans.length === 0) {
    state.floorPlans.push(newFloor);
    ensureEditor().setFloorData(state.floorPlans, { resetHistory: true, activeIndex: 0 });
  } else {
    ensureEditor()._saveActiveFloorIntoArray?.();
    state.floorPlans.push(newFloor);
    state.activeFloorIndex = state.floorPlans.length - 1;
    ensureEditor().setFloorData(state.floorPlans, { resetHistory: false, activeIndex: state.activeFloorIndex });
  }

  renderFloorTabs();
  syncSliceSliderToActiveFloor();
  showSettingsToast($('#app-toast'), 'Floor added', `Switched to ${newFloor.name}`);
}

export function removeFloorAt(index) {
  if (state.floorPlans.length <= 1) return;
  const editor = ensureEditor();
  editor._saveActiveFloorIntoArray?.();
  const removedName = state.floorPlans[index]?.name || `Floor ${index + 1}`;
  state.floorPlans.splice(index, 1);
  if (editor.floorHistories) {
    editor.floorHistories.splice(index, 1);
  }
  state.activeFloorIndex = Math.max(0, Math.min(state.activeFloorIndex, state.floorPlans.length - 1));
  editor.setFloorData(state.floorPlans, { resetHistory: false, activeIndex: state.activeFloorIndex });
  renderFloorTabs();
  syncSliceSliderToActiveFloor();
  showSettingsToast($('#app-toast'), 'Floor removed', removedName);
}

export function updateEditorEmptyOverlay(walls, measurements, textNotes, symbols = []) {
  const emptyOverlay = $('#editor-empty-state');
  if (!emptyOverlay) return;

  const isEmpty = walls.length === 0 && measurements.length === 0 && textNotes.length === 0 && symbols.length === 0;
  emptyOverlay.hidden = !isEmpty;
  if (!isEmpty) return;

  const hasModel = Boolean(state.modelData && getActiveFloor());
  renderEmptyState(emptyOverlay, {
    title: hasModel ? 'No Walls Found at This Slice Offset' : 'Floor Plan Canvas Is Empty',
    description: hasModel
      ? 'Adjust the Slice Offset slider above, reset to the default slice height, or insert a starter room template to draw from scratch.'
      : 'Draw walls with the Draw tool (D), load a 3D sample scan, or drop in a ready-made 4m × 3m room template.',
    actionLabel: hasModel ? 'Reset Slice Offset' : 'Load Sample Room',
    onAction: () => {
      if (hasModel) resetSliceHeightToDefault();
      else stepHooks.loadSampleScan?.('samples/sample_room.glb');
    },
    secondaryLabel: 'Insert 4m × 3m Room Template',
    onSecondary: () => {
      ensureEditor().insertRoomTemplate(4, 3);
      stepHooks.recordCurrentPlanInRecent?.();
    },
  });
}

export function syncSliceSliderToActiveFloor() {
  const slider = $('#slice-height-slider');
  const sliderValue = $('#slice-height-value');
  const filterBtn = $('#btn-filter-furniture');
  const detectAcBtn = $('#btn-auto-detect-ac');
  const floor = getActiveFloor();
  const hasModel = Boolean(state.modelData && floor);
  if (slider) slider.disabled = !hasModel;
  if (filterBtn) filterBtn.disabled = !hasModel;
  if (detectAcBtn) detectAcBtn.disabled = !hasModel;

  if (floor) {
    const offset = typeof floor.sliceOffset === 'number'
      ? floor.sliceOffset
      : state.settings.defaultSliceOffset;
    const storyHeight = Math.abs((floor.ceilingHeight ?? (floor.floorHeight ?? 0) + 3.0) - (floor.floorHeight ?? 0));
    const maxOffsetCm = Math.max(300, Math.round(Math.max(2.5, storyHeight - 0.05) * 100));
    if (slider) {
      slider.min = '10';
      slider.max = String(maxOffsetCm);
      slider.value = String(Math.min(maxOffsetCm, Math.max(10, Math.round(offset * 100))));
    }
    if (sliderValue) sliderValue.textContent = formatDistance(offset, state.settings.units);
  } else if (sliderValue) {
    sliderValue.textContent = formatDistance(0, state.settings.units);
  }
}

export function resetSliceHeightToDefault() {
  const floor = getActiveFloor();
  if (!state.modelData || !floor) return;
  const offset = state.settings.defaultSliceOffset;
  const slider = $('#slice-height-slider');
  if (slider) slider.value = String(Math.round(offset * 100));
  applySliceOffset(offset, { pushUndo: true, detectRoomsNow: true });
}

/**
 * Slices the active 3D model via the background Web Worker.
 * When `detectRoomsNow` is false (during active slider scrubbing), skips expensive
 * room detection & sidebar DOM updates until slider release!
 */
export async function applySliceOffset(offset, { pushUndo = true, detectRoomsNow = true } = {}) {
  const reqSeq = ++sliceRequestSeq;
  if (pushUndo) deferredSliceUndo = true;

  const floor = getActiveFloor();
  if (!state.modelData || !floor) return;

  const sign = state.upAxis?.startsWith('-') ? -1 : 1;
  const worldSliceHeight = (floor.floorHeight ?? 0) + sign * offset;
  const sliderValue = $('#slice-height-value');
  if (sliderValue) sliderValue.textContent = formatDistance(offset, state.settings.units);

  const { crossSection } = await meshWorkerClient.slice(
    state.modelData,
    worldSliceHeight,
    state.upAxis,
    { simplifyEpsilon: state.settings.wallSimplification || 0 }
  );
  if (reqSeq !== sliceRequestSeq) return;

  const effectivePushUndo = deferredSliceUndo;
  deferredSliceUndo = false;

  floor.sliceOffset = offset;
  floor.sliceHeight = worldSliceHeight;
  floor.scanWalls = crossSection.segments;
  floor.bounds = crossSection.bounds;

  ensureEditor().replaceScanWalls(crossSection.segments, {
    pushUndo: effectivePushUndo,
    emitMutated: detectRoomsNow,
  });
  if (!detectRoomsNow) {
    updateLayerCounts();
  }
}

/**
 * Phase 3: Multi-slice furniture filter — slices at 3 heights (0.85m, 1.3m, 1.75m)
 * inside the Web Worker and retains consensus wall segments while stripping tables/sofas.
 */
export async function applyMultiSliceFurnitureFilter() {
  const floor = getActiveFloor();
  if (!state.modelData || !floor) {
    showSettingsToast($('#app-toast'), '3D scan required', 'Load a 3D scan first to run multi-slice furniture filtering.');
    return;
  }

  const btn = $('#btn-filter-furniture');
  if (btn) btn.disabled = true;
  try {
    const { crossSection } = await meshWorkerClient.multiSlice(
      state.modelData,
      floor.floorHeight ?? 0,
      state.upAxis,
      {
        offsets: [0.85, 1.3, 1.75],
        minConsensus: 2,
        simplifyEpsilon: state.settings.wallSimplification || 0.02,
      }
    );

    floor.scanWalls = crossSection.segments;
    floor.bounds = crossSection.bounds;
    ensureEditor().replaceScanWalls(crossSection.segments, { pushUndo: true, emitMutated: true });
    stepHooks.recordCurrentPlanInRecent?.();
    showSettingsToast(
      $('#app-toast'),
      'Furniture filtered',
      `Multi-slice consensus kept ${crossSection.segments.length} structural wall segments (removed ${crossSection.filteredCount} transient fragments).`
    );
  } catch (err) {
    console.error('Multi-slice filter failed:', err);
    showError('Filter Failed', `Could not filter furniture: ${err.message}`);
  } finally {
    if (btn) btn.disabled = !Boolean(state.modelData && getActiveFloor());
  }
}

export function openCalibrateModal(measuredMeters) {
  pendingCalibrationMeters = measuredMeters;
  const modal = $('#calibrate-modal');
  const measuredEl = $('#calibrate-measured-val');
  const inputEl = $('#calibrate-actual-input');
  const unitSelect = $('#calibrate-unit-select');
  const scopeField = $('#calibrate-scope-field');

  if (measuredEl) measuredEl.textContent = formatDistance(measuredMeters, state.settings.units);
  if (unitSelect) unitSelect.value = state.settings.units === 'metric' ? 'm' : 'ft';
  if (scopeField) scopeField.hidden = state.floorPlans.length <= 1;
  if (inputEl) {
    inputEl.value = state.settings.units === 'metric'
      ? measuredMeters.toFixed(2)
      : (measuredMeters * 3.28084).toFixed(2);
  }

  modal.hidden = false;
  requestAnimationFrame(() => {
    inputEl?.focus();
    inputEl?.select();
  });
}

function applyCalibrationFromModal() {
  const inputEl = $('#calibrate-actual-input');
  const unitSelect = $('#calibrate-unit-select');
  const scopeSelect = $('#calibrate-scope-select');
  const rawVal = parseFloat(inputEl?.value || '');
  if (!(rawVal > 0) || !(pendingCalibrationMeters > 0)) {
    showError('Invalid Length', 'Enter a positive real-world length to calibrate the plan scale.');
    return;
  }

  const unit = unitSelect?.value || 'm';
  const actualMeters = unit === 'ft'
    ? rawVal * 0.3048
    : unit === 'in'
      ? rawVal * 0.0254
      : unit === 'cm'
        ? rawVal * 0.01
        : rawVal;

  const factor = actualMeters / pendingCalibrationMeters;
  const applyAll = state.floorPlans.length > 1 && scopeSelect?.value === 'all';

  ensureEditor().scalePlan(factor);

  if (applyAll) {
    state.floorPlans.forEach((f, idx) => {
      if (idx === state.activeFloorIndex || !f.bounds) return;
      const center = [(f.bounds.minX + f.bounds.maxX) * 0.5, (f.bounds.minY + f.bounds.maxY) * 0.5];
      const scaleArr = (arr) => (arr || []).map(([a, b]) => [
        scalePoint(a, center, factor),
        scalePoint(b, center, factor),
      ]);
      f.scanWalls = scaleArr(f.scanWalls);
      f.draftedWalls = scaleArr(f.draftedWalls);
      f.walls = [...f.scanWalls, ...f.draftedWalls];
      f.segments = f.walls;
      f.measurements = (f.measurements || []).map((m) => {
        const p1 = scalePoint(m.p1, center, factor);
        const p2 = scalePoint(m.p2, center, factor);
        return { ...m, p1, p2, text: formatDistance(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]), state.settings.units) };
      });
      f.textNotes = (f.textNotes || []).map((n) => ({ ...n, pos: scalePoint(n.pos, center, factor) }));
      f.symbols = (f.symbols || []).map((s) => {
        const defaultW = s.kind === 'door' ? 0.9 : s.kind === 'stairs' ? 1.0 : 1.2;
        const scaled = { ...s, pos: scalePoint(s.pos, center, factor), width: (s.width || defaultW) * factor };
        if (s.kind === 'stairs') scaled.length = (s.length || 2.8) * factor;
        return scaled;
      });
      f.rooms = resolveRoomLabels(detectRooms(f.walls, state.settings.roomMergeTolerance), f.textNotes);
    });
  }

  $('#calibrate-modal').hidden = true;
  pendingCalibrationMeters = null;
  stepHooks.recordCurrentPlanInRecent?.();
  selectTool('select');
  showSettingsToast(
    $('#app-toast'),
    'Scale calibrated',
    `Scaled by ${(factor * 100).toFixed(1)}% (${formatDistance(actualMeters, state.settings.units)})`
  );
}

export function handleAutoStraighten() {
  const angle = ensureEditor().autoStraighten();
  if (Math.abs(angle) < 1e-4) {
    showSettingsToast($('#app-toast'), 'Already aligned', 'Walls are already aligned to horizontal/vertical axes.');
  } else {
    const deg = ((angle * 180) / Math.PI).toFixed(1);
    showSettingsToast($('#app-toast'), 'Walls straightened', `Rotated ${deg}° to align with grid axes.`);
    stepHooks.recordCurrentPlanInRecent?.();
  }
}

export function handleRotate90() {
  if (ensureEditor().rotatePlan(Math.PI / 2)) {
    showSettingsToast($('#app-toast'), 'Plan rotated', 'Rotated 90° clockwise.');
    stepHooks.recordCurrentPlanInRecent?.();
  }
}

export function handleCleanIntersections() {
  const added = ensureEditor().cleanWallIntersections(state.settings.roomMergeTolerance);
  if (added > 0) {
    showSettingsToast($('#app-toast'), 'Wall junctions cleaned', `Split ${added} crossing/T-junction segments for clean trimming.`);
    stepHooks.recordCurrentPlanInRecent?.();
  } else {
    showSettingsToast($('#app-toast'), 'Walls already clean', 'No unsplit wall crossings or T-junctions found.');
  }
}

export async function handleAutoDetectACUnits() {
  const utilPop = $('#utilities-popover');
  if (utilPop && !utilPop.hidden) {
    utilPop.hidden = true;
    $('#btn-utilities')?.setAttribute('aria-expanded', 'false');
  }
  const floor = getActiveFloor();
  if (!state.modelData?.meshes?.length || !floor) {
    showSettingsToast($('#app-toast'), '3D scan required', 'Load a 3D scan for auto-detection, or place AC units manually from Utilities ▾.');
    return 0;
  }
  const editor = ensureEditor();
  const walls = editor.doc.getVisibleWalls();
  const { detectWallMountedACUnits } = await import('../cross-section.js');
  const detected = detectWallMountedACUnits(
    state.modelData.meshes,
    floor.floorHeight ?? 0,
    floor.ceilingHeight ?? (floor.floorHeight ?? 0) + 2.74,
    walls,
    state.upAxis || '+y',
    { existingSymbols: editor.doc.symbols }
  );
  const added = editor.addDetectedSymbols(detected);
  if (added > 0) {
    showSettingsToast(
      $('#app-toast'),
      `Detected ${added} AC ${added === 1 ? 'unit' : 'units'}`,
      'Review placement or press Ctrl+Z to undo.'
    );
    stepHooks.recordCurrentPlanInRecent?.();
  } else {
    showSettingsToast(
      $('#app-toast'),
      'No wall-mounted AC units found',
      'You can place Mini-Split, In-Wall, Window AC, or Heat Pump units manually from Utilities ▾.'
    );
  }
  return added;
}

export function selectTool(tool) {
  $$('.btn-tool[data-tool], .btn-utility-tool[data-tool]').forEach((b) => b.classList.remove('active'));
  $(`.btn-tool[data-tool="${tool}"], .btn-utility-tool[data-tool="${tool}"]`)?.classList.add('active');
  const utilPop = $('#utilities-popover');
  if (utilPop && !utilPop.hidden) {
    utilPop.hidden = true;
    $('#btn-utilities')?.setAttribute('aria-expanded', 'false');
  }
  ensureEditor().setTool(tool);
}

export function bindEditStepEvents({ goToStep, recordCurrentPlanInRecent }) {
  $$('.btn-tool[data-tool], .btn-utility-tool[data-tool]').forEach((btn) => {
    btn.addEventListener('click', () => selectTool(btn.dataset.tool));
  });

  // Utilities (Electrical & Plumbing) popover
  const utilitiesBtn = $('#btn-utilities');
  const utilitiesPopover = $('#utilities-popover');
  utilitiesBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = !utilitiesPopover.hidden;
    utilitiesPopover.hidden = isOpen;
    utilitiesBtn.setAttribute('aria-expanded', String(!isOpen));
  });
  document.addEventListener('click', (e) => {
    if (utilitiesPopover && !utilitiesPopover.hidden && !e.target.closest?.('.utilities-menu-wrap')) {
      utilitiesPopover.hidden = true;
      utilitiesBtn?.setAttribute('aria-expanded', 'false');
    }
  });

  $('#btn-undo')?.addEventListener('click', () => ensureEditor().undo());
  $('#btn-redo')?.addEventListener('click', () => ensureEditor().redo());
  $('#btn-zoom-in')?.addEventListener('click', () => ensureEditor().zoomIn());
  $('#btn-zoom-out')?.addEventListener('click', () => ensureEditor().zoomOut());
  $('#btn-zoom-fit')?.addEventListener('click', () => ensureEditor().fitToView());

  $('#btn-auto-straighten')?.addEventListener('click', handleAutoStraighten);
  $('#btn-rotate-90')?.addEventListener('click', handleRotate90);
  $('#btn-filter-furniture')?.addEventListener('click', applyMultiSliceFurnitureFilter);
  $('#btn-auto-detect-ac')?.addEventListener('click', handleAutoDetectACUnits);

  $('#btn-insert-room')?.addEventListener('click', () => {
    ensureEditor().insertRoomTemplate(4, 3);
    recordCurrentPlanInRecent?.();
  });

  $('#btn-clear-canvas')?.addEventListener('click', () => {
    ensureEditor().clearPlan();
    showSettingsToast($('#app-toast'), 'Canvas cleared', 'Press Ctrl+Z to undo.');
  });

  $('#btn-add-floor')?.addEventListener('click', addBlankFloor);

  // Layers popover
  const layersBtn = $('#btn-layers');
  const layersPopover = $('#layers-popover');
  layersBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = !layersPopover.hidden;
    layersPopover.hidden = isOpen;
    layersBtn.setAttribute('aria-expanded', String(!isOpen));
    if (!isOpen) updateLayerCounts();
  });
  document.addEventListener('click', (e) => {
    if (layersPopover && !layersPopover.hidden && !e.target.closest?.('.layers-menu-wrap')) {
      layersPopover.hidden = true;
      layersBtn?.setAttribute('aria-expanded', 'false');
    }
  });
  $$('[data-layer-toggle]').forEach((cb) => {
    cb.addEventListener('change', () => {
      ensureEditor().setLayerVisibility(cb.dataset.layerToggle, cb.checked);
    });
  });

  $('#btn-toggle-rooms')?.addEventListener('click', () => {
    state.roomsPanelOpen = !state.roomsPanelOpen;
    $('#editor-rooms-panel')?.classList.toggle('is-open', state.roomsPanelOpen);
    $('#btn-toggle-rooms')?.setAttribute('aria-expanded', state.roomsPanelOpen ? 'true' : 'false');
  });

  $('#btn-close-rooms')?.addEventListener('click', () => {
    state.roomsPanelOpen = false;
    $('#editor-rooms-panel')?.classList.remove('is-open');
    $('#btn-toggle-rooms')?.setAttribute('aria-expanded', 'false');
  });

  // Smooth rAF-throttled slice scrubbing: defers heavy room detection until slider release
  const slider = $('#slice-height-slider');
  const sliderValue = $('#slice-height-value');
  let pendingSliceUndo = true;
  let rafSliceId = null;
  let latestOffset = null;

  slider?.addEventListener('input', () => {
    const offset = parseInt(slider.value, 10) / 100;
    latestOffset = offset;
    if (sliderValue) sliderValue.textContent = formatDistance(offset, state.settings.units);

    if (!rafSliceId) {
      rafSliceId = requestAnimationFrame(() => {
        rafSliceId = null;
        if (latestOffset !== null) {
          const shouldPush = pendingSliceUndo;
          pendingSliceUndo = false;
          applySliceOffset(latestOffset, { pushUndo: shouldPush, detectRoomsNow: false }).catch(() => {});
        }
      });
    }
  });

  slider?.addEventListener('change', async () => {
    if (rafSliceId) {
      cancelAnimationFrame(rafSliceId);
      rafSliceId = null;
    }
    const offset = parseInt(slider.value, 10) / 100;
    const shouldPush = pendingSliceUndo;
    pendingSliceUndo = true;
    latestOffset = null;
    await applySliceOffset(offset, { pushUndo: shouldPush, detectRoomsNow: true });
    recordCurrentPlanInRecent?.();
  });

  // Floor Edit Modal
  $('#btn-close-floor-edit')?.addEventListener('click', () => { $('#floor-edit-modal').hidden = true; });
  $('#btn-cancel-floor-edit')?.addEventListener('click', () => { $('#floor-edit-modal').hidden = true; });
  $('#btn-save-floor-edit')?.addEventListener('click', saveFloorEditModal);
  $('#floor-edit-name')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); saveFloorEditModal(); }
  });
  $('#floor-edit-ceiling')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); saveFloorEditModal(); }
  });
  $('#floor-edit-modal')?.addEventListener('click', (e) => {
    if (e.target === $('#floor-edit-modal')) $('#floor-edit-modal').hidden = true;
  });

  // Calibration modal
  $('#btn-close-calibrate')?.addEventListener('click', () => { $('#calibrate-modal').hidden = true; });
  $('#btn-cancel-calibrate')?.addEventListener('click', () => { $('#calibrate-modal').hidden = true; });
  $('#btn-apply-calibrate')?.addEventListener('click', applyCalibrationFromModal);
  $('#calibrate-actual-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); applyCalibrationFromModal(); }
  });
  $('#calibrate-modal')?.addEventListener('click', (e) => {
    if (e.target === $('#calibrate-modal')) $('#calibrate-modal').hidden = true;
  });

  $('#btn-back-to-orient')?.addEventListener('click', () => goToStep(2));
  $('#btn-export')?.addEventListener('click', () => {
    recordCurrentPlanInRecent?.();
    goToStep(4);
  });
}

export function initEditStep() {
  if (typeof window !== 'undefined' && window.innerWidth <= 900) {
    state.roomsPanelOpen = false;
    $('#editor-rooms-panel')?.classList.remove('is-open');
    $('#btn-toggle-rooms')?.setAttribute('aria-expanded', 'false');
  }
  const editor = ensureEditor();
  editor.setSettings(state.settings);

  const active = getActiveFloor();
  if (active?.warning) {
    showError('Warning', active.warning);
    active.warning = null;
  }

  editor.setFloorData(state.floorPlans, { resetHistory: false, activeIndex: state.activeFloorIndex });
  renderFloorTabs();
  updateLayerCounts();
  syncSliceSliderToActiveFloor();
}
