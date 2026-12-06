/**
 * Main application coordinator — wires the 4-step wizard, global controls
 * (Command Palette, Settings, Shortcuts), and step lifecycle transitions.
 */
import { $, $$, state, getActiveFloor, applyImportedMetadata } from './state/app-state.js';
import { detectRooms, resolveRoomLabels } from './room-detector.js';
import { formatDistance } from './utils/units.js';
import { initCommandPalette } from './ui/command-palette.js';
import { initShortcutsOverlay } from './ui/shortcuts-overlay.js';
import { initSettingsModal } from './ui/settings-modal.js';
import { renderRoomsSchedule } from './ui/rooms-drawer.js';
import { buildCommandPaletteItems } from './ui/command-registry.js';
import {
  initLoadStep,
  setLoadStepHooks,
  renderRecentScans,
  recordCurrentPlanInRecent,
  scheduleAutosave,
  loadSampleScan,
  resumeRecentItem,
} from './steps/load-step.js';
import {
  initOrientStep,
  bindOrientStepEvents,
  updateOrientStatsDisplay,
} from './steps/orient-step.js';
import {
  ensureEditor,
  initEditStep,
  bindEditStepEvents,
  setEditStepHooks,
  selectTool,
  updateLayerCounts,
  applySliceOffset,
  applyMultiSliceFurnitureFilter,
  handleAutoStraighten,
  handleRotate90,
  handleCleanIntersections,
  handleAutoDetectACUnits,
  addBlankFloor,
} from './steps/edit-step.js';
import {
  initExportStep,
  bindExportStepEvents,
  syncExportMetaInputs,
  renderExportPreviewAndRooms,
  handleSaveSVG,
  handleSavePNG,
  handleSaveDXF,
  getExportFloorsSnapshot,
} from './steps/export-step.js';
import { mountBayScallopBridge } from './integrations/bridge-transport.js';

const steps = {
  load: $('#step-load'),
  orient: $('#step-orient'),
  edit: $('#step-edit'),
  export: $('#step-export'),
};

let paletteCtrl = null;
let shortcutsCtrl = null;
let settingsCtrl = null;

const exportCtx = {
  goToStep,
  loadSampleScan,
  recordCurrentPlanInRecent,
};

function goToStep(stepNum) {
  if (stepNum < 1 || stepNum > 4) return;
  state.currentStep = stepNum;

  // Pause WebGL render loop whenever user is off Step 2
  state.viewport?.setActive(stepNum === 2);

  Object.values(steps).forEach((s) => s?.classList.remove('active'));
  const stepNames = ['load', 'orient', 'edit', 'export'];
  steps[stepNames[stepNum - 1]]?.classList.add('active');

  $$('.step-indicator').forEach((el) => {
    const s = parseInt(el.dataset.step, 10);
    el.classList.remove('active', 'completed');
    if (s === stepNum) {
      el.classList.add('active');
      el.setAttribute('aria-current', 'step');
    } else {
      el.removeAttribute('aria-current');
      if (s < stepNum) el.classList.add('completed');
    }
  });

  if (stepNum === 1) renderRecentScans();
  if (stepNum === 2) initOrientStep({ goToStep, loadSampleScan });
  if (stepNum === 3) initEditStep();
  if (stepNum === 4) initExportStep(exportCtx);
}

