/**
 * Step 4: Export PDF / PNG / SVG / DXF / JSON, Live Multi-Page Blueprint Preview,
 * Custom Title Block Logo Upload, and TuskFish Estimate Handoff.
 */
import { $, state } from '../state/app-state.js';
import { formatDistance, formatArea } from '../utils/units.js';
import { buildPlanData, savePlanData } from '../plan-data-exporter.js';
import { buildSVG, buildDXF, saveTextFile, exportSVGElementToPNG } from '../vector-exporter.js';
import { renderBlueprintPreview } from '../ui/blueprint-preview.js';
import { renderEmptyState } from '../ui/empty-states.js';
import { showError, showSuccess } from '../ui/modals.js';
import { showSettingsToast } from '../ui/settings-modal.js';
import { buildTuskFishTakeoff, dispatchTuskFishHook } from '../integrations/tuskfish-hooks.js';

let pdfExporterModulePromise = null;
function loadPdfExporterModule() {
  return (pdfExporterModulePromise ||= import('../pdf-exporter.js'));
}

let previewDebounceTimer = null;

export function syncExportMetaInputs() {
  const m = state.exportMeta;
  if ($('#paper-orientation')) $('#paper-orientation').value = m.orientation || 'landscape';
  if ($('#export-show-north')) $('#export-show-north').checked = Boolean(m.showNorth);
  if ($('#export-north-angle')) $('#export-north-angle').value = String(m.northAngle || 0);
  if ($('#export-room-schedule')) $('#export-room-schedule').checked = Boolean(m.includeRoomSchedule);
  if ($('#meta-client')) $('#meta-client').value = m.client || '';
  if ($('#meta-address')) $('#meta-address').value = m.address || '';
  if ($('#meta-author')) $('#meta-author').value = m.author || '';
  if ($('#meta-sheet')) $('#meta-sheet').value = m.sheetNumber || '';
  const clearLogoBtn = $('#btn-clear-meta-logo');
  if (clearLogoBtn) clearLogoBtn.hidden = !m.logoDataUrl;
}

/**
 * Returns a clean snapshot of all floors reusing already-computed `floor.rooms`
 * (eliminating redundant detectRooms() work on every keystroke or preview update).
 */
export function getExportFloorsSnapshot() {
  if (state.editor && state.floorPlans.length > 0) {
    state.editor._saveActiveFloorIntoArray?.();
  }

  if (state.floorPlans.length === 0) return [];

  return state.floorPlans.map((floor, idx) => {
    const walls = floor.walls || floor.segments || [];
    return {
      name: floor.name || `Floor ${idx + 1}`,
      floorHeight: floor.floorHeight ?? null,
      ceilingHeight: floor.ceilingHeight ?? null,
      sliceHeight: floor.sliceHeight ?? null,
      walls,
      segments: walls,
      scanWalls: floor.scanWalls,
      draftedWalls: floor.draftedWalls,
      measurements: floor.measurements || [],
      textNotes: floor.textNotes || [],
      symbols: floor.symbols || [],
      rooms: floor.rooms || [],
      bounds: floor.bounds || null,
    };
  });
}

function updateTuskFishSummaryCard(floors) {
  const card = $('#tuskfish-cta-card');
  const statsEl = $('#tuskfish-takeoff-stats');
  if (!card || !statsEl) return;

  const projectName = ($('#project-name')?.value || '').trim() || 'Floor Plan';
  const takeoff = buildTuskFishTakeoff({
    projectName,
    floors,
    units: state.settings.units,
    metadata: state.exportMeta,
  });

  if (takeoff.roomCount === 0 && floors.every((f) => (f.walls?.length || 0) === 0)) {
    statsEl.textContent = 'Load a scan or draw rooms to compute paintable wall area and project takeoffs for TuskFish.';
    return;
  }

  const floorAreaStr = formatArea(takeoff.totals.floorAreaM2, state.settings.units);
  const netWallStr = formatArea(takeoff.totals.netWallAreaM2, state.settings.units);
  const openingsTotal = takeoff.totals.openings.doors + takeoff.totals.openings.windows + takeoff.totals.openings.archways;
  statsEl.textContent = `${takeoff.roomCount} ${takeoff.roomCount === 1 ? 'room' : 'rooms'} · ${floorAreaStr} floor · ${netWallStr} est. net wall area${openingsTotal > 0 ? ` · ${openingsTotal} openings` : ''}`;
}

