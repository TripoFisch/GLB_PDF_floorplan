/**
 * Selection Properties Bar for Step 3 CAD Editor.
 */
import { $ } from '../state/app-state.js';
import { formatDistance, parseLengthInputMeters } from '../utils/units.js';
import { MEP_SYMBOL_KINDS, getSymbolMeta } from '../utils/symbol-geometry.js';
import { showError } from './modals.js';

export function renderPropertiesBar(summary, { units, ensureEditor }) {
  const bar = $('#editor-properties-bar');
  if (!bar) return;

  if (!summary) {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }

  bar.innerHTML = '';
  bar.hidden = false;

  if (summary.kind === 'wall') {
    const badge = document.createElement('span');
    badge.className = 'prop-badge';
    badge.textContent = summary.layer === 'scan' ? '3D Scan Wall' : 'Drafted Wall';

    const label = document.createElement('span');
    label.textContent = 'Length:';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'form-input prop-input';
    input.value = formatDistance(summary.length, units);
    input.title = units === 'metric' ? 'Enter meters (e.g. 3.5 or 350 cm)' : "Enter feet/inches (e.g. 12' 6\" or 12.5)";

    const applyLen = () => {
      const meters = parseLengthInputMeters(input.value, units);
      if (meters && meters >= 0.05) {
        ensureEditor().setSelectedWallLength(meters);
      } else {
        showError('Invalid Length', 'Enter a positive length (e.g., 10\' 6", 12.5, or 3.2m).');
      }
    };

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        applyLen();
      }
    });

    const setBtn = document.createElement('button');
    setBtn.type = 'button';
    setBtn.className = 'btn btn-primary btn-xs';
    setBtn.textContent = 'Set';
    setBtn.addEventListener('click', applyLen);

    const splitBtn = document.createElement('button');
    splitBtn.type = 'button';
    splitBtn.className = 'btn btn-secondary btn-xs';
    splitBtn.title = 'Split this wall cleanly at its midpoint';
    splitBtn.textContent = 'Split Midpoint';
    splitBtn.addEventListener('click', () => ensureEditor().splitSelectedWallAtMidpoint());

    bar.append(badge, label, input, setBtn, splitBtn);

    if (summary.layer === 'scan') {
      const promoteBtn = document.createElement('button');
      promoteBtn.type = 'button';
      promoteBtn.className = 'btn btn-secondary btn-xs';
      promoteBtn.title = 'Move to Drafted layer so Slice Offset scrubbing preserves this wall';
      promoteBtn.textContent = 'Keep on Draft Layer';
      promoteBtn.addEventListener('click', () => ensureEditor().promoteSelectedScanWall());
      bar.appendChild(promoteBtn);
    }

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-secondary btn-xs';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', () => ensureEditor().deleteSelectedItem());
    bar.appendChild(delBtn);
    return;
  }

  if (summary.kind === 'symbol') {
    const symKind = summary.symbolKind;
    if (MEP_SYMBOL_KINDS.has(symKind)) {
      const meta = getSymbolMeta(symKind);
      const badge = document.createElement('span');
      badge.className = 'prop-badge';
      badge.textContent = meta.label;

      const noteLabel = document.createElement('span');
      noteLabel.textContent = 'Note:';

      const noteInput = document.createElement('input');
      noteInput.type = 'text';
      noteInput.className = 'form-input prop-input';
      noteInput.style.width = '140px';
      noteInput.value = summary.note || '';
      noteInput.placeholder = symKind === 'panel'
        ? 'e.g. 200A Main'
        : symKind === 'outlet'
          ? 'e.g. GFCI 20A'
          : symKind === 'shutoff'
            ? 'e.g. Main Valve'
            : 'Optional note...';

      const saveNote = () => {
        ensureEditor().updateSelectedSymbol({ note: noteInput.value });
      };
      noteInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          saveNote();
        }
      });

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'btn btn-primary btn-xs';
      saveBtn.textContent = 'Save';
      saveBtn.addEventListener('click', saveNote);

      const flipBtn = document.createElement('button');
      flipBtn.type = 'button';
      flipBtn.className = 'btn btn-secondary btn-xs';
      flipBtn.textContent = 'Flip Side (Space)';
      flipBtn.addEventListener('click', () => ensureEditor().flipSelectedSymbol());

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-secondary btn-xs';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', () => ensureEditor().deleteSelectedItem());

      bar.append(badge, noteLabel, noteInput, saveBtn, flipBtn, delBtn);
      return;
    }

    const isDoor = symKind === 'door';
    const isStairs = symKind === 'stairs';
    const isArch = symKind === 'archway';
    const badge = document.createElement('span');
    badge.className = 'prop-badge';
    badge.textContent = isDoor ? 'Door' : isStairs ? 'Stairs' : isArch ? 'Archway' : 'Window';

    if (isStairs) {
      const presetsWrap = document.createElement('div');
      presetsWrap.className = 'prop-presets';
      const presets = units === 'imperial'
        ? [
            { label: "3'×8'", w: 0.9144, l: 2.4384 },
            { label: "3.5'×10'", w: 1.0668, l: 3.048 },
            { label: "4'×12'", w: 1.2192, l: 3.6576 },
          ]
        : [
            { label: '0.9×2.4m', w: 0.9, l: 2.4 },
            { label: '1.0×2.8m', w: 1.0, l: 2.8 },
            { label: '1.2×3.6m', w: 1.2, l: 3.6 },
          ];
      presets.forEach((p) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-secondary btn-xs';
        b.textContent = p.label;
        b.addEventListener('click', () => ensureEditor().updateSelectedSymbol({ width: p.w, length: p.l }));
        presetsWrap.appendChild(b);
      });

      const wLabel = document.createElement('span');
      wLabel.textContent = 'W:';
      const wInput = document.createElement('input');
      wInput.type = 'text';
      wInput.className = 'form-input prop-input';
      wInput.value = formatDistance(summary.width, units);

      const lLabel = document.createElement('span');
      lLabel.textContent = 'Run:';
      const lInput = document.createElement('input');
      lInput.type = 'text';
      lInput.className = 'form-input prop-input';
      lInput.value = formatDistance(summary.length || 2.8, units);

      const applyStairs = () => {
        const wM = parseLengthInputMeters(wInput.value, units);
        const lM = parseLengthInputMeters(lInput.value, units);
        if (wM && lM && wM >= 0.4 && wM <= 5.0 && lM >= 0.6 && lM <= 12.0) {
          ensureEditor().updateSelectedSymbol({ width: wM, length: lM });
        } else {
          showError('Invalid Stairs Size', 'Stair width must be 0.4–5.0 m and run 0.6–12.0 m.');
        }
      };

      const setBtn = document.createElement('button');
      setBtn.type = 'button';
      setBtn.className = 'btn btn-primary btn-xs';
      setBtn.textContent = 'Set';
      setBtn.addEventListener('click', applyStairs);

      const flipUpBtn = document.createElement('button');
      flipUpBtn.type = 'button';
      flipUpBtn.className = 'btn btn-secondary btn-xs';
      flipUpBtn.textContent = 'Flip UP';
      flipUpBtn.addEventListener('click', () => ensureEditor().flipSelectedStairsDirection());

      const rotBtn = document.createElement('button');
      rotBtn.type = 'button';
      rotBtn.className = 'btn btn-secondary btn-xs';
      rotBtn.textContent = 'Rotate 90° (Space)';
      rotBtn.addEventListener('click', () => ensureEditor().flipSelectedSymbol());

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-secondary btn-xs';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', () => ensureEditor().deleteSelectedItem());

      bar.append(badge, presetsWrap, wLabel, wInput, lLabel, lInput, setBtn, flipUpBtn, rotBtn, delBtn);
      return;
    }

    const presetsWrap = document.createElement('div');
    presetsWrap.className = 'prop-presets';
    const presets = units === 'imperial'
      ? (isDoor
          ? [{ label: '28"', m: 28 * 0.0254 }, { label: '32"', m: 32 * 0.0254 }, { label: '36"', m: 36 * 0.0254 }]
          : isArch
            ? [{ label: '36"', m: 36 * 0.0254 }, { label: '48"', m: 48 * 0.0254 }, { label: '72"', m: 72 * 0.0254 }]
            : [{ label: '36"', m: 36 * 0.0254 }, { label: '48"', m: 48 * 0.0254 }, { label: '60"', m: 60 * 0.0254 }])
      : (isDoor
          ? [{ label: '80cm', m: 0.8 }, { label: '90cm', m: 0.9 }, { label: '1.0m', m: 1.0 }]
          : isArch
            ? [{ label: '1.0m', m: 1.0 }, { label: '1.2m', m: 1.2 }, { label: '1.8m', m: 1.8 }]
            : [{ label: '1.0m', m: 1.0 }, { label: '1.2m', m: 1.2 }, { label: '1.5m', m: 1.5 }]);

    presets.forEach((p) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn btn-secondary btn-xs';
      b.textContent = p.label;
      b.addEventListener('click', () => ensureEditor().updateSelectedSymbol({ width: p.m }));
      presetsWrap.appendChild(b);
    });

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'form-input prop-input';
    input.value = formatDistance(summary.width, units);

    const applyW = () => {
      const meters = parseLengthInputMeters(input.value, units);
      if (meters && meters >= 0.3 && meters <= 5.0) {
        ensureEditor().updateSelectedSymbol({ width: meters });
      } else {
        showError('Invalid Width', 'Opening width must be between 0.3 m (12") and 5.0 m (16 ft).');
      }
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        applyW();
      }
    });

    const setBtn = document.createElement('button');
    setBtn.type = 'button';
    setBtn.className = 'btn btn-primary btn-xs';
    setBtn.textContent = 'Set';
    setBtn.addEventListener('click', applyW);

    const flipBtn = document.createElement('button');
    flipBtn.type = 'button';
    flipBtn.className = 'btn btn-secondary btn-xs';
    flipBtn.textContent = isDoor ? 'Flip Swing (Space)' : 'Rotate 90° (Space)';
    flipBtn.addEventListener('click', () => ensureEditor().flipSelectedSymbol());

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-secondary btn-xs';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', () => ensureEditor().deleteSelectedItem());

    bar.append(badge, presetsWrap, input, setBtn, flipBtn, delBtn);
    return;
  }

  if (summary.kind === 'multi') {
    const badge = document.createElement('span');
    badge.className = 'prop-badge';
    badge.textContent = `${summary.count} items selected`;
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-primary btn-xs';
    delBtn.textContent = 'Delete Selected';
    delBtn.addEventListener('click', () => ensureEditor().deleteSelectedItem());
    bar.append(badge, delBtn);
    return;
  }

  const badge = document.createElement('span');
  badge.className = 'prop-badge';
  badge.textContent = summary.kind === 'text' ? `Note: "${summary.text}"` : `Dimension: ${summary.text}`;
  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'btn btn-secondary btn-xs';
  delBtn.textContent = 'Delete';
  delBtn.addEventListener('click', () => ensureEditor().deleteSelectedItem());
  bar.append(badge, delBtn);
}