function applySettingsToApp(nextSettings, changes = []) {
  state.settings = nextSettings;

  const changedKeys = new Set(changes.map((c) => c.key));
  if (changedKeys.has('defaultPaperSize') && $('#paper-size')) {
    $('#paper-size').value = nextSettings.defaultPaperSize;
  }
  if (changedKeys.has('defaultScale') && $('#export-scale')) {
    $('#export-scale').value = nextSettings.defaultScale;
  }
  if (changedKeys.has('showRooms')) {
    state.exportShowRooms = nextSettings.showRooms;
    const cb = $('#export-show-rooms');
    if (cb) cb.checked = nextSettings.showRooms;
  }

  if (state.editor) {
    state.editor.setSettings(nextSettings);
    updateLayerCounts();
  }
  if (state.modelData) {
    updateOrientStatsDisplay();
  }

  if (changedKeys.has('wallSimplification') && state.modelData && getActiveFloor()) {
    const active = getActiveFloor();
    applySliceOffset(active.sliceOffset ?? nextSettings.defaultSliceOffset, { pushUndo: true, detectRoomsNow: true });
  }

  if (state.floorPlans.length > 0) {
    const active = getActiveFloor();
    if (active) {
      const rooms = resolveRoomLabels(
        detectRooms(active.walls || [], nextSettings.roomMergeTolerance),
        active.textNotes || []
      );
      active.rooms = rooms;
      state.editor?.setRooms(rooms);
      renderRoomsSchedule(rooms, (active.walls || []).length, {
        units: nextSettings.units,
        roomsPanelOpen: state.roomsPanelOpen,
        ensureEditor,
        onRecordRecent: recordCurrentPlanInRecent,
      });
      const sliderValue = $('#slice-height-value');
      if (sliderValue && typeof active.sliceOffset === 'number') {
        sliderValue.textContent = formatDistance(active.sliceOffset, nextSettings.units);
      }
    }
  }
  if (state.currentStep === 4) {
    renderExportPreviewAndRooms(exportCtx);
  }
}