export function renderExportPreviewAndRooms({ loadSampleScan, goToStep }) {
  const previewEl = $('#export-preview');
  const metaEl = $('#export-preview-meta');
  const roomsSummaryEl = $('#export-rooms-summary');
  const pageNavEl = $('#export-page-nav');
  const pageLabelEl = $('#export-page-label');

  const projectName = ($('#project-name')?.value || '').trim() || 'Floor Plan';
  const paperSize = $('#paper-size')?.value || state.settings.defaultPaperSize;
  const orientation = state.exportMeta.orientation || 'landscape';
  const scaleVal = $('#export-scale')?.value || state.settings.defaultScale;

  const floors = getExportFloorsSnapshot();
  const totalPages = Math.max(1, floors.length);
  state.exportPreviewIndex = Math.max(0, Math.min(state.exportPreviewIndex, totalPages - 1));
  const floor = floors[state.exportPreviewIndex] || null;

  if (pageNavEl) pageNavEl.hidden = floors.length <= 1;
  if (pageLabelEl && floor) {
    pageLabelEl.textContent = `${floor.name} (${state.exportPreviewIndex + 1}/${totalPages})`;
  }
  if (metaEl) {
    const scaleLabel = scaleVal === 'auto' ? 'Auto-fit' : scaleVal === '24' ? '1/2"=1\'' : scaleVal === '48' ? '1/4"=1\'' : scaleVal === '96' ? '1/8"=1\'' : `1:${scaleVal}`;
    metaEl.textContent = `${paperSize.toUpperCase()} ${orientation === 'portrait' ? 'Portrait' : 'Landscape'} · ${scaleLabel}`;
  }

  renderBlueprintPreview(previewEl, {
    floor,
    projectName,
    paperSize,
    orientation,
    scale: scaleVal,
    units: state.settings.units,
    showRooms: state.exportShowRooms,
    showNorth: state.exportMeta.showNorth,
    northAngle: state.exportMeta.northAngle,
    includeRoomSchedule: state.exportMeta.includeRoomSchedule,
    wallThickness: state.settings.wallThickness || 0,
    metadata: state.exportMeta,
    pageIndex: state.exportPreviewIndex,
    totalPages,
    onLoadSample: () => loadSampleScan('samples/sample_house.glb'),
    onGoToEditor: () => goToStep(3),
  });

  updateTuskFishSummaryCard(floors);

  if (!roomsSummaryEl) return;

  const walls = floor?.walls || [];
  const rawRooms = floor?.rooms || [];

  if (rawRooms.length === 0) {
    renderEmptyState(roomsSummaryEl, {
      compact: true,
      title: 'No Closed Rooms in Export',
      description: walls.length > 0
        ? 'Wall geometry is ready for PDF/PNG/SVG/DXF export, though no closed loops formed rooms for the JSON room schedule.'
        : 'Load a sample scan or insert a room template in the editor to populate room areas and dimensions.',
      actionLabel: walls.length > 0 ? 'Edit Walls' : 'Load Sample House',
      onAction: () => {
        if (walls.length > 0) goToStep(3);
        else loadSampleScan('samples/sample_house.glb');
      },
    });
    return;
  }

  roomsSummaryEl.innerHTML = '';
  const scrollWrap = document.createElement('div');
  scrollWrap.className = 'table-scroll-container';

  const table = document.createElement('table');
  table.className = 'rooms-summary-table';
  table.innerHTML = `
    <thead>
      <tr>
        <th>Room</th>
        <th>Dimensions</th>
        <th>Perimeter</th>
        <th>Area</th>
      </tr>
    </thead>
    <tbody></tbody>
  `;
  const tbody = table.querySelector('tbody');

  rawRooms.forEach((room, i) => {
    const name = room.displayName || `${room.name} ${i + 1}`;
    const tr = document.createElement('tr');
    const tdName = document.createElement('td');
    tdName.textContent = name;
    const tdDims = document.createElement('td');
    tdDims.className = 'mono-cell';
    tdDims.textContent = `${formatDistance(room.dimensions.width, state.settings.units)} × ${formatDistance(room.dimensions.height, state.settings.units)}`;
    const tdPerim = document.createElement('td');
    tdPerim.className = 'mono-cell';
    tdPerim.textContent = formatDistance(room.perimeter, state.settings.units);
    const tdArea = document.createElement('td');
    tdArea.className = 'mono-cell';
    tdArea.textContent = formatArea(room.area, state.settings.units);

    tr.append(tdName, tdDims, tdPerim, tdArea);
    tbody.appendChild(tr);
  });

  scrollWrap.appendChild(table);
  roomsSummaryEl.appendChild(scrollWrap);
}

