/**
 * Command Palette Registry (Ctrl+K) — builds searchable Pages, Actions, and Recent Items.
 */
import { $, state } from '../state/app-state.js';
import { showSettingsToast } from './settings-modal.js';

export function buildCommandPaletteItems(ctx) {
  const {
    goToStep,
    loadSampleScan,
    openSettings,
    openHelpGuide,
    selectTool,
    ensureEditor,
    updateLayerCounts,
    handleAutoStraighten,
    handleRotate90,
    handleCleanIntersections,
    applyMultiSliceFurnitureFilter,
    addBlankFloor,
    recordCurrentPlanInRecent,
    handleSavePNG,
    handleSaveSVG,
    handleSaveDXF,
    resumeRecentItem,
  } = ctx;

  const pages = [
    {
      group: 'Pages',
      title: 'Step 1: Load 3D Scan or JSON Plan',
      subtitle: 'Upload a .glb / .json file or resume a recent scan',
      shortcut: '1',
      keywords: 'upload glb json import home start',
      run: () => goToStep(1),
    },
    {
      group: 'Pages',
      title: 'Step 2: Confirm Orientation',
      subtitle: 'Verify the upward axis and detected floor planes in 3D',
      shortcut: '2',
      keywords: '3d axis orient rotate up floors',
      run: () => goToStep(2),
    },
    {
      group: 'Pages',
      title: 'Step 3: Edit Floor Plan',
      subtitle: 'Draw walls, doors, windows, split walls, calibrate scale, and label rooms',
      shortcut: '3',
      keywords: '2d canvas editor svg slice',
      run: () => goToStep(3),
    },
    {
      group: 'Pages',
      title: 'Step 4: Export Blueprint',
      subtitle: 'Preview sheets and export PDF, PNG, SVG, DXF, or JSON',
      shortcut: '4',
      keywords: 'pdf png svg dxf json blueprint save download',
      run: () => goToStep(4),
    },
  ];

  const actions = [
    {
      group: 'Actions',
      title: 'Open 3D Scan or JSON Plan...',
      subtitle: 'Open local file picker for .glb, .gltf, .obj, .stl, .ply, or .json',
      shortcut: 'O',
      keywords: 'browse open load file import json glb gltf obj stl ply',
      run: () => { goToStep(1); $('#file-input')?.click(); },
    },
    {
      group: 'Actions',
      title: 'Load Sample Room Scan (245 KB)',
      subtitle: 'Try the pipeline immediately with a single room scan',
      keywords: 'demo sample test room',
      run: () => loadSampleScan('samples/sample_room.glb'),
    },
    {
      group: 'Actions',
      title: 'Load Sample House Scan (560 KB)',
      subtitle: 'Try multi-room floor and room detection',
      keywords: 'demo sample test house',
      run: () => loadSampleScan('samples/sample_house.glb'),
    },
    {
      group: 'Actions',
      title: 'Open Application Settings',
      subtitle: 'Configure units, snapping, wall thickness, simplification, and defaults',
      shortcut: ',',
      keywords: 'preferences units metric imperial config simplify thickness',
      run: () => openSettings(),
    },
    {
      group: 'Actions',
      title: 'Help & Quick User Guide',
      subtitle: 'Open built-in workflow guide and shortcuts reference',
      shortcut: '?',
      keywords: 'help documentation guide hotkeys keys overlay',
      run: () => openHelpGuide(),
    },
    {
      group: 'Actions',
      title: 'Tool: Select / Wall Handles / Marquee',
      subtitle: 'Select items, drag wall endpoints, or box-select',
      shortcut: 'V',
      keywords: 'pointer cursor marquee handles editor',
      run: () => { goToStep(3); selectTool('select'); },
    },
    {
      group: 'Actions',
      title: 'Tool: Pan Canvas',
      subtitle: 'Move around the 2D blueprint canvas (or hold Space+Drag)',
      shortcut: 'H',
      keywords: 'hand drag move editor',
      run: () => { goToStep(3); selectTool('pan'); },
    },
    {
      group: 'Actions',
      title: 'Tool: Draw Wall Chain',
      subtitle: 'Draw continuous snapped wall polylines with endpoint snap',
      shortcut: 'D',
      keywords: 'wall line polyline sketch editor snap',
      run: () => { goToStep(3); selectTool('draw'); },
    },
    {
      group: 'Actions',
      title: 'Tool: Split Wall at Point',
      subtitle: 'Click any wall to split it cleanly into two segments',
      shortcut: 'X',
      keywords: 'split cut break wall trim cad editor',
      run: () => { goToStep(3); selectTool('split'); },
    },
    {
      group: 'Actions',
      title: 'Clean / Split Wall Intersections',
      subtitle: 'Automatically split all crossing walls and T-junctions for clean trimming',
      keywords: 'trim join intersect junction wall cleanup cad',
      run: () => { goToStep(3); handleCleanIntersections(); },
    },
    {
      group: 'Actions',
      title: 'Filter Furniture (Multi-Slice Consensus)',
      subtitle: 'Intersect 3 heights (0.85m / 1.3m / 1.75m) to remove tables/sofas and keep walls',
      keywords: 'furniture filter multi slice clean scan noise',
      run: () => { goToStep(3); applyMultiSliceFurnitureFilter(); },
    },
    {
      group: 'Actions',
      title: 'Tool: Place Door Symbol',
      subtitle: 'Snap an architectural door with swing arc onto a wall',
      shortcut: 'Shift+D',
      keywords: 'door swing symbol architectural editor',
      run: () => { goToStep(3); selectTool('door'); },
    },
    {
      group: 'Actions',
      title: 'Tool: Place Window Symbol',
      subtitle: 'Snap a glazed window opening onto a wall',
      shortcut: 'W',
      keywords: 'window glass symbol architectural editor',
      run: () => { goToStep(3); selectTool('window'); },
    },
    {
      group: 'Actions',
      title: 'Tool: Place Archway / Opening',
      subtitle: 'Snap an open cased archway or wall pass-through onto a wall',
      shortcut: 'A',
      keywords: 'archway opening passage wall symbol editor',
      run: () => { goToStep(3); selectTool('archway'); },
    },
    {
      group: 'Actions',
      title: 'Tool: Place Stairs',
      subtitle: 'Place a staircase flight with treads and UP direction arrow',
      shortcut: 'S',
      keywords: 'stairs staircase steps up flight symbol editor',
      run: () => { goToStep(3); selectTool('stairs'); },
    },
    {
      group: 'Actions',
      title: 'Utility: Place Electrical Outlet',
      subtitle: 'Snap a duplex receptacle marker onto a wall',
      keywords: 'outlet receptacle plug electrical power utility',
      run: () => { goToStep(3); selectTool('outlet'); },
    },
    {
      group: 'Actions',
      title: 'Utility: Place Light Switch',
      subtitle: 'Snap a light switch marker onto a wall',
      keywords: 'switch light electrical power utility',
      run: () => { goToStep(3); selectTool('switch'); },
    },
    {
      group: 'Actions',
      title: 'Utility: Place Breaker Panel',
      subtitle: 'Mark electrical breaker box location for power run planning',
      keywords: 'breaker box panel electrical service main power',
      run: () => { goToStep(3); selectTool('panel'); },
    },
    {
      group: 'Actions',
      title: 'Utility: Place Sink / Basin',
      subtitle: 'Mark kitchen or bathroom sink fixture (supports InSinkErator disposal)',
      keywords: 'sink basin vanity plumbing water fixture disposal insinkerator',
      run: () => { goToStep(3); selectTool('sink'); },
    },
    {
      group: 'Actions',
      title: 'Utility: Place Shower / Tub',
      subtitle: 'Mark shower stall or bathtub plumbing fixture along a wall',
      keywords: 'shower tub bath bathroom plumbing water fixture',
      run: () => { goToStep(3); selectTool('shower'); },
    },
    {
      group: 'Actions',
      title: 'Utility: Place Toilet',
      subtitle: 'Mark toilet plumbing fixture along a wall',
      keywords: 'toilet wc bathroom plumbing water fixture',
      run: () => { goToStep(3); selectTool('toilet'); },
    },
    {
      group: 'Actions',
      title: 'Utility: Place Water Shutoff / Stack',
      subtitle: 'Mark main water shutoff valve or plumbing stack location',
      keywords: 'water shutoff main valve stack plumbing',
      run: () => { goToStep(3); selectTool('shutoff'); },
    },
    {
      group: 'Actions',
      title: 'HVAC: Place Mini-Split AC',
      subtitle: 'Snap a wall-mounted mini-split indoor head onto a wall',
      keywords: 'hvac ac mini split ductless air conditioner wall',
      run: () => { goToStep(3); selectTool('mini_split'); },
    },
    {
      group: 'Actions',
      title: 'HVAC: Place In-Wall AC Unit',
      subtitle: 'Snap a through-wall AC sleeve unit onto a wall',
      keywords: 'hvac ac in wall through wall sleeve air conditioner',
      run: () => { goToStep(3); selectTool('wall_ac'); },
    },
    {
      group: 'Actions',
      title: 'HVAC: Place Window AC Unit',
      subtitle: 'Place a window-mounted AC unit along a wall or window',
      keywords: 'hvac ac window air conditioner',
      run: () => { goToStep(3); selectTool('window_ac'); },
    },
    {
      group: 'Actions',
      title: 'HVAC: Place Heat Pump / Outdoor Unit',
      subtitle: 'Place exterior heat pump or split condenser (ground, wall-hung, or crawlspace)',
      keywords: 'hvac heat pump condenser outdoor ground hanging wall crawlspace split',
      run: () => { goToStep(3); selectTool('heat_pump'); },
    },
    {
      group: 'Actions',
      title: 'HVAC: Auto-Detect AC Units (3D Scan)',
      subtitle: 'Scan loaded 3D mesh for wall-mounted mini-split and in-wall/window AC protrusions',
      keywords: 'hvac ac auto detect scan mini split wall window',
      run: () => { goToStep(3); ctx.handleAutoDetectACUnits?.(); },
    },
    {
      group: 'Actions',
      title: 'Tool: Measure Distance',
      subtitle: 'Add snapped dimension annotations',
      shortcut: 'M',
      keywords: 'ruler dimension length editor',
      run: () => { goToStep(3); selectTool('measure'); },
    },
    {
      group: 'Actions',
      title: 'Tool: Calibrate Scale',
      subtitle: 'Measure a known span to rescale the floor plan accurately',
      shortcut: 'C',
      keywords: 'calibrate scale resize units',
      run: () => { goToStep(3); selectTool('calibrate'); },
    },
    {
      group: 'Actions',
      title: 'Tool: Add Text Note',
      subtitle: 'Place room labels or architectural notes',
      shortcut: 'T',
      keywords: 'label room name text editor',
      run: () => { goToStep(3); selectTool('text'); },
    },
    {
      group: 'Actions',
      title: 'Tool: Erase / Marquee Erase',
      subtitle: 'Click items or drag a box to erase walls and annotations',
      shortcut: 'E',
      keywords: 'delete remove marquee brush editor',
      run: () => { goToStep(3); selectTool('erase'); },
    },
    {
      group: 'Actions',
      title: 'Toggle 3D Scan Wall Layer',
      subtitle: 'Show or hide auto-sliced 3D scan walls independently from drafted walls',
      keywords: 'layer scan toggle hide show drafted',
      run: () => {
        goToStep(3);
        const ed = ensureEditor();
        ed.setLayerVisibility('scan', !ed.layers.scan);
        updateLayerCounts();
      },
    },
    {
      group: 'Actions',
      title: 'Auto-Straighten Walls',
      subtitle: 'Align rotated scan walls to horizontal and vertical axes',
      shortcut: 'Shift+R',
      keywords: 'rotate align straighten manhattan',
      run: () => { goToStep(3); handleAutoStraighten(); },
    },
    {
      group: 'Actions',
      title: 'Rotate Plan 90° Clockwise',
      subtitle: 'Rotate the active floor plan by 90 degrees',
      shortcut: 'R',
      keywords: 'rotate turn 90 degrees',
      run: () => { goToStep(3); handleRotate90(); },
    },
    {
      group: 'Actions',
      title: 'Flip Plan Horizontally',
      subtitle: 'Mirror the active floor plan left-to-right',
      keywords: 'mirror flip horizontal',
      run: () => { goToStep(3); ensureEditor().flipPlan('x'); },
    },
    {
      group: 'Actions',
      title: 'Flip Plan Vertically',
      subtitle: 'Mirror the active floor plan top-to-bottom',
      keywords: 'mirror flip vertical',
      run: () => { goToStep(3); ensureEditor().flipPlan('y'); },
    },
    {
      group: 'Actions',
      title: 'Add New Floor Level',
      subtitle: 'Append a new floor tab for multi-story editing',
      keywords: 'floor story level multi',
      run: () => { goToStep(3); addBlankFloor(); },
    },
    {
      group: 'Actions',
      title: 'Clear Active Floor Canvas',
      subtitle: 'Clear all walls, symbols, and notes on the current floor (undoable)',
      keywords: 'clear reset empty delete canvas',
      run: () => {
        goToStep(3);
        ensureEditor().clearPlan();
        showSettingsToast($('#app-toast'), 'Canvas cleared', 'Press Ctrl+Z to undo.');
      },
    },
    {
      group: 'Actions',
      title: 'Fit Floor Plan to View',
      subtitle: 'Center and zoom the 2D plan cleanly',
      shortcut: 'F',
      keywords: 'zoom reset center view',
      run: () => { goToStep(3); ensureEditor().fitToView(); },
    },
    {
      group: 'Actions',
      title: 'Insert 4m × 3m Room Template',
      subtitle: 'Add a sample closed room to the 2D canvas',
      keywords: 'template starter room empty',
      run: () => {
        goToStep(3);
        ensureEditor().insertRoomTemplate(4, 3);
        recordCurrentPlanInRecent();
      },
    },
    {
      group: 'Actions',
      title: 'Export High-DPI PNG Blueprint',
      subtitle: 'Save the previewed blueprint sheet as a crisp PNG image',
      keywords: 'export png image screenshot quote',
      run: () => { goToStep(4); handleSavePNG(); },
    },
    {
      group: 'Actions',
      title: 'Export Vector SVG',
      subtitle: 'Save layered architectural SVG of the previewed floor',
      keywords: 'export svg vector illustrator',
      run: () => { goToStep(4); handleSaveSVG(); },
    },
    {
      group: 'Actions',
      title: 'Export AutoCAD DXF',
      subtitle: 'Save AutoCAD R12 DXF with WALLS/DOORS/WINDOWS/ROOMS layers',
      keywords: 'export dxf cad autocad',
      run: () => { goToStep(4); handleSaveDXF(); },
    },
    {
      group: 'Actions',
      title: 'Undo Last Edit',
      subtitle: 'Revert the previous change in the 2D editor',
      shortcut: 'Ctrl+Z',
      keywords: 'history revert',
      run: () => { goToStep(3); ensureEditor().undo(); },
    },
    {
      group: 'Actions',
      title: 'Redo Edit',
      subtitle: 'Re-apply the last undone change',
      shortcut: 'Ctrl+Y',
      keywords: 'history forward',
      run: () => { goToStep(3); ensureEditor().redo(); },
    },
  ];

  const recents = (state.recentItems || []).map((item) => ({
    group: 'Recent Items',
    title: item.name,
    subtitle: item.roomCount > 0
      ? `${item.floorCount > 1 ? `${item.floorCount} floors · ` : ''}${item.roomCount} ${item.roomCount === 1 ? 'room' : 'rooms'} · ${item.wallCount} walls`
      : item.sourceType === 'sample'
        ? 'Built-in sample scan'
        : 'Recent GLB scan',
    timestamp: item.timestamp,
    keywords: 'recent history resume',
    run: () => resumeRecentItem(item),
  }));

  return [...pages, ...actions, ...recents];
}
