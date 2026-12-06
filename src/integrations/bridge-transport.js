/**
 * Silent Co-Installed Inter-App Bridge Transport for Bay Scallop (`bay-scallop-api-v1`).
 *
 * Mirrors Bigfin Squid's `tripo-bridge-v1` protocol with ZERO visible UI so a co-installed
 * TuskFish or Bigfin Squid shell can actively query Bay Scallop:
 *   1) Direct Global API: `window.__BAY_SCALLOP_API__` & `window.__BAY_SCALLOP_TAKEOFF__`
 *   2) Cross-Window / Iframe JSON-RPC: `window.postMessage` (`channel: 'tripo-bridge-v1'`),
 *      guarded by strict origin allowlist
 *   3) Same-Origin Bus: `BroadcastChannel('tripofisch-building-bridge-v1')`
 *   4) Silent Outbound Hooks: `window.__TUSKFISH_HOOKS__` + `CustomEvent('tuskfish:*')`
 */

import { buildPlanData, parsePlanData } from '../plan-data-exporter.js';
import { buildTuskFishTakeoff, dispatchTuskFishHook } from './tuskfish-hooks.js';
import { getStorageDriver, setStorageDriver } from '../state/project-db.js';

export const APP_ID = 'bay-scallop';
export const API_VERSION = '1.0.0';
export const BRIDGE_CHANNEL = 'tripo-bridge-v1';
export const BROADCAST_CHANNEL_NAME = 'tripofisch-building-bridge-v1';

export const SCHEMAS = {
  API: 'bay-scallop-api-v1',
  TAKEOFF: 'tuskfish-takeoff-v1',
  PLAN: 'glb-floorplan',
};

export const DEFAULT_ALLOWED_ORIGINS = [
  'https://tuskfish.us',
  'https://www.tuskfish.us',
  'https://floorplan.11mosswood.us',
  'https://projectmanager.11mosswood.us',
  'https://floorplan.tripofisch.com',
  'https://projectmanager.tripofisch.com',
  'https://tuskfish.tripofisch.com',
  'https://tripofisch.com',
  'https://www.tripofisch.com',
];

export function isTrustedOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  if (typeof window !== 'undefined' && window.location?.origin && origin === window.location.origin) {
    return true;
  }
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) {
    return true;
  }
  const cfg = typeof window !== 'undefined' ? window.__TUSKFISH_CONFIG__ : null;
  if (origin === 'null' && cfg?.allowFileOrigin === true) {
    return true;
  }
  if (DEFAULT_ALLOWED_ORIGINS.includes(origin)) return true;
  if (/^https:\/\/[a-z0-9-]+\.tripofisch\.com$/i.test(origin)) return true;
  if (Array.isArray(cfg?.allowedOrigins)) {
    return cfg.allowedOrigins.includes(origin);
  }
  return false;
}