export function scheduleExportPreview(ctx, delayMs = 150) {
  clearTimeout(previewDebounceTimer);
  previewDebounceTimer = setTimeout(() => {
    renderExportPreviewAndRooms(ctx);
  }, delayMs);
}

export async function handleSaveSVG() {
  const floors = getExportFloorsSnapshot();
  const floor = floors[state.exportPreviewIndex];
  if (!floor || (floor.walls.length === 0 && floor.measurements.length === 0)) {
    showError('Nothing to Export', 'Load a 3D scan or draw walls before exporting SVG.');
    return;
  }
  const projectName = ($('#project-name')?.value || '').trim() || 'Floor Plan';
  const safeBase = projectName.replace(/[^a-zA-Z0-9]/g, '_');
  const floorSuffix = floors.length > 1 ? `_${floor.name.replace(/[^a-zA-Z0-9]/g, '_')}` : '';
  const svgStr = buildSVG({
    projectName,
    floor,
    units: state.settings.units,
    showRooms: state.exportShowRooms,
    showNorth: state.exportMeta.showNorth,
    northAngle: state.exportMeta.northAngle,
    wallThickness: state.settings.wallThickness || 0,
  });
  const result = await saveTextFile(svgStr, `${safeBase}${floorSuffix}.svg`, 'image/svg+xml', 'SVG Vector Drawing', '.svg');
  if (result.success) {
    showSuccess('SVG Saved', 'Layered architectural SVG has been saved.');
  }
}

export async function handleSavePNG() {
  const previewSvg = $('#export-preview')?.querySelector('svg');
  if (!previewSvg) {
    showError('Nothing to Export', 'Load a 3D scan or draw walls before exporting a PNG image.');
    return;
  }
  const floors = getExportFloorsSnapshot();
  const floor = floors[state.exportPreviewIndex];
  const projectName = ($('#project-name')?.value || '').trim() || 'Floor Plan';
  const safeBase = projectName.replace(/[^a-zA-Z0-9]/g, '_');
  const floorSuffix = floors.length > 1 && floor ? `_${floor.name.replace(/[^a-zA-Z0-9]/g, '_')}` : '';
  try {
    const result = await exportSVGElementToPNG(previewSvg, `${safeBase}${floorSuffix}_blueprint.png`);
    if (result.success) {
      showSuccess('PNG Saved', 'High-resolution blueprint PNG image has been saved.');
    }
  } catch (err) {
    console.error('PNG export failed:', err);
    showError('Export Failed', `Could not export PNG: ${err.message}`);
  }
}

export async function handleSaveDXF() {
  const floors = getExportFloorsSnapshot().filter((f) => f.walls.length > 0 || f.measurements.length > 0);
  if (floors.length === 0) {
    showError('Nothing to Export', 'Load a 3D scan or draw walls before exporting DXF.');
    return;
  }
  const projectName = ($('#project-name')?.value || '').trim() || 'Floor Plan';
  const safeBase = projectName.replace(/[^a-zA-Z0-9]/g, '_');
  const dxfStr = buildDXF({
    floors,
    units: state.settings.units,
  });
  const result = await saveTextFile(dxfStr, `${safeBase}.dxf`, 'application/dxf', 'AutoCAD DXF Drawing', '.dxf');
  if (result.success) {
    const multiNote = floors.length > 1 ? ` across ${floors.length} floors` : '';
    showSuccess('DXF Saved', `AutoCAD R12 DXF saved${multiNote} (${state.settings.units === 'metric' ? 'Meters' : 'Feet'}).`);
  }
}

export async function handleSavePlanData(onRecordRecent) {
  const floors = getExportFloorsSnapshot();
  const hasGeometry = floors.some((f) => f.walls.length > 0 || f.measurements.length > 0);
  if (!hasGeometry) {
    showError('Nothing to Export', 'Load a 3D scan or draw walls in the editor before saving plan data.');
    return;
  }

  const projectName = ($('#project-name')?.value || '').trim() || 'Floor Plan';
  try {
    const data = buildPlanData({
      projectName,
      floors,
      metadata: state.exportMeta,
      tolerance: state.settings.roomMergeTolerance,
      precomputedRooms: true,
    });
    const roomCount = data.floors.reduce((s, f) => s + f.rooms.length, 0);
    const result = await savePlanData(data, `${projectName.replace(/[^a-zA-Z0-9]/g, '_')}_plan.json`);
    if (result.success) {
      onRecordRecent?.();
      const roomsMsg = roomCount
        ? `${roomCount} room${roomCount === 1 ? '' : 's'} across ${data.floors.length} floor${data.floors.length === 1 ? '' : 's'} saved.`
        : 'Walls saved. No closed rooms were found, so the walls will show as a guide to draw rooms over.';
      showSuccess('Plan Data Saved', `${roomsMsg} Re-import this JSON file anytime in Step 1 or in PaintingBusinessManager.`);
    }
  } catch (err) {
    console.error('Plan data export failed:', err);
    showError('Export Failed', `Could not save plan data: ${err.message}`);
  }
}

