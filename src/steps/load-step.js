/**
 * Step 1: File / Sample / JSON Loading, Recent Scans History,
 * and IndexedDB Full Snapshot + Autosave Recovery.
 */
import { $, $$, state, applyImportedMetadata, serializeFloorsSnapshot } from '../state/app-state.js';
import { addRecentItem, clearRecentItems } from '../state/store.js';
import {
  saveProjectSnapshot,
  loadProjectSnapshot,
  clearProjectSnapshots,
  saveAutosaveDraft,
  loadAutosaveDraft,
  clearAutosaveDraft,
} from '../state/project-db.js';
import { isSupported3DFile, SUPPORTED_3D_EXTENSIONS } from '../utils/model-formats.js';
import { detectRooms, resolveRoomLabels } from '../room-detector.js';
import { parsePlanData } from '../plan-data-exporter.js';
import { renderEmptyState } from '../ui/empty-states.js';
import { showError } from '../ui/modals.js';
import { showSettingsToast } from '../ui/settings-modal.js';

let glbLoaderModulePromise = null;
function loadModelLoaderModule() {
  return (glbLoaderModulePromise ||= import('../glb-loader.js'));
}

let loadHooks = {};
let autosaveTimer = null;

export function setLoadStepHooks(hooks) {
  loadHooks = hooks;
}

function hydrateFloorsFromSnapshots(snaps) {
  return snaps.map((snap, idx) => {
    const hasSplit = Array.isArray(snap.scanWalls) || Array.isArray(snap.draftedWalls);
    const scanWalls = hasSplit ? (snap.scanWalls || []) : (snap.segments || []);
    const draftedWalls = hasSplit ? (snap.draftedWalls || []) : [];
    const segs = hasSplit ? [...scanWalls, ...draftedWalls] : scanWalls;
    const notes = snap.textNotes || [];
    const rooms = resolveRoomLabels(detectRooms(segs, state.settings.roomMergeTolerance), notes);
    return {
      name: snap.name || `Floor ${idx + 1}`,
      floorHeight: snap.floorHeight ?? 0,
      ceilingHeight: snap.ceilingHeight ?? 3.0,
      sliceHeight: snap.sliceHeight ?? 1.0,
      sliceOffset: snap.sliceOffset ?? Math.max(0.1, Math.abs((snap.sliceHeight ?? 1.0) - (snap.floorHeight ?? 0))),
      segments: segs,
      walls: segs,
      scanWalls,
      draftedWalls,
      measurements: snap.measurements || [],
      textNotes: notes,
      symbols: snap.symbols || [],
      rooms,
      bounds: snap.bounds || null,
      warning: null,
    };
  });
}

export function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    if (!state.floorPlans || state.floorPlans.length === 0) return;
    const projectName = ($('#project-name')?.value || '').trim()
      || state.file?.name?.replace(/\.(glb|gltf|obj|stl|ply|json)$/i, '')
      || 'Floor Plan';
    const floorsSnapshot = serializeFloorsSnapshot(state.floorPlans);
    saveAutosaveDraft({
      name: projectName,
      sourceType: state.sourceMeta?.sourceType || 'template',
      samplePath: state.sourceMeta?.samplePath || null,
      metadata: { ...state.exportMeta },
      floorsSnapshot,
    }).catch(() => {});
  }, 1200);
}

export async function checkAndShowAutosaveBanner() {
  const banner = $('#autosave-recovery-banner');
  if (!banner) return;
  const draft = await loadAutosaveDraft();
  if (!draft || !Array.isArray(draft.floorsSnapshot) || draft.floorsSnapshot.length === 0) {
    banner.hidden = true;
    return;
  }

  const labelEl = $('#autosave-recovery-label');
  if (labelEl) {
    const timeStr = draft.savedAt ? new Date(draft.savedAt).toLocaleString() : 'earlier';
    labelEl.textContent = `Unsaved session found: "${draft.name || 'Floor Plan'}" (${draft.floorsSnapshot.length} ${draft.floorsSnapshot.length === 1 ? 'floor' : 'floors'}, saved ${timeStr})`;
  }
  banner.hidden = false;

  const restoreBtn = $('#btn-restore-autosave');
  if (restoreBtn) {
    restoreBtn.onclick = () => {
      banner.hidden = true;
      restoreFloorSnapshots(draft);
    };
  }
  const dismissBtn = $('#btn-dismiss-autosave');
  if (dismissBtn) {
    dismissBtn.onclick = () => {
      banner.hidden = true;
      clearAutosaveDraft().catch(() => {});
    };
  }
}

