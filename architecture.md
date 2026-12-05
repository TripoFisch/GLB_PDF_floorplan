# Architectural Specification — Bay Scallop FloorPlan Extractor

This document specifies the software architecture, module structure, core geometric/3D algorithms, TuskFish integration hooks, and testing architecture of the FloorPlan Extractor application.

---

## System Architecture

The application is a 100% client-side 4-step wizard (`Load` → `Orient` → `Edit` → `Export`) designed both as a standalone architectural blueprint extractor and as an entry-point takeoff tool feeding **TuskFish** quoting and contractor-matching workflows.

```mermaid
flowchart TD
    A["index.html & src/main.js"] --> S1["src/steps/load-step.js"]
    A --> S2["src/steps/orient-step.js"]
    A --> S3["src/steps/edit-step.js"]
    A --> S4["src/steps/export-step.js"]

    S1 --> L["GLBLoader (src/glb-loader.js)"]
    S1 --> IDB["IndexedDB Store (src/state/project-db.js)"]
    S2 --> V3["Viewport3D On-Demand (src/viewport-3d.js)"]
    S2 --> D1["detectUpDirection & detectFloors"]
    S2 --> W["MeshWorkerClient (src/workers/mesh-worker-client.js)"]
    S3 --> W
    S3 --> ED["FloorPlanEditor (src/floor-plan-editor.js)"]
    ED --> DOC["PlanDocument CoW History (src/editor/plan-document.js)"]
    ED --> REN["SvgRenderer Dirty Layers (src/editor/svg-renderer.js)"]
    S4 --> EXP["PDF / SVG / DXF / PNG / JSON Exporters"]
    S4 --> TF["TuskFish Hooks (src/integrations/tuskfish-hooks.js)"]
```

---

## File and Module Structure

- **Orchestrator & Shared State**:
  - `src/main.js`: Slim wizard coordinator managing step lifecycle, Viewport3D pause/resume, settings propagation, and modal controllers.
  - `src/state/app-state.js`: Shared runtime state and floor snapshot serialization.
  - `src/state/store.js`: `localStorage` preferences (`scallop_settings_v1`) and recent metadata (`scallop_recent_items_v1`).
  - `src/state/project-db.js`: IndexedDB full-resolution snapshot store & crash-safe autosave (`bay_scallop_projects_v1`), removing the 3,000-wall `localStorage` limit.
- **Step Controllers (`src/steps/`)**:
  - `load-step.js`: Multi-format 3D & JSON file loading, autosave recovery banner, and recent project hydration from IndexedDB.
  - `orient-step.js`: Lazy `Viewport3D` lifecycle, area-weighted up/floor detection, and background Web Worker mesh sync.
  - `edit-step.js`: CAD toolbar, Floor Tabs, deferred-room-detection slice scrubbing, Multi-Slice Furniture Filter, Wall Split/Trim, and Scale Calibration.
  - `export-step.js`: Debounced live multi-page blueprint preview, cached room reuse, custom title-block logo upload, multi-floor DXF/PDF/SVG/PNG/JSON export, and TuskFish Estimate handoff.
- **2D CAD Editor (`src/editor/` & `src/floor-plan-editor.js`)**:
  - `plan-document.js`: Pure data model, copy-on-write per-layer Undo/Redo history, cached bounds, unified transforms, `splitWallAt`, and `cleanWallIntersections`.
  - `svg-renderer.js`: Dirty-flagged layer rendering, single-rect SVG `<pattern>` grid, optional architectural wall thickness, $O(1)$ drag updates, and live length+angle HUD.
  - `floor-plan-editor.js`: Interactive tool facade using targeted `d3-selection`, `d3-zoom`, and `d3-transition` packages (replacing the full `d3` umbrella bundle).
- **3D & Web Worker Pipeline**:
  - `glb-loader.js`: Direct typed-array inline matrix extraction (`.glb`, `.gltf`, `.obj`, `.stl`, `.ply`) without dead vertex-normal computation.
  - `viewport-3d.js`: On-demand WebGL rendering with `setActive()` pause/resume.
  - `up-detector.js` & `floor-detector.js`: Area-weighted normal voting and streaming integer-bin height histograms.
  - `cross-section.js`: `MeshBVH`-accelerated single-height slicing + `extractMultiSliceCrossSection` consensus furniture filter.
  - `src/workers/mesh-worker.js` & `mesh-worker-client.js`: Off-main-thread slicing & room detection with seamless Node/fallback execution.
- **Shared Pure Utilities (`src/utils/`)**:
  - `geometry-primitives.js`, `geometry-graph.js`, `geometry-snapping.js` (re-exported via `geometry.js`): Spatial-grid $O(N+K)$ `splitSegmentsAtIntersections`, numeric-keyed `mergeNearbyPoints` & planar half-edge `segmentsToPolygons`, iterative loop-invariant `douglasPeucker`, single-pass trig-free `computeDominantWallAngle`, and concave-safe `polygonInteriorPoint`.
  - `symbol-geometry.js`: Single source of truth for door, window, archway, and stairs geometry across editor, preview, SVG, DXF, and PDF.
  - `file-save.js`: Unified File System Access API + anchor download fallback.
  - `blueprint-layout.js`, `histogram.js`, `units.js`, `model-formats.js`.
- **TuskFish Integration (`src/integrations/tuskfish-hooks.js`)**:
  - `buildTuskFishTakeoff`: Computes room-by-room floor area, perimeter, gross wall area, opening deductions, and net paintable wall surface.
  - `dispatchTuskFishHook`: Dispatches `tuskfish:estimate` / `tuskfish:contractor-match` CustomEvents and optional `window.__TUSKFISH_HOOKS__` callbacks.