function openTuskFishModal(onRecordRecent) {
  const modal = $('#tuskfish-modal');
  const summaryEl = $('#tuskfish-modal-summary');
  if (!modal) return;

  const floors = getExportFloorsSnapshot();
  const projectName = ($('#project-name')?.value || '').trim() || 'Floor Plan';
  const takeoff = buildTuskFishTakeoff({
    projectName,
    floors,
    units: state.settings.units,
    metadata: state.exportMeta,
  });

  if (summaryEl) {
    const floorArea = formatArea(takeoff.totals.floorAreaM2, state.settings.units);
    const wallArea = formatArea(takeoff.totals.netWallAreaM2, state.settings.units);
    const perim = formatDistance(takeoff.totals.perimeterM, state.settings.units);
    summaryEl.textContent = `${takeoff.projectName}: ${takeoff.roomCount} rooms · ${floorArea} floor · ${wallArea} net wall surface · ${perim} total perimeter`;
  }

  modal.hidden = false;

  const exportBtn = $('#btn-tuskfish-export-json');
  if (exportBtn) {
    exportBtn.onclick = async () => {
      const scope = $('#tuskfish-scope-select')?.value || 'interior-painting';
      const needContractor = Boolean($('#tuskfish-need-contractor')?.checked);
      const timeline = $('#tuskfish-timeline-select')?.value || 'flexible';
      dispatchTuskFishHook(needContractor ? 'contractor-match' : 'estimate', {
        takeoff,
        answers: { scope, needContractor, timeline },
      });
      modal.hidden = true;
      await handleSavePlanData(onRecordRecent);
    };
  }
}