function restoreFloorSnapshots(record) {
  const snaps = Array.isArray(record.floorsSnapshot) && record.floorsSnapshot.length > 0
    ? record.floorsSnapshot
    : record.floorPlanSnapshot
      ? [record.floorPlanSnapshot]
      : null;
  if (!snaps) return false;

  state.modelData = null;
  state.loadedViewportModel = null;
  state.detectedFloors = snaps.map((s, idx) => ({
    name: s.name || `Floor ${idx + 1}`,
    floorHeight: s.floorHeight ?? 0,
    ceilingHeight: s.ceilingHeight ?? 3.0,
    sliceHeight: s.sliceHeight ?? 1.0,
    sliceOffset: s.sliceOffset ?? 1.0,
  }));

  state.floorPlans = hydrateFloorsFromSnapshots(snaps);
  if (record.metadata) {
    applyImportedMetadata(record.metadata, loadHooks.syncExportMetaInputs);
  }

  state.activeFloorIndex = 0;
  state.exportPreviewIndex = 0;
  state.sourceMeta = { sourceType: record.sourceType || 'file', samplePath: record.samplePath || null };

  if (state.editor) {
    state.editor.setFloorData(state.floorPlans, { resetHistory: true, activeIndex: 0 });
  }

  const nameInput = $('#project-name');
  if (nameInput && record.name) nameInput.value = record.name;

  loadHooks.goToStep?.(3);
  const totalRooms = state.floorPlans.reduce((s, f) => s + f.rooms.length, 0);
  const totalWalls = state.floorPlans.reduce((s, f) => s + f.walls.length, 0);
  showSettingsToast(
    $('#app-toast'),
    'Resumed floor plan',
    `${record.name || 'Floor Plan'} (${state.floorPlans.length} floors, ${totalRooms} rooms, ${totalWalls} walls)`
  );
  return true;
}

