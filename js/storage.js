/**
 * js/storage.js
 * Persistencia en localStorage, exportación e importación JSON v1
 * con merge idempotente por fechaVigencia (escalas) e id (semanas) usando updatedAt.
 */

import {
  generarIdSemana,
  parsearFechaISO,
  resolverFechaReferencia,
  resumirAdicionales
} from "./calc.js";

export const STORAGE_KEY = "sueldo_vale_pwa_v1";
export const THEME_KEY = "sueldo_vale_theme";
export const SCHEMA_VERSION = 1;

/**
 * Crea una configuración base vacía/por defecto.
 * @returns {object}
 */
export function crearConfigPorDefecto() {
  return {
    etiqueta: "Pagos semanales",
    fechaIngreso: "",
    antiguedadAnualPct: 1,
    diasColectivoDefault: 2,
    updatedAt: new Date().toISOString()
  };
}

/**
 * Crea un estado vacío válido v1.
 * @returns {object}
 */
export function crearEstadoVacio() {
  return {
    schemaVersion: SCHEMA_VERSION,
    isDemo: false,
    config: crearConfigPorDefecto(),
    escalas: [],
    semanas: []
  };
}

/**
 * Verifica si existe estado guardado en localStorage.
 * @returns {boolean}
 */
export function hasStoredData() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    return Boolean(parsed && typeof parsed === "object" && parsed.config);
  } catch (err) {
    console.error("[storage] Error al verificar localStorage:", err);
    return false;
  }
}

/**
 * Carga el estado desde localStorage. Retorna null si no hay datos.
 * @returns {object | null}
 */
export function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const normalized = validateAndNormalizePayload(parsed);
    normalized.isDemo = Boolean(parsed.isDemo);
    return normalized;
  } catch (err) {
    console.error("[storage] Error al leer estado de localStorage:", err);
    return null;
  }
}

/**
 * Guarda el estado en localStorage.
 * @param {object} state
 * @returns {boolean}
 */