export function bindExportStepEvents(ctx) {
  const { goToStep, recordCurrentPlanInRecent } = ctx;
  const nameInput = $('#project-name');
  const paperSelect = $('#paper-size');
  const orientationSelect = $('#paper-orientation');
  const scaleSelect = $('#export-scale');
  const showRoomsCheckbox = $('#export-show-rooms');
  const scheduleCheckbox = $('#export-room-schedule');
  const northCheckbox = $('#export-show-north');
  const northAngleInput = $('#export-north-angle');

  nameInput?.addEventListener('input', () => scheduleExportPreview(ctx));
  paperSelect?.addEventListener('change', () => renderExportPreviewAndRooms(ctx));
  scaleSelect?.addEventListener('change', () => renderExportPreviewAndRooms(ctx));
  orientationSelect?.addEventListener('change', () => {
    state.exportMeta.orientation = orientationSelect.value === 'portrait' ? 'portrait' : 'landscape';
    renderExportPreviewAndRooms(ctx);
  });
  showRoomsCheckbox?.addEventListener('change', () => {
    state.exportShowRooms = Boolean(showRoomsCheckbox.checked);
    renderExportPreviewAndRooms(ctx);
  });
  scheduleCheckbox?.addEventListener('change', () => {
    state.exportMeta.includeRoomSchedule = Boolean(scheduleCheckbox.checked);
    renderExportPreviewAndRooms(ctx);
  });
  northCheckbox?.addEventListener('change', () => {
    state.exportMeta.showNorth = Boolean(northCheckbox.checked);
    renderExportPreviewAndRooms(ctx);
  });
  northAngleInput?.addEventListener('input', () => {
    state.exportMeta.northAngle = Number(northAngleInput.value) || 0;
    scheduleExportPreview(ctx, 80);
  });

  [
    ['#meta-client', 'client'],
    ['#meta-address', 'address'],
    ['#meta-author', 'author'],
    ['#meta-sheet', 'sheetNumber'],
  ].forEach(([sel, key]) => {
    $(sel)?.addEventListener('input', (e) => {
      state.exportMeta[key] = e.target.value;
      scheduleExportPreview(ctx);
    });
  });

  // Custom Title Block Logo upload (Phase 3)
  $('#meta-logo-input')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string' && reader.result.startsWith('data:image/')) {
        state.exportMeta.logoDataUrl = reader.result;
        syncExportMetaInputs();
        renderExportPreviewAndRooms(ctx);
        showSettingsToast($('#app-toast'), 'Logo attached', 'Custom logo added to blueprint title block.');
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  });

  $('#btn-clear-meta-logo')?.addEventListener('click', () => {
    state.exportMeta.logoDataUrl = '';
    syncExportMetaInputs();
    renderExportPreviewAndRooms(ctx);
  });

  $('#export-page-prev')?.addEventListener('click', () => {
    if (state.exportPreviewIndex > 0) {
      state.exportPreviewIndex--;
      renderExportPreviewAndRooms(ctx);
    }
  });
  $('#export-page-next')?.addEventListener('click', () => {
    const count = state.floorPlans.length;
    if (state.exportPreviewIndex < count - 1) {
      state.exportPreviewIndex++;
      renderExportPreviewAndRooms(ctx);
    }
  });

  $('#btn-back-to-edit')?.addEventListener('click', () => goToStep(3));
  $('#btn-save-plan-data')?.addEventListener('click', () => handleSavePlanData(recordCurrentPlanInRecent));
  $('#btn-save-svg')?.addEventListener('click', handleSaveSVG);
  $('#btn-save-png')?.addEventListener('click', handleSavePNG);
  $('#btn-save-dxf')?.addEventListener('click', handleSaveDXF);

  $('#btn-open-tuskfish')?.addEventListener('click', () => openTuskFishModal(recordCurrentPlanInRecent));
  $('#btn-close-tuskfish')?.addEventListener('click', () => { $('#tuskfish-modal').hidden = true; });
  $('#btn-cancel-tuskfish')?.addEventListener('click', () => { $('#tuskfish-modal').hidden = true; });
  $('#tuskfish-modal')?.addEventListener('click', (e) => {
    if (e.target === $('#tuskfish-modal')) $('#tuskfish-modal').hidden = true;
  });

  $('#btn-save-pdf')?.addEventListener('click', async () => {
    const floors = getExportFloorsSnapshot().filter(
      (f) => f.bounds && (f.walls.length > 0 || f.measurements.length > 0)
    );
    if (floors.length === 0) {
      showError('Nothing to Export', 'Load a 3D scan or draw walls in the editor before exporting a PDF.');
      return;
    }

    const projectName = nameInput.value.trim() || 'Floor Plan';
    const paperSize = paperSelect.value;
    const scaleVal = scaleSelect.value;
    const scale = scaleVal === 'auto' ? 'auto' : parseInt(scaleVal, 10);

    try {
      const { exportPDF, savePDF } = await loadPdfExporterModule();
      const safeName = `${projectName.replace(/[^a-zA-Z0-9]/g, '_')}_floorplan.pdf`;
      const { doc } = exportPDF({
        projectName,
        paperSize,
        orientation: state.exportMeta.orientation,
        scale,
        units: state.settings.units,
        showRooms: state.exportShowRooms,
        showNorth: state.exportMeta.showNorth,
        northAngle: state.exportMeta.northAngle,
        includeRoomSchedule: state.exportMeta.includeRoomSchedule,
        wallThickness: state.settings.wallThickness || 0,
        metadata: state.exportMeta,
        floors,
        fileName: safeName,
      });

      const result = await savePDF(doc, safeName);
      if (result.success) {
        recordCurrentPlanInRecent?.();
        showSuccess(
          'PDF Saved',
          result.method === 'filesystem'
            ? `Floor plan PDF (${floors.length} ${floors.length === 1 ? 'page' : 'pages'}) has been saved to your chosen location.`
            : `Floor plan PDF (${floors.length} ${floors.length === 1 ? 'page' : 'pages'}) has been downloaded.`
        );
      }
    } catch (err) {
      console.error('PDF export failed:', err);
      showError('Export Failed', `Could not generate PDF: ${err.message}`);
    }
  });
}

export function initExportStep(ctx) {
  const nameInput = $('#project-name');
  if (nameInput && !nameInput.value && state.file) {
    nameInput.value = state.file.name.replace(/\.(glb|gltf|obj|stl|ply|json)$/i, '');
  }
  const showRoomsCheckbox = $('#export-show-rooms');
  if (showRoomsCheckbox) {
    showRoomsCheckbox.checked = state.exportShowRooms;
  }
  syncExportMetaInputs();
  state.exportPreviewIndex = Math.max(0, Math.min(state.activeFloorIndex, Math.max(0, state.floorPlans.length - 1)));
  renderExportPreviewAndRooms(ctx);
}