export function createBayScallopApi({
  getFloors = () => [],
  getProjectName = () => 'Floor Plan',
  getUnits = () => 'imperial',
  getMetadata = () => ({}),
  setMetadata = null,
  onImportPlan = null,
  onNavigateStep = null,
  postBroadcast = null,
} = {}) {
  const capabilities = [
    'scallop.takeoff-v1',
    'scallop.glb-floorplan-export',
    'scallop.glb-floorplan-import',
    'scallop.rooms-summary',
    'scallop.metadata-sync',
    'scallop.push-to-bigfin-squid',
  ];

  const ping = () => ({
    ok: true,
    app: APP_ID,
    apiVersion: API_VERSION,
    schema: SCHEMAS.API,
    capabilities,
    timestamp: new Date().toISOString(),
  });

  const getTakeoff = (opts = {}) => {
    const floors = getFloors() || [];
    const takeoff = buildTuskFishTakeoff({
      projectName: opts.projectName || getProjectName() || 'Floor Plan',
      floors,
      units: opts.units || getUnits() || 'imperial',
      metadata: { ...(getMetadata() || {}), ...(opts.metadata || {}) },
    });
    if (typeof window !== 'undefined') {
      window.__BAY_SCALLOP_TAKEOFF__ = takeoff;
    }
    return takeoff;
  };

  const getPlanData = (opts = {}) => {
    const floors = getFloors() || [];
    return buildPlanData({
      projectName: opts.projectName || getProjectName() || 'Floor Plan',
      floors,
      metadata: getMetadata() || {},
      precomputedRooms: true,
    });
  };

  const getRooms = () => {
    const takeoff = getTakeoff();
    return {
      projectName: takeoff.projectName,
      units: takeoff.units,
      floorCount: takeoff.floorCount,
      roomCount: takeoff.roomCount,
      rooms: takeoff.rooms,
    };
  };

  const getCapabilities = () => {
    const floors = getFloors() || [];
    return {
      app: APP_ID,
      apiVersion: API_VERSION,
      schema: SCHEMAS.API,
      schemas: SCHEMAS,
      capabilities,
      hasActivePlan: floors.length > 0,
      floorCount: floors.length,
    };
  };

  const importPlanData = async (planInput) => {
    const parsed = parsePlanData(planInput);
    if (typeof onImportPlan === 'function') {
      await onImportPlan(parsed);
    }
    const takeoff = getTakeoff();
    dispatchTuskFishHook('takeoff-ready', { takeoff });
    return {
      imported: true,
      projectName: parsed.projectName,
      floorCount: parsed.floors.length,
      takeoff,
    };
  };

  const updateMetadata = (patch = {}) => {
    if (typeof setMetadata === 'function') {
      setMetadata(patch);
    }
    return { projectName: getProjectName(), ...(getMetadata() || {}) };
  };

  const navigate = (stepNum) => {
    if (typeof onNavigateStep === 'function') {
      onNavigateStep(stepNum);
      return { navigated: true, step: stepNum };
    }
    return { navigated: false, step: stepNum };
  };

  const sendTakeoffToSquid = (options = {}) => {
    const takeoff = getTakeoff();
    dispatchTuskFishHook('takeoff-ready', { takeoff, target: 'bigfin-squid', options });
    if (typeof postBroadcast === 'function') {
      const id = `scallop-push-${Date.now()}`;
      postBroadcast({
        channel: BRIDGE_CHANNEL,
        source: APP_ID,
        target: 'bigfin-squid',
        id,
        method: 'scallop.importTakeoff',
        params: [takeoff, options],
      });
      return { sent: true, id, takeoff };
    }
    return { sent: false, takeoff };
  };

  const api = {
    app: APP_ID,
    apiVersion: API_VERSION,
    schema: SCHEMAS.API,
    ping,
    getCapabilities,
    getTakeoff,
    getPlanData,
    getRooms,
    getMetadata: () => ({ projectName: getProjectName(), ...(getMetadata() || {}) }),
    setMetadata: updateMetadata,
    importPlanData,
    navigate,
    sendTakeoffToSquid,
    getStorageKind: () => getStorageDriver().kind || 'custom',
    setStorageDriver: (driver) => {
      const active = setStorageDriver(driver);
      return { kind: active.kind || 'custom' };
    },
  };

  const ALLOWED_METHODS = new Set([
    'ping',
    'getCapabilities',
    'getTakeoff',
    'getPlanData',
    'getRooms',
    'getMetadata',
    'setMetadata',
    'importPlanData',
    'navigate',
    'sendTakeoffToSquid',
    'getStorageKind',
  ]);

  api.invoke = async (method, params) => {
    if (typeof method !== 'string' || !ALLOWED_METHODS.has(method.trim())) {
      throw new Error(`Unknown Bay Scallop API method: "${method}"`);
    }
    const fn = api[method.trim()];
    if (Array.isArray(params)) return fn(...params);
    if (params !== undefined) return fn(params);
    return fn();
  };

  return api;
}

