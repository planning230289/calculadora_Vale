/**
 * js/github-sync.js
 * Sincronización automática bidireccional contra un archivo JSON en un repositorio privado de GitHub.
 * La configuración y el token se almacenan únicamente en localStorage (nunca en el JSON exportado).
 */

import {
  SCHEMA_VERSION,
  mergeImport,
  ordenarEscalas,
  ordenarSemanas,
  validateAndNormalizePayload
} from "./storage.js";

export const GH_SYNC_STORAGE_KEY = "sueldo_vale_gh_sync_v1";

/**
 * Configuración por defecto para GitHub Sync.
 * @returns {{ owner: string, repo: string, branch: string, path: string, token: string, lastSyncAt: string, pendingPush: boolean }}
 */
export function defaultGitHubSyncConfig() {
  return {
    owner: "planning230289",
    repo: "vale-datos",
    branch: "main",
    path: "sueldo-valeria-sync.json",
    token: "",
    lastSyncAt: "",
    pendingPush: false
  };
}

/**
 * Carga la configuración de GitHub Sync desde localStorage.
 * @returns {{ owner: string, repo: string, branch: string, path: string, token: string, lastSyncAt: string, pendingPush: boolean }}
 */
export function loadGitHubSyncConfig() {
  const def = defaultGitHubSyncConfig();
  if (typeof localStorage === "undefined") return def;
  try {
    const raw = localStorage.getItem(GH_SYNC_STORAGE_KEY);
    if (!raw) return def;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return def;
    return {
      owner: typeof parsed.owner === "string" && parsed.owner.trim() ? parsed.owner.trim() : def.owner,
      repo: typeof parsed.repo === "string" && parsed.repo.trim() ? parsed.repo.trim() : def.repo,
      branch: typeof parsed.branch === "string" && parsed.branch.trim() ? parsed.branch.trim() : def.branch,
      path: typeof parsed.path === "string" && parsed.path.trim() ? parsed.path.trim() : def.path,
      token: typeof parsed.token === "string" ? parsed.token.trim() : "",
      lastSyncAt: typeof parsed.lastSyncAt === "string" ? parsed.lastSyncAt : "",
      pendingPush: Boolean(parsed.pendingPush)
    };
  } catch (err) {
    console.error("[github-sync] Error al leer configuración:", err);
    return def;
  }
}

/**
 * Guarda la configuración de GitHub Sync en localStorage.
 * @param {object} cfg
 * @returns {boolean}
 */
export function saveGitHubSyncConfig(cfg) {
  if (typeof localStorage === "undefined") return false;
  try {
    const def = defaultGitHubSyncConfig();
    const clean = {
      owner: typeof cfg?.owner === "string" && cfg.owner.trim() ? cfg.owner.trim() : def.owner,
      repo: typeof cfg?.repo === "string" && cfg.repo.trim() ? cfg.repo.trim() : def.repo,
      branch: typeof cfg?.branch === "string" && cfg.branch.trim() ? cfg.branch.trim() : def.branch,
      path: typeof cfg?.path === "string" && cfg.path.trim() ? cfg.path.trim() : def.path,
      token: typeof cfg?.token === "string" ? cfg.token.trim() : "",
      lastSyncAt: typeof cfg?.lastSyncAt === "string" ? cfg.lastSyncAt : "",
      pendingPush: Boolean(cfg?.pendingPush)
    };
    localStorage.setItem(GH_SYNC_STORAGE_KEY, JSON.stringify(clean));
    return true;
  } catch (err) {
    console.error("[github-sync] Error al guardar configuración:", err);
    return false;
  }
}

/**
 * Elimina el token local y limpia el estado de sincronización pendiente.
 */
export function disconnectGitHubSync() {
  const current = loadGitHubSyncConfig();
  saveGitHubSyncConfig({
    ...current,
    token: "",
    lastSyncAt: "",
    pendingPush: false
  });
}

/**
 * Verifica si hay credenciales mínimas configuradas para sincronizar.
 * @param {object} [cfg]
 * @returns {boolean}
 */
