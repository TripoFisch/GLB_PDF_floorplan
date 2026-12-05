/**
 * Detected Rooms Schedule Sidebar Drawer & inline room renaming (Step 3).
 */
import { $ } from '../state/app-state.js';
import { formatDistance, formatArea } from '../utils/units.js';
import { renderEmptyState } from './empty-states.js';

function startInlineRoomRename(rowEl, room, ensureEditor) {
  if (rowEl.querySelector('.room-rename-form')) return;

  const form = document.createElement('div');
  form.className = 'room-rename-form';

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'form-input form-input-sm';
  input.value = room.displayName || room.name;
  input.placeholder = 'Enter room name...';

  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'btn btn-primary btn-xs';
  saveBtn.textContent = 'Save';

  const commit = () => {
    const val = input.value.trim();
    form.remove();
    if (val) {
      ensureEditor().setRoomLabel(room.interiorPoint || room.centroid, val, room.labelNoteId);
    }
  };

  saveBtn.addEventListener('click', commit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      form.remove();
    }
  });

  form.appendChild(input);
  form.appendChild(saveBtn);
  rowEl.appendChild(form);
  input.focus();
  input.select();
}

export function renderRoomsSchedule(rooms, wallCount, { units, roomsPanelOpen, ensureEditor, onRecordRecent }) {
  const toggleBtn = $('#btn-toggle-rooms');
  const summaryEl = $('#rooms-summary-counts');
  const listEl = $('#rooms-list-container');
  const panelEl = $('#editor-rooms-panel');

  if (toggleBtn) {
    toggleBtn.textContent = `Rooms (${rooms.length})`;
    toggleBtn.setAttribute('aria-expanded', roomsPanelOpen ? 'true' : 'false');
  }
  if (panelEl) {
    panelEl.classList.toggle('is-open', roomsPanelOpen);
  }
  if (summaryEl) {
    summaryEl.textContent = `${rooms.length} ${rooms.length === 1 ? 'room' : 'rooms'} · ${wallCount} walls`;
  }
  if (!listEl) return;

  if (rooms.length === 0) {
    renderEmptyState(listEl, {
      compact: true,
      title: 'No Closed Rooms Detected',
      description: 'Closed wall loops are automatically measured here as named rooms for PDF, PNG, SVG, DXF, and JSON export.',
      actionLabel: 'Insert Room Template',
      onAction: () => {
        ensureEditor().insertRoomTemplate(4, 3);
        onRecordRecent?.();
      },
    });
    return;
  }

  listEl.innerHTML = '';
  const list = document.createElement('ul');
  list.className = 'room-list';

  for (const room of rooms) {
    const li = document.createElement('li');
    li.className = 'room-list-item';

    const mainRow = document.createElement('div');
    mainRow.className = 'room-list-main';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'room-list-title-wrap';

    const nameBtn = document.createElement('button');
    nameBtn.type = 'button';
    nameBtn.className = 'room-focus-btn';
    nameBtn.title = 'Center canvas on room';
    nameBtn.textContent = room.displayName || room.name;
    nameBtn.addEventListener('click', () => {
      ensureEditor().focusPoint(room.interiorPoint || room.centroid);
    });

    const dims = document.createElement('span');
    dims.className = 'room-dims-meta';
    const wStr = formatDistance(room.dimensions.width, units);
    const hStr = formatDistance(room.dimensions.height, units);
    dims.textContent = `${wStr} × ${hStr}`;

    titleWrap.appendChild(nameBtn);
    titleWrap.appendChild(dims);

    const rightWrap = document.createElement('div');
    rightWrap.className = 'room-list-actions';

    const badge = document.createElement('span');
    badge.className = 'room-area-badge';
    badge.textContent = formatArea(room.area, units);

    const renameBtn = document.createElement('button');
    renameBtn.type = 'button';
    renameBtn.className = 'btn btn-secondary btn-xs';
    renameBtn.textContent = 'Rename';
    renameBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      startInlineRoomRename(li, room, ensureEditor);
    });

    rightWrap.appendChild(badge);
    rightWrap.appendChild(renameBtn);

    mainRow.appendChild(titleWrap);
    mainRow.appendChild(rightWrap);
    li.appendChild(mainRow);
    list.appendChild(li);
  }

  listEl.appendChild(list);
}