export function recordCurrentPlanInRecent() {
  if (!state.floorPlans || state.floorPlans.length === 0) return;

  const projectName = ($('#project-name')?.value || '').trim()
    || state.file?.name?.replace(/\.(glb|gltf|obj|stl|ply|json)$/i, '')
    || 'Floor Plan';

  const totalWalls = state.floorPlans.reduce((sum, f) => sum + ((f.walls || f.segments || []).length), 0);
  const totalRooms = state.floorPlans.reduce((sum, f) => sum + ((f.rooms || []).length), 0);

  const fullFloorsSnapshot = serializeFloorsSnapshot(state.floorPlans);
  const canFitInLocalStorage = totalWalls <= 3000;
  const itemId = `rec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  state.recentItems = addRecentItem({
    id: itemId,
    name: projectName,
    sourceType: state.sourceMeta?.sourceType || 'template',
    samplePath: state.sourceMeta?.samplePath || null,
    totalTriangles: state.modelData?.totalTriangles || 0,
    wallCount: totalWalls,
    roomCount: totalRooms,
    floorCount: state.floorPlans.length,
    metadata: { ...state.exportMeta },
    hasIdbSnapshot: true,
    floorPlanSnapshot: canFitInLocalStorage ? fullFloorsSnapshot[0] : null,
    floorsSnapshot: canFitInLocalStorage ? fullFloorsSnapshot : null,
  });

  // Always save full-resolution multi-floor snapshot to IndexedDB (no 3,000-wall ceiling!)
  saveProjectSnapshot(itemId, {
    name: projectName,
    sourceType: state.sourceMeta?.sourceType || 'template',
    samplePath: state.sourceMeta?.samplePath || null,
    metadata: { ...state.exportMeta },
    floorsSnapshot: fullFloorsSnapshot,
  }).catch(() => {});

  scheduleAutosave();
  renderRecentScans();
}

export async function resumeRecentItem(item) {
  if (!item) return;

  if (restoreFloorSnapshots(item)) return;

  // Try hydrating large (>3,000 wall) snapshot from IndexedDB
  if (item.id) {
    const idbSnap = await loadProjectSnapshot(item.id);
    if (idbSnap && restoreFloorSnapshots(idbSnap)) return;
  }

  if (item.samplePath) {
    loadSampleScan(item.samplePath);
    return;
  }

  showError('Scan File Required', `"${item.name}" was loaded from a local file without a saved plan snapshot. Please drop the 3D scan file again to inspect it.`);
}

export async function loadSampleScan(samplePath) {
  const uploadZone = $('#upload-zone');
  const loadingOverlay = $('#loading-overlay');
  const progressFill = $('#progress-fill');

  loadHooks.goToStep?.(1);
  try {
    if (uploadZone) uploadZone.hidden = true;
    if (loadingOverlay) loadingOverlay.hidden = false;
    if (progressFill) progressFill.style.width = '30%';

    const response = await fetch(samplePath);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();
    const filename = samplePath.split('/').pop();
    const sampleFile = new File([blob], filename, { type: 'model/gltf-binary' });
    state.sourceMeta = { sourceType: 'sample', samplePath };
    await handleInputFile(sampleFile, { sourceType: 'sample', samplePath });
  } catch (err) {
    console.error('Failed to load sample scan:', err);
    showError('Sample Load Error', `Could not load sample model: ${err.message}`);
    if (uploadZone) uploadZone.hidden = false;
    if (loadingOverlay) loadingOverlay.hidden = true;
    if (progressFill) progressFill.style.width = '0%';
  }
}

export async function handleJSONPlanFile(file) {
  try {
    const text = await file.text();
    const { projectName, metadata, floors } = parsePlanData(text, state.settings.roomMergeTolerance);

    state.file = file;
    state.modelData = null;
    state.loadedViewportModel = null;
    state.detectedFloors = [];
    state.upAxis = '+y';
    state.sourceMeta = { sourceType: 'json' };
    state.floorPlans = floors;
    state.activeFloorIndex = 0;
    state.exportPreviewIndex = 0;
    applyImportedMetadata(metadata, loadHooks.syncExportMetaInputs);

    const nameInput = $('#project-name');
    if (nameInput) nameInput.value = projectName || file.name.replace(/\.json$/i, '');

    if (state.editor) {
      state.editor.setFloorData(state.floorPlans, { resetHistory: true, activeIndex: 0 });
    }

    recordCurrentPlanInRecent();
    loadHooks.goToStep?.(3);

    const totalRooms = floors.reduce((s, f) => s + (f.rooms?.length || 0), 0);
    const totalWalls = floors.reduce((s, f) => s + (f.walls?.length || 0), 0);
    showSettingsToast(
      $('#app-toast'),
      'Imported plan data',
      `${projectName} (${floors.length} ${floors.length === 1 ? 'floor' : 'floors'}, ${totalRooms} rooms, ${totalWalls} walls)`
    );
  } catch (err) {
    console.error('Failed to import JSON plan:', err);
    showError('Invalid Plan File', `Could not import JSON plan: ${err.message}`);
  }
}

export async function handleInputFile(file, sourceMeta = { sourceType: 'file' }) {
  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith('.json')) {
    await handleJSONPlanFile(file);
    return;
  }

  const uploadZone = $('#upload-zone');
  const loadingOverlay = $('#loading-overlay');
  const progressFill = $('#progress-fill');

  if (!isSupported3DFile(file.name)) {
    showError(
      'Invalid File',
      `Please select a 3D scan (${SUPPORTED_3D_EXTENSIONS.join(', ')}) or .json floor plan file.`
    );
    return;
  }

  state.file = file;
  state.sourceMeta = sourceMeta;
  if (uploadZone) uploadZone.hidden = true;
  if (loadingOverlay) loadingOverlay.hidden = false;
  if (progressFill) progressFill.style.width = '15%';

  const baseName = file.name.replace(/\.(glb|gltf|obj|stl|ply)$/i, '');

  try {
    const { GLBLoader } = await loadModelLoaderModule();
    const loader = new GLBLoader();
    loader.onProgress = (pct) => {
      if (progressFill) progressFill.style.width = `${pct}%`;
    };

    state.modelData = await loader.load(file);
    state.loadedViewportModel = null;

    if (state.modelData.totalTriangles === 0) {
      throw new Error('The 3D model contains no triangle geometry data.');
    }

    state.recentItems = addRecentItem({
      name: baseName,
      sourceType: sourceMeta.sourceType,
      samplePath: sourceMeta.samplePath || null,
      totalTriangles: state.modelData.totalTriangles,
      wallCount: 0,
      roomCount: 0,
      floorCount: 0,
    });

    const nameInput = $('#project-name');
    if (nameInput) nameInput.value = baseName;

    loadHooks.goToStep?.(2);
  } catch (err) {
    console.error('Failed to load 3D scan:', err);
    showError('Failed to Load', `Could not parse the 3D scan file: ${err.message}`);
    if (uploadZone) uploadZone.hidden = false;
    if (loadingOverlay) loadingOverlay.hidden = true;
    if (progressFill) progressFill.style.width = '0%';
  }
}

export function renderRecentScans() {
  const container = $('#recent-scans-list');
  const clearBtn = $('#btn-clear-recent');
  if (!container) return;

  const items = state.recentItems || [];
  if (clearBtn) clearBtn.hidden = items.length === 0;

  if (items.length === 0) {
    renderEmptyState(container, {
      compact: true,
      title: 'No Recent Scans Yet',
      description: 'Opened 3D scans and edited floor plans appear here so you can jump back in with one click.',
      actionLabel: 'Load Sample House Scan',
      onAction: () => loadSampleScan('samples/sample_house.glb'),
    });
    return;
  }

  container.innerHTML = '';
  const list = document.createElement('div');
  list.className = 'recent-items-table';

  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'recent-item-row';

    const info = document.createElement('div');
    info.className = 'recent-item-info';

    const title = document.createElement('span');
    title.className = 'recent-item-name';
    title.textContent = item.name;
    info.appendChild(title);

    const metaParts = [];
    if (item.floorCount > 1) metaParts.push(`${item.floorCount} floors`);
    if (item.roomCount > 0 || item.wallCount > 0) {
      metaParts.push(`${item.roomCount} ${item.roomCount === 1 ? 'room' : 'rooms'}`);
      metaParts.push(`${item.wallCount} walls`);
    } else if (item.totalTriangles > 0) {
      metaParts.push(`${item.totalTriangles.toLocaleString()} tris`);
    }
    if (item.sourceType === 'sample') metaParts.push('Built-in sample');
    else if (item.sourceType === 'template') metaParts.push('Room template');
    else if (item.sourceType === 'json') metaParts.push('Imported JSON');
    if (item.timestamp) metaParts.push(new Date(item.timestamp).toLocaleDateString());

    const meta = document.createElement('span');
    meta.className = 'recent-item-meta';
    meta.textContent = metaParts.join(' · ');
    info.appendChild(meta);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-secondary btn-sm';
    btn.textContent = (item.floorsSnapshot || item.floorPlanSnapshot || item.hasIdbSnapshot || item.samplePath) ? 'Resume' : 'Reload';
    btn.addEventListener('click', () => resumeRecentItem(item));

    row.appendChild(info);
    row.appendChild(btn);
    list.appendChild(row);
  }

  container.appendChild(list);
}

export function initLoadStep() {
  const uploadZone = $('#upload-zone');
  const fileInput = $('#file-input');
  const btnBrowse = $('#btn-browse');

  btnBrowse?.addEventListener('click', (e) => {
    e.stopPropagation();
    fileInput?.click();
  });

  uploadZone?.addEventListener('click', () => fileInput?.click());
  uploadZone?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput?.click();
    }
  });

  uploadZone?.addEventListener('dragover', (e) => {
    e.preventDefault();
    uploadZone.classList.add('drag-over');
  });
  uploadZone?.addEventListener('dragleave', () => {
    uploadZone.classList.remove('drag-over');
  });
  uploadZone?.addEventListener('drop', (e) => {
    e.preventDefault();
    uploadZone.classList.remove('drag-over');
    if (e.dataTransfer.files.length > 0) {
      handleInputFile(e.dataTransfer.files[0], { sourceType: 'file' });
    }
  });

  fileInput?.addEventListener('change', () => {
    if (fileInput.files.length > 0) {
      handleInputFile(fileInput.files[0], { sourceType: 'file' });
      fileInput.value = '';
    }
  });

  $$('.btn-sample-model').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      loadSampleScan(btn.dataset.sample);
    });
  });

  $('#btn-clear-recent')?.addEventListener('click', () => {
    state.recentItems = clearRecentItems();
    clearProjectSnapshots().catch(() => {});
    renderRecentScans();
  });

  renderRecentScans();
  checkAndShowAutosaveBanner();
}