function initApp() {
  if ($('#paper-size')) $('#paper-size').value = state.settings.defaultPaperSize;
  if ($('#export-scale')) $('#export-scale').value = state.settings.defaultScale;
  const exportShowRooms = $('#export-show-rooms');
  if (exportShowRooms) exportShowRooms.checked = state.exportShowRooms;
  syncExportMetaInputs();

  setLoadStepHooks({ goToStep, syncExportMetaInputs });
  setEditStepHooks({
    loadSampleScan,
    recordCurrentPlanInRecent,
    scheduleAutosave,
    renderExportPreviewAndRooms: () => renderExportPreviewAndRooms(exportCtx),
  });

  $$('.step-indicator').forEach((btn) => {
    btn.addEventListener('click', () => {
      goToStep(parseInt(btn.dataset.step, 10));
    });
  });

  initLoadStep();
  bindOrientStepEvents({ goToStep, recordCurrentPlanInRecent });
  bindEditStepEvents({ goToStep, recordCurrentPlanInRecent });
  bindExportStepEvents(exportCtx);

  $('#error-modal')?.addEventListener('click', (e) => {
    if (e.target === $('#error-modal')) $('#error-modal').hidden = true;
  });

  paletteCtrl = initCommandPalette({
    modalEl: $('#command-palette-modal'),
    inputEl: $('#command-palette-input'),
    resultsEl: $('#command-palette-results'),
    triggerBtnEl: $('#btn-command-palette'),
    closeBtnEl: $('#btn-close-palette'),
    getItems: () =>
      buildCommandPaletteItems({
        goToStep,
        loadSampleScan,
        openSettings: () => settingsCtrl?.open(),
        openHelpGuide: () => shortcutsCtrl?.open('guide'),
        selectTool,
        ensureEditor,
        updateLayerCounts,
        handleAutoStraighten,
        handleRotate90,
        handleCleanIntersections,
        handleAutoDetectACUnits,
        applyMultiSliceFurnitureFilter,
        addBlankFloor,
        recordCurrentPlanInRecent,
        handleSavePNG,
        handleSaveSVG,
        handleSaveDXF,
        resumeRecentItem,
      }),
  });

  settingsCtrl = initSettingsModal({
    modalEl: $('#settings-modal'),
    bodyEl: $('#settings-modal-body'),
    diffStatusEl: $('#settings-diff-status'),
    openBtnEl: $('#btn-settings'),
    closeBtnEl: $('#btn-close-settings'),
    cancelBtnEl: $('#btn-cancel-settings'),
    resetBtnEl: $('#btn-reset-settings'),
    saveBtnEl: $('#btn-save-settings'),
    toastEl: $('#app-toast'),
    getCurrentSettings: () => state.settings,
    onSettingsApplied: applySettingsToApp,
  });

  shortcutsCtrl = initShortcutsOverlay({
    modalEl: $('#shortcuts-modal'),
    bodyEl: $('#shortcuts-modal-body'),
    guideBodyEl: $('#help-guide-body'),
    tabShortcutsEl: $('#help-tab-shortcuts'),
    tabGuideEl: $('#help-tab-guide'),
    closeBtnEl: $('#btn-close-shortcuts'),
    openBtnEl: $('#btn-shortcuts-help'),
    getCurrentStep: () => state.currentStep,
    isAnyOtherModalOpen: () => {
      const errorOpen = !$('#error-modal')?.hidden;
      const calibrateOpen = !$('#calibrate-modal')?.hidden;
      const floorEditOpen = !$('#floor-edit-modal')?.hidden;
      return Boolean(paletteCtrl?.isOpen() || settingsCtrl?.isOpen() || errorOpen || calibrateOpen || floorEditOpen);
    },
    handlers: {
      toggleCommandPalette: () => paletteCtrl?.toggle(),
      openSettings: () => settingsCtrl?.open(),
      openFile: () => {
        goToStep(1);
        $('#file-input')?.click();
      },
      goToStep,
      selectTool,
      autoStraighten: handleAutoStraighten,
      rotate90: handleRotate90,
      fitView: () => ensureEditor().fitToView(),
      zoomIn: () => ensureEditor().zoomIn(),
      zoomOut: () => ensureEditor().zoomOut(),
      undo: () => ensureEditor().undo(),
      redo: () => ensureEditor().redo(),
      closeTopModal: () => {
        if (paletteCtrl?.isOpen()) { paletteCtrl.close(); return true; }
        if (settingsCtrl?.isOpen()) { settingsCtrl.close(); return true; }
        if ($('#floor-edit-modal') && !$('#floor-edit-modal').hidden) { $('#floor-edit-modal').hidden = true; return true; }
        if ($('#calibrate-modal') && !$('#calibrate-modal').hidden) { $('#calibrate-modal').hidden = true; return true; }
        if ($('#error-modal') && !$('#error-modal').hidden) { $('#error-modal').hidden = true; return true; }
        return false;
      },
    },
  });

  if (typeof window !== 'undefined' && window.matchMedia) {
    const mobileMq = window.matchMedia('(max-width: 900px)');
    const syncDrawerForViewport = (mq) => {
      state.roomsPanelOpen = !mq.matches;
      $('#editor-rooms-panel')?.classList.toggle('is-open', state.roomsPanelOpen);
      $('#btn-toggle-rooms')?.setAttribute('aria-expanded', state.roomsPanelOpen ? 'true' : 'false');
    };
    mobileMq.addEventListener?.('change', syncDrawerForViewport);
  }

  mountBayScallopBridge({
    getFloors: () => getExportFloorsSnapshot(),
    getProjectName: () => ($('#project-name')?.value || '').trim() || 'Floor Plan',
    getUnits: () => state.settings.units,
    getMetadata: () => ({ ...state.exportMeta }),
    setMetadata: (patch = {}) => {
      if (patch.projectName && $('#project-name')) {
        $('#project-name').value = String(patch.projectName);
      }
      applyImportedMetadata(patch, syncExportMetaInputs);
    },
    onImportPlan: (parsed) => {
      state.modelData = null;
      state.loadedViewportModel = null;
      state.floorPlans = parsed.floors;
      state.detectedFloors = parsed.floors.map((f) => ({
        name: f.name,
        floorHeight: f.floorHeight,
        ceilingHeight: f.ceilingHeight,
        sliceHeight: f.sliceHeight,
        sliceOffset: f.sliceOffset,
      }));
      state.activeFloorIndex = 0;
      state.exportPreviewIndex = 0;
      if (parsed.projectName && $('#project-name')) $('#project-name').value = parsed.projectName;
      if (parsed.metadata) applyImportedMetadata(parsed.metadata, syncExportMetaInputs);
      if (state.editor) state.editor.setFloorData(state.floorPlans, { resetHistory: true, activeIndex: 0 });
      goToStep(3);
    },
    onNavigateStep: (stepNum) => goToStep(stepNum),
  });

  goToStep(1);
}

initApp();