export function mountBayScallopBridge(options = {}) {
  let bc = null;
  const postBroadcast = (msg) => {
    if (bc) {
      try {
        bc.postMessage(msg);
      } catch (_) {}
    }
  };

  const api = createBayScallopApi({ ...options, postBroadcast });

  if (typeof window === 'undefined') {
    return { api, unmount: () => {} };
  }

  window.__BAY_SCALLOP_API__ = api;

  const handlePostMessage = async (event) => {
    const msg = event?.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.channel !== BRIDGE_CHANNEL) return;
    if (msg.target && msg.target !== APP_ID && msg.target !== '*') return;
    if (msg.type === 'response' || msg.source === APP_ID) return;
    if (!isTrustedOrigin(event.origin)) return;

    const replyTarget = event.source;
    const replyOrigin = event.origin && event.origin !== 'null' ? event.origin : '*';
    const reply = (payload) => {
      if (replyTarget && typeof replyTarget.postMessage === 'function') {
        try {
          replyTarget.postMessage(
            {
              channel: BRIDGE_CHANNEL,
              type: 'response',
              source: APP_ID,
              apiVersion: API_VERSION,
              id: msg.id ?? null,
              ...payload,
            },
            replyOrigin
          );
        } catch (_) {}
      }
    };

    if (msg.type === 'ping' || msg.method === 'ping') {
      reply({ ok: true, result: api.ping() });
      return;
    }
    if (typeof msg.method !== 'string') return;

    try {
      const result = await api.invoke(msg.method, msg.params);
      reply({ ok: true, result });
    } catch (err) {
      reply({ ok: false, error: err?.message || String(err) });
    }
  };

  window.addEventListener('message', handlePostMessage);

  if (typeof BroadcastChannel !== 'undefined') {
    try {
      bc = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      bc.onmessage = async (event) => {
        const msg = event?.data;
        if (!msg || typeof msg !== 'object') return;
        if (msg.channel !== BRIDGE_CHANNEL || msg.source === APP_ID) return;
        if (msg.type === 'response') return;
        if (msg.target && msg.target !== APP_ID && msg.target !== '*') return;

        if (msg.type === 'ping' || msg.method === 'ping') {
          postBroadcast({
            channel: BRIDGE_CHANNEL,
            type: 'response',
            source: APP_ID,
            target: msg.source || '*',
            apiVersion: API_VERSION,
            id: msg.id ?? null,
            ok: true,
            result: api.ping(),
          });
          return;
        }

        if (typeof msg.method === 'string') {
          try {
            const result = await api.invoke(msg.method, msg.params);
            postBroadcast({
              channel: BRIDGE_CHANNEL,
              type: 'response',
              source: APP_ID,
              target: msg.source || '*',
              apiVersion: API_VERSION,
              id: msg.id ?? null,
              ok: true,
              result,
            });
          } catch (err) {
            postBroadcast({
              channel: BRIDGE_CHANNEL,
              type: 'response',
              source: APP_ID,
              target: msg.source || '*',
              apiVersion: API_VERSION,
              id: msg.id ?? null,
              ok: false,
              error: err?.message || String(err),
            });
          }
        }
      };
    } catch (_) {
      bc = null;
    }
  }

  dispatchTuskFishHook('scallop-ready', { ping: api.ping() });
  postBroadcast({
    channel: BRIDGE_CHANNEL,
    type: 'event',
    source: APP_ID,
    event: 'scallop-ready',
    detail: api.ping(),
  });

  const unmount = () => {
    window.removeEventListener('message', handlePostMessage);
    if (bc) {
      try {
        bc.close();
      } catch (_) {}
      bc = null;
    }
    if (window.__BAY_SCALLOP_API__ === api) {
      delete window.__BAY_SCALLOP_API__;
    }
  };

  return { api, unmount };
}