export function isGitHubSyncConfigured(cfg = loadGitHubSyncConfig()) {
  return Boolean(cfg && cfg.owner?.trim() && cfg.repo?.trim() && cfg.token?.trim());
}

/**
 * Codifica una cadena UTF-8 a Base64 de forma segura (soporta tildes, ñ, °, emojis).
 * @param {string} str
 * @returns {string}
 */
export function encodeUtf8Base64(str) {
  const bytes = new TextEncoder().encode(String(str));
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Decodifica una cadena Base64 a texto UTF-8 puro.
 * @param {string} b64
 * @returns {string}
 */
export function decodeUtf8Base64(b64) {
  const cleaned = String(b64).replace(/\s+/g, "");
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/**
 * Construye el payload limpio para subir a GitHub (sin isDemo ni credenciales).
 * @param {object} state
 * @returns {object}
 */
export function buildCleanSyncPayload(state) {
  return {
    schemaVersion: SCHEMA_VERSION,
    config: state?.config || {},
    escalas: ordenarEscalas(state?.escalas || []),
    semanas: ordenarSemanas(state?.semanas || [])
  };
}

function encodeRepoPath(path) {
  return String(path)
    .split("/")
    .filter(Boolean)
    .map(encodeURIComponent)
    .join("/");
}

function buildGitHubHeaders(token) {
  return {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    Authorization: `Bearer ${String(token).trim()}`
  };
}

function createGitHubAuthError(status) {
  const message =
    status === 401
      ? "Token inválido, incompleto o vencido (401). Revisá que esté completo y no haya expirado."
      : "El token no tiene permisos Contents (Read & write) en ese repositorio (403).";
  const err = new Error(message);
  err.status = status;
  return err;
}

/**
 * Obtiene y valida el archivo JSON remoto desde GitHub Contents API.
 * @param {object} cfg
 * @param {typeof fetch} [fetchImpl=fetch]
 * @returns {Promise<{ exists: boolean, sha: string | null, payload: object | null }>}
 */
export async function fetchRemoteJson(cfg, fetchImpl = fetch) {
  const owner = encodeURIComponent(cfg.owner.trim());
  const repo = encodeURIComponent(cfg.repo.trim());
  const branch = encodeURIComponent((cfg.branch || "main").trim());
  const path = encodeRepoPath(cfg.path || "sueldo-valeria-sync.json");
  const url = `https://api.github.com/repos/${owner}/${repo}/contents/${path}?ref=${branch}`;

  const resp = await fetchImpl(url, {
    method: "GET",
    headers: buildGitHubHeaders(cfg.token),
    cache: "no-store"
  });

  if (resp.status === 404) {
    return { exists: false, sha: null, payload: null };
  }

  if (resp.status === 401 || resp.status === 403) {
    throw createGitHubAuthError(resp.status);
  }

  if (!resp.ok) {
    const err = new Error(`Error de GitHub (${resp.status}) al leer el archivo remoto.`);
    err.status = resp.status;
    throw err;
  }

  const data = await resp.json();
  if (!data || typeof data.content !== "string" || !data.content.trim()) {
    throw new Error("El archivo remoto en GitHub está vacío o no tiene contenido legible.");
  }

  let parsed;
  try {
    const decoded = decodeUtf8Base64(data.content);
    parsed = JSON.parse(decoded);
  } catch {
    throw new Error("El archivo remoto en GitHub no es un JSON UTF-8 válido.");
  }

  const payload = validateAndNormalizePayload(parsed);
  return {
    exists: true,
    sha: data.sha || null,
    payload
  };
}

/**
 * Sube el payload limpio al repositorio privado de GitHub.
 * Bloquea el envío si state.isDemo === true.
 * @param {object} cfg
 * @param {object} state
 * @param {string | null} sha
 * @param {typeof fetch} [fetchImpl=fetch]
 * @returns {Promise<object>}
 */
export async function pushRemoteJson(cfg, state, sha, fetchImpl = fetch) {
  if (state?.isDemo === true) {
    throw new Error("Protección activa: no se sincronizan datos de Modo Demo hacia GitHub.");
  }

  const owner = encodeURIComponent(cfg.owner.trim());
  const repo = encodeURIComponent(cfg.repo.trim());
  const branch = (cfg.branch || "main").trim();
  const path = encodeRepoPath(cfg.path || "sueldo-valeria-sync.json");
  const url = `https://api.github.com/repos/${owner}/${repo}/contents/${path}`;

  const cleanPayload = buildCleanSyncPayload(state);
  const body = {
    message: "sync: actualizar liquidacion",
    content: encodeUtf8Base64(JSON.stringify(cleanPayload, null, 2)),
    branch,
    ...(sha ? { sha } : {})
  };

  const resp = await fetchImpl(url, {
    method: "PUT",
    headers: {
      ...buildGitHubHeaders(cfg.token),
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body),
    cache: "no-store"
  });

  if (resp.status === 401 || resp.status === 403) {
    throw createGitHubAuthError(resp.status);
  }

  if (resp.status === 409) {
    const err = new Error("Conflicto de edición concurrente (409) en GitHub.");
    err.status = 409;
    throw err;
  }

  if (!resp.ok) {
    const err = new Error(`Error de GitHub (${resp.status}) al guardar el archivo remoto.`);
    err.status = resp.status;
    throw err;
  }

  return resp.json();
}

function payloadsEqual(a, b) {
  return JSON.stringify(buildCleanSyncPayload(a)) === JSON.stringify(buildCleanSyncPayload(b));
}

/**
 * Sincroniza bidireccionalmente el estado local con GitHub (pull + merge + push si corresponde).
 * Maneja reintentos ante 409 Conflict y marca pendingPush si hay error de red/offline.
 * @param {object | null} localState
 * @param {object} [options]
 * @returns {Promise<{ state: object | null, synced: boolean, pushed: boolean, changedLocal?: boolean, lastSyncAt?: string, offline?: boolean, skippedDemo?: boolean, notConfigured?: boolean, error?: string }>}
 */
export async function syncWithGitHub(
  localState,
  {
    pushIfChanged = true,
    maxRetries = 2,
    configOverride = null,
    fetchImpl = fetch,
    persistConfig = true
  } = {}
) {
  if (localState?.isDemo === true) {
    return { state: localState, synced: false, pushed: false, skippedDemo: true };
  }

  const cfg = configOverride || loadGitHubSyncConfig();
  if (!isGitHubSyncConfigured(cfg)) {
    return { state: localState, synced: false, pushed: false, notConfigured: true };
  }

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const remote = await fetchRemoteJson(cfg, fetchImpl);

      let mergedState = null;
      if (remote.exists) {
        if (localState) {
          mergedState = mergeImport(localState, remote.payload, "merge").state;
        } else {
          mergedState = { ...remote.payload, isDemo: false };
        }
      } else if (localState) {
        mergedState = validateAndNormalizePayload(buildCleanSyncPayload(localState));
      }

      const changedLocal = Boolean(
        mergedState && (!localState || !payloadsEqual(localState, mergedState))
      );

      let pushed = false;
      if (mergedState) {
        const needsPush =
          !remote.exists ||
          (pushIfChanged && (!payloadsEqual(mergedState, remote.payload) || Boolean(cfg.pendingPush)));

        if (needsPush) {
          await pushRemoteJson(cfg, mergedState, remote.sha, fetchImpl);
          pushed = true;
        }
      }

      const lastSyncAt = new Date().toISOString();
      if (persistConfig) {
        saveGitHubSyncConfig({
          ...cfg,
          lastSyncAt,
          pendingPush: false
        });
      }

      return {
        state: mergedState,
        synced: true,
        pushed,
        changedLocal,
        lastSyncAt
      };
    } catch (err) {
      if (err?.status === 409 && attempt < maxRetries) {
        continue;
      }

      const isOffline =
        err instanceof TypeError ||
        (typeof navigator !== "undefined" && navigator.onLine === false);

      if (isOffline) {
        if (persistConfig) {
          saveGitHubSyncConfig({
            ...cfg,
            pendingPush: true
          });
        }
        return {
          state: localState,
          synced: false,
          pushed: false,
          offline: true,
          error: err?.message || "Sin conexión"
        };
      }

      throw err;
    }
  }

  return { state: localState, synced: false, pushed: false };
}