export function saveState(state) {
  try {
    const payload = {
      schemaVersion: SCHEMA_VERSION,
      isDemo: Boolean(state.isDemo),
      config: state.config,
      escalas: ordenarEscalas(state.escalas || []),
      semanas: ordenarSemanas(state.semanas || [])
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch (err) {
    console.error("[storage] Error al guardar en localStorage:", err);
    return false;
  }
}

/**
 * Elimina todos los datos de la app en localStorage.
 */
export function clearState() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (err) {
    console.error("[storage] Error al limpiar localStorage:", err);
  }
}

/**
 * Ordena escalas ascendentemente por fechaVigencia.
 * @param {Array} escalas
 * @returns {Array}
 */
export function ordenarEscalas(escalas) {
  return [...escalas].sort((a, b) => a.fechaVigencia.localeCompare(b.fechaVigencia));
}

/**
 * Ordena semanas cronológicamente por fechaInicio (y fallback anio, mes, semanaNro).
 * @param {Array} semanas
 * @returns {Array}
 */
export function ordenarSemanas(semanas) {
  return [...semanas].sort((a, b) => {
    const fa = resolverFechaReferencia(a.anio, a.mes, a.fechaInicio || "");
    const fb = resolverFechaReferencia(b.anio, b.mes, b.fechaInicio || "");
    const cmpFecha = fa.localeCompare(fb);
    if (cmpFecha !== 0) return cmpFecha;
    if (a.anio !== b.anio) return a.anio - b.anio;
    if (a.mes !== b.mes) return a.mes - b.mes;
    return a.semanaNro - b.semanaNro;
  });
}

/**
 * Normaliza un timestamp ISO o retorna epoch si es inválido.
 * @param {string} ts
 * @returns {number}
 */
function parseTimestamp(ts) {
  if (typeof ts !== "string" || !ts.trim()) return 0;
  const ms = Date.parse(ts);
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * Convierte un valor a número finito no negativo (>= 0), rechazando Infinity/NaN.
 * @param {unknown} val
 * @param {number} [fallback=0]
 * @returns {number}
 */
function safeNonNegativeNumber(val, fallback = 0) {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return num;
}

/**
 * Valida y normaliza un payload JSON v1 (importación desde sync_excel.py o respaldo PWA).
 * @param {unknown} raw
 * @returns {object}
 */
export function validateAndNormalizePayload(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("El archivo JSON no tiene un formato de objeto válido.");
  }

  const version = raw.schemaVersion ?? 1;
  if (Number(version) !== SCHEMA_VERSION) {
    throw new Error(`Versión de esquema no soportada: ${version}. Se esperaba v${SCHEMA_VERSION}.`);
  }

  const rawCfg = raw.config && typeof raw.config === "object" ? raw.config : {};
  const fechaIngreso =
    typeof rawCfg.fechaIngreso === "string" && parsearFechaISO(rawCfg.fechaIngreso)
      ? rawCfg.fechaIngreso.trim()
      : "";

  const rawEtiqueta = typeof rawCfg.etiqueta === "string" ? rawCfg.etiqueta.trim() : "";
  const etiquetaNorm =
    rawEtiqueta && rawEtiqueta !== "Liquidación Laboral"
      ? rawEtiqueta.slice(0, 80)
      : "Pagos semanales";

  const config = {
    etiqueta: etiquetaNorm,
    fechaIngreso,
    antiguedadAnualPct: safeNonNegativeNumber(rawCfg.antiguedadAnualPct ?? 1, 1),
    diasColectivoDefault: safeNonNegativeNumber(rawCfg.diasColectivoDefault ?? 2, 2),
    updatedAt:
      typeof rawCfg.updatedAt === "string" && parseTimestamp(rawCfg.updatedAt) > 0
        ? rawCfg.updatedAt
        : new Date().toISOString()
  };

  const escalasMap = new Map();
  const rawEscalas = Array.isArray(raw.escalas) ? raw.escalas : [];
  for (const item of rawEscalas) {
    if (!item || typeof item !== "object") continue;
    const fv = typeof item.fechaVigencia === "string" ? item.fechaVigencia.trim() : "";
    if (!parsearFechaISO(fv)) continue;
    const basicoHora = safeNonNegativeNumber(item.basicoHora, 0);
    const colectivoUnitario = safeNonNegativeNumber(item.colectivoUnitario, 0);
    const updatedAt =
      typeof item.updatedAt === "string" && parseTimestamp(item.updatedAt) > 0
        ? item.updatedAt
        : new Date().toISOString();

    const prev = escalasMap.get(fv);
    if (!prev || parseTimestamp(updatedAt) >= parseTimestamp(prev.updatedAt)) {
      escalasMap.set(fv, {
        fechaVigencia: fv,
        basicoHora,
        colectivoUnitario,
        updatedAt
      });
    }
  }

  const semanasMap = new Map();
  const rawSemanas = Array.isArray(raw.semanas) ? raw.semanas : [];
  for (const item of rawSemanas) {
    if (!item || typeof item !== "object") continue;
    const anio = Math.trunc(Number(item.anio));
    const mes = Math.trunc(Number(item.mes));
    const semanaNroRaw = item.semanaNro ?? item.numeroSemana;
    const semanaNro = Math.trunc(Number(semanaNroRaw));
    if (!Number.isFinite(anio) || anio < 2000 || anio > 2100) continue;
    if (!Number.isFinite(mes) || mes < 1 || mes > 12) continue;
    if (!Number.isFinite(semanaNro) || semanaNro < 1 || semanaNro > 9) continue;

    const id =
      typeof item.id === "string" && /^\d{4}-\d{2}-S[1-9]$/.test(item.id.trim())
        ? item.id.trim()
        : generarIdSemana(anio, mes, semanaNro);

    const fechaInicio =
      typeof item.fechaInicio === "string" && parsearFechaISO(item.fechaInicio)
        ? item.fechaInicio.trim()
        : "";

    const fechaPago =
      typeof item.fechaPago === "string" && parsearFechaISO(item.fechaPago)
        ? item.fechaPago.trim()
        : "";

    const pagoId =
      typeof item.pagoId === "string" ? item.pagoId.trim().slice(0, 64) : "";

    const updatedAt =
      typeof item.updatedAt === "string" && parseTimestamp(item.updatedAt) > 0
        ? item.updatedAt
        : new Date().toISOString();

    const rawAdicionales = Array.isArray(item.adicionales)
      ? item.adicionales
          .filter((ad) => ad && typeof ad === "object")
          .map((ad) => ({
            concepto: typeof ad.concepto === "string" ? ad.concepto.trim().slice(0, 80) : "",
            monto: safeNonNegativeNumber(ad.monto, 0)
          }))
          .filter((ad) => ad.monto > 0)
      : [];

    const resumenAdic = resumirAdicionales(
      rawAdicionales,
      safeNonNegativeNumber(item.bono, 0),
      typeof item.bonoNota === "string" ? item.bonoNota.trim().slice(0, 120) : ""
    );

    const normalizedWeek = {
      id,
      anio,
      mes,
      semanaNro,
      fechaInicio,
      horas: safeNonNegativeNumber(item.horas, 0),
      diasColectivo: safeNonNegativeNumber(item.diasColectivo, 0),
      adicionales: resumenAdic.adicionales,
      bono: resumenAdic.bono,
      bonoNota: resumenAdic.bonoNota,
      nota: typeof item.nota === "string" ? item.nota.trim().slice(0, 200) : "",
      pagada: Boolean(item.pagada ?? item.pagado),
      fechaPago,
      pagoId,
      updatedAt
    };

    const prev = semanasMap.get(id);
    if (!prev || parseTimestamp(updatedAt) >= parseTimestamp(prev.updatedAt)) {
      semanasMap.set(id, normalizedWeek);
    }
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    isDemo: false,
    config,
    escalas: ordenarEscalas([...escalasMap.values()]),
    semanas: ordenarSemanas([...semanasMap.values()])
  };
}

/**
 * Fusiona un payload entrante con el estado actual de forma idempotente usando updatedAt.
 * @param {object | null} currentState
 * @param {object} incomingNormalized
 * @param {"merge" | "replace"} mode
 * @returns {{ state: object, stats: { escalasNuevas: number, escalasActualizadas: number, semanasNuevas: number, semanasActualizadas: number } }}
 */
export function mergeImport(currentState, incomingNormalized, mode = "merge") {
  if (mode === "replace" || !currentState) {
    return {
      state: {
        ...incomingNormalized,
        isDemo: false
      },
      stats: {
        escalasNuevas: incomingNormalized.escalas.length,
        escalasActualizadas: 0,
        semanasNuevas: incomingNormalized.semanas.length,
        semanasActualizadas: 0
      }
    };
  }

  const curCfgTs = parseTimestamp(currentState.config?.updatedAt);
  const incCfgTs = parseTimestamp(incomingNormalized.config?.updatedAt);
  const config =
    incCfgTs >= curCfgTs
      ? { ...incomingNormalized.config }
      : { ...currentState.config };

  const escalasMap = new Map();
  for (const e of currentState.escalas || []) {
    escalasMap.set(e.fechaVigencia, { ...e });
  }

  let escalasNuevas = 0;
  let escalasActualizadas = 0;
  for (const inc of incomingNormalized.escalas) {
    const cur = escalasMap.get(inc.fechaVigencia);
    if (!cur) {
      escalasMap.set(inc.fechaVigencia, { ...inc });
      escalasNuevas += 1;
    } else if (parseTimestamp(inc.updatedAt) > parseTimestamp(cur.updatedAt)) {
      escalasMap.set(inc.fechaVigencia, { ...inc });
      escalasActualizadas += 1;
    }
  }

  const semanasMap = new Map();
  for (const s of currentState.semanas || []) {
    semanasMap.set(s.id, { ...s });
  }

  let semanasNuevas = 0;
  let semanasActualizadas = 0;
  for (const inc of incomingNormalized.semanas) {
    const cur = semanasMap.get(inc.id);
    if (!cur) {
      semanasMap.set(inc.id, { ...inc });
      semanasNuevas += 1;
    } else if (parseTimestamp(inc.updatedAt) > parseTimestamp(cur.updatedAt)) {
      semanasMap.set(inc.id, { ...inc });
      semanasActualizadas += 1;
    }
  }

  return {
    state: {
      schemaVersion: SCHEMA_VERSION,
      isDemo: false,
      config,
      escalas: ordenarEscalas([...escalasMap.values()]),
      semanas: ordenarSemanas([...semanasMap.values()])
    },
    stats: {
      escalasNuevas,
      escalasActualizadas,
      semanasNuevas,
      semanasActualizadas
    }
  };
}

/**
 * Serializa el estado a JSON v1 compatible con tools/sync_excel.py.
 * @param {object} state
 * @returns {string}
 */
export function exportToJson(state) {
  const payload = {
    schemaVersion: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    config: state.config,
    escalas: ordenarEscalas(state.escalas || []),
    semanas: ordenarSemanas(state.semanas || [])
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * Agrupa semanas pagadas por cierre/pago (pagoId, o fechaPago si pagoId está vacío, o "sin-fecha").
 * Ordena los cierres del más reciente al más antiguo y sus semanas cronológicamente.
 * @param {Array} semanas
 * @returns {Array<{ key: string, pagoId: string, fechaPago: string, semanas: Array, sortFecha: string, sortId: string }>}
 */
export function agruparPagosCerrados(semanas) {
  if (!Array.isArray(semanas) || semanas.length === 0) return [];

  const grupos = new Map();
  for (const sem of semanas) {
    if (!sem || !sem.pagada) continue;
    const pagoId = typeof sem.pagoId === "string" ? sem.pagoId.trim() : "";
    const fechaPago = typeof sem.fechaPago === "string" ? sem.fechaPago.trim() : "";

    let key = "sin-fecha";
    if (pagoId) {
      key = pagoId;
    } else if (fechaPago) {
      key = `fecha:${fechaPago}`;
    }

    if (!grupos.has(key)) {
      grupos.set(key, {
        key,
        pagoId,
        fechaPago,
        semanas: []
      });
    }
    const grupo = grupos.get(key);
    grupo.semanas.push(sem);
    if (!grupo.fechaPago && fechaPago) {
      grupo.fechaPago = fechaPago;
    }
  }

  const resultado = [];
  for (const grupo of grupos.values()) {
    const semanasOrdenadas = ordenarSemanas(grupo.semanas);
    const ultimaSemana = semanasOrdenadas[semanasOrdenadas.length - 1];
    const sortFecha =
      grupo.fechaPago ||
      (ultimaSemana
        ? resolverFechaReferencia(ultimaSemana.anio, ultimaSemana.mes, ultimaSemana.fechaInicio || "")
        : "");
    const sortId = grupo.pagoId || (ultimaSemana ? String(ultimaSemana.id || "") : "");
    resultado.push({
      ...grupo,
      semanas: semanasOrdenadas,
      sortFecha,
      sortId
    });
  }

  resultado.sort((a, b) => {
    const cmpFecha = b.sortFecha.localeCompare(a.sortFecha);
    if (cmpFecha !== 0) return cmpFecha;
    const cmpId = b.sortId.localeCompare(a.sortId);
    if (cmpId !== 0) return cmpId;
    return b.key.localeCompare(a.key);
  });

  return resultado;
}

/**
 * Carga preferencia de tema ("light" | "dark" | "auto").
 * @returns {string}
 */
export function loadThemePreference() {
  try {
    return localStorage.getItem(THEME_KEY) || "auto";
  } catch {
    return "auto";
  }
}

/**
 * Guarda preferencia de tema.
 * @param {string} theme
 */
export function saveThemePreference(theme) {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch (err) {
    console.error("[storage] Error al guardar tema:", err);
  }
}
