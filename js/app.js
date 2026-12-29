/**
 * js/app.js
 * Controlador principal de UI, eventos y renderizado seguro (sin XSS).
 */

import {
  calcularAguinaldoSAC,
  calcularTotalMensual,
  generarIdSemana,
  liquidarSemana,
  parsearFechaISO,
  recalcularNumeracionSemanas,
  redondearMultiplo100,
  resolverFechaReferencia,
  resumirAdicionales
} from "./calc.js";
import {
  agruparPagosCerrados,
  clearState,
  crearEstadoVacio,
  exportToJson,
  loadState,
  loadThemePreference,
  mergeImport,
  ordenarEscalas,
  saveState,
  saveThemePreference,
  validateAndNormalizePayload
} from "./storage.js";
import { crearDatosDemo } from "./demo.js";
import {
  formatEditableNumber,
  formatInputCurrency,
  parseFormattedNumber
} from "./format.js";
import { generateReceiptPngBlob } from "./receipt-image.js";
import {
  disconnectGitHubSync,
  isGitHubSyncConfigured,
  loadGitHubSyncConfig,
  saveGitHubSyncConfig,
  syncWithGitHub
} from "./github-sync.js";

const MESES = [
  "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"
];

let appState = null;
let activeTab = "liquidar";
let toastTimer = null;
let escalaOficialCache = null;
let currentWaReceiptData = null;
let currentWaImageUrl = null;
let ghSyncTimer = null;
let isGhSyncing = false;
let editingWeekId = null;
let pendingWaPeriodoSelect = "";

const $ = (id) => document.getElementById(id);

function formatARS(valor) {
  const num = Number(valor) || 0;
  return "$ " + num.toLocaleString("es-AR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

function bindCurrencyInput(inputEl, { allowEmptyZero = false, onInput = null } = {}) {
  if (!inputEl) return;
  inputEl.addEventListener("focus", () => {
    if (inputEl.value.trim() !== "") {
      const num = parseFormattedNumber(inputEl.value);
      inputEl.value = formatEditableNumber(num, allowEmptyZero);
      inputEl.select();
    }
  });
  inputEl.addEventListener("blur", () => {
    if (inputEl.value.trim() === "") {
      inputEl.value = "";
      return;
    }
    const num = parseFormattedNumber(inputEl.value);
    inputEl.value = formatInputCurrency(num, allowEmptyZero);
  });
  if (typeof onInput === "function") {
    inputEl.addEventListener("input", onInput);
  }
}

function formatFechaCorta(fechaISO, fallback = "-") {
  const p = parsearFechaISO(fechaISO);
  if (!p) return fallback;
  return `${String(p.dia).padStart(2, "0")}/${String(p.mes).padStart(2, "0")}`;
}

function sumarDiasISO(fechaISO, dias) {
  const p = parsearFechaISO(fechaISO);
  if (!p) return "";
  const dt = new Date(Date.UTC(p.anio, p.mes - 1, p.dia + dias));
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function hoyISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function formatSyncDateTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${dd}/${mm} ${hh}:${min}`;
}

function updateSyncStatusUI(errorMsg = "") {
  const cfg = loadGitHubSyncConfig();
  const configured = isGitHubSyncConfigured(cfg);
  const pill = $("hero-sync-status");
  const box = $("gh-sync-status");
  const btnDisconnect = $("btn-gh-disconnect");

  if (btnDisconnect) {
    btnDisconnect.classList.toggle("hidden", !configured);
  }

  if (pill) {
    if (!configured || appState?.isDemo) {
      pill.classList.add("hidden");
      pill.textContent = "";
    } else if (isGhSyncing) {
      pill.textContent = "Sincronizando...";
      pill.classList.remove("hidden");
    } else if (cfg.pendingPush) {
      pill.textContent = "Pendiente offline";
      pill.classList.remove("hidden");
    } else {
      pill.classList.add("hidden");
      pill.textContent = "";
    }
  }

  if (box) {
    box.classList.remove("is-ok", "is-pending");
    if (errorMsg) {
      box.classList.add("is-pending");
      box.textContent = `Error: ${errorMsg}`;
    } else if (!configured) {
      box.textContent = "No conectado";
    } else if (isGhSyncing) {
      box.textContent = "Sincronizando con GitHub...";
    } else if (cfg.pendingPush) {
      box.classList.add("is-pending");
      box.textContent = "Conectado · Cambios pendientes por falta de conexión";
    } else if (cfg.lastSyncAt) {
      box.classList.add("is-ok");
      box.textContent = `Conectado (${cfg.owner}/${cfg.repo}) · Última sync: ${formatSyncDateTime(cfg.lastSyncAt)}`;
    } else {
      box.classList.add("is-ok");
      box.textContent = `Conectado (${cfg.owner}/${cfg.repo})`;
    }
  }
}

async function runAutoGitHubSync({ silent = true, pushIfChanged = true } = {}) {
  if (!appState || appState.isDemo || !isGitHubSyncConfigured()) {
    updateSyncStatusUI();
    return null;
  }
  if (isGhSyncing) return null;

  isGhSyncing = true;
  updateSyncStatusUI();

  try {
    const result = await syncWithGitHub(appState, { pushIfChanged });
    isGhSyncing = false;

    if (result.offline) {
      updateSyncStatusUI();
      if (!silent) showToast("Sin conexión: cambios guardados para sincronizar luego");
      return result;
    }

    if (result.synced && result.state) {
      if (result.changedLocal) {
        appState = result.state;
        saveState(appState);
        showWelcomeOrApp();
        if (silent) {
          showToast("Datos sincronizados desde GitHub");
        }
      }
      if (!silent) {
        showToast(result.pushed ? "Sincronización completa (datos actualizados)" : "Todo al día con GitHub");
      }
    }
    updateSyncStatusUI();
    return result;
  } catch (err) {
    isGhSyncing = false;
    console.error("[github-sync] Error de sincronización:", err);
    updateSyncStatusUI(err?.message || "Error al sincronizar");
    showToast(err?.message || "Error al sincronizar con GitHub");
    return null;
  }
}

function scheduleAutoGitHubSync() {
  if (!appState || appState.isDemo || !isGitHubSyncConfigured()) return;
  if (ghSyncTimer) clearTimeout(ghSyncTimer);
  ghSyncTimer = setTimeout(() => {
    runAutoGitHubSync({ silent: true, pushIfChanged: true });
  }, 800);
}

function showToast(mensaje) {
  const toast = $("toast");
  toast.textContent = mensaje;
  toast.classList.remove("hidden");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.add("hidden");
  }, 2600);
}

function applyTheme(pref) {
  const root = document.documentElement;
  if (pref === "light" || pref === "dark") {
    root.setAttribute("data-theme", pref);
  } else {
    root.removeAttribute("data-theme");
  }
  const btn = $("btn-theme-toggle");
  if (btn) {
    const labels = { auto: "Tema: Auto", light: "Tema: Claro", dark: "Tema: Oscuro" };
    btn.textContent = labels[pref] || "Tema";
  }
}

function cycleTheme() {
  const current = loadThemePreference();
  const next = current === "auto" ? "dark" : current === "dark" ? "light" : "auto";
  saveThemePreference(next);
  applyTheme(next);
}

function populateMesSelect(selectEl, includeAllOption = false) {
  selectEl.textContent = "";
  if (includeAllOption) {
    const optAll = document.createElement("option");
    optAll.value = "all";
    optAll.textContent = "Todos los meses";
    selectEl.appendChild(optAll);
  }
  MESES.forEach((nombre, idx) => {
    const opt = document.createElement("option");
    opt.value = String(idx + 1);
    opt.textContent = nombre;
    selectEl.appendChild(opt);
  });
}

function registerServiceWorker() {
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch((err) => {
        console.warn("[sw] No se pudo registrar el Service Worker:", err);
      });
    });
  }
}

async function prefillWelcomeFromUpacp() {
  const hint = $("setup-upacp-hint");
  try {
    const oficial = await fetchEscalaOficial();
    escalaOficialCache = oficial;
    const vigInput = $("setup-vigencia");
    const basInput = $("setup-basico");
    let prefilled = false;
    if (vigInput && !vigInput.value) {
      vigInput.value = oficial.fechaVigencia;
      prefilled = true;
    }
    if (basInput && !basInput.value) {
      basInput.value = formatInputCurrency(oficial.basicoRedondeado);
      prefilled = true;
    }
    if (prefilled && hint) {
      hint.textContent =
        `Traído de UPACP: ${formatARS(oficial.basicoOriginal)} \u2192 redondeado a ${formatARS(oficial.basicoRedondeado)}` +
        (oficial.resolucion ? ` (${oficial.resolucion})` : "");
      hint.classList.remove("hidden");
    }
  } catch {
    if (hint) hint.classList.add("hidden");
  }
}

function showWelcomeOrApp() {
  const welcome = $("view-welcome");
  const nav = $("bottom-nav");
  const demoBanner = $("demo-banner");

  if (!appState) {
    welcome.classList.remove("hidden");
    nav.classList.add("hidden");
    demoBanner.classList.add("hidden");
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
    $("header-etiqueta").textContent = "Pagos semanales";
    $("header-subtitulo").textContent = "Configuración inicial";
    prefillWelcomeFromUpacp();
    return;
  }

  welcome.classList.add("hidden");
  nav.classList.remove("hidden");
  demoBanner.classList.toggle("hidden", !appState.isDemo);

  $("header-etiqueta").textContent = appState.config.etiqueta || "Pagos semanales";
  $("header-subtitulo").textContent = appState.config.fechaIngreso
    ? `Ingreso: ${appState.config.fechaIngreso} · Cierres por pago`
    : "Carga semanal · Cierres por pago";

  switchTab(activeTab);
}

function switchTab(tabName) {
  activeTab = tabName;
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.classList.toggle("hidden", panel.id !== `tab-${tabName}`);
  });
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  });

  if (tabName === "liquidar") renderLiquidar();
  if (tabName === "whatsapp") renderWhatsApp();
  if (tabName === "historial") renderHistorial();
  if (tabName === "ajustes") renderAjustes();
}

function createAdicionalRow(concepto = "", monto = 0) {
  const row = document.createElement("div");
  row.className = "adicional-row";

  const conceptoInput = document.createElement("input");
  conceptoInput.type = "text";
  conceptoInput.className = "adicional-concepto";
  conceptoInput.maxLength = 80;
  conceptoInput.placeholder = "Concepto (ej: Premio, Viático)";
  conceptoInput.value = concepto || "";

  const montoWrap = document.createElement("div");
  montoWrap.className = "input-with-prefix adicional-monto-wrap";

  const prefix = document.createElement("span");
  prefix.className = "input-prefix";
  prefix.setAttribute("aria-hidden", "true");
  prefix.textContent = "$";

  const montoInput = document.createElement("input");
  montoInput.type = "text";
  montoInput.inputMode = "decimal";
  montoInput.className = "adicional-monto";
  montoInput.placeholder = "0,00";
  if (monto > 0) {
    montoInput.value = formatInputCurrency(monto, true);
  }

  montoWrap.appendChild(prefix);
  montoWrap.appendChild(montoInput);

  const btnRemove = document.createElement("button");
  btnRemove.type = "button";
  btnRemove.className = "btn btn-danger btn-sm btn-remove-adicional";
  btnRemove.setAttribute("aria-label", "Quitar adicional");
  btnRemove.textContent = "\u00D7";

  conceptoInput.addEventListener("input", updateLiveBreakdownAndHero);
  bindCurrencyInput(montoInput, { allowEmptyZero: true, onInput: updateLiveBreakdownAndHero });
  btnRemove.addEventListener("click", () => {
    row.remove();
    updateLiveBreakdownAndHero();
  });

  row.appendChild(conceptoInput);
  row.appendChild(montoWrap);
  row.appendChild(btnRemove);
  return row;
}

function getAdicionalesFromForm() {
  const list = $("liq-adicionales-list");
  if (!list) return [];
  const items = [];
  for (const row of list.querySelectorAll(".adicional-row")) {
    const concepto = row.querySelector(".adicional-concepto")?.value.trim() || "";
    const monto = parseFormattedNumber(row.querySelector(".adicional-monto")?.value || "");
    if (monto > 0) {
      items.push({ concepto, monto });
    }
  }
  return items;
}

function setAdicionalesInForm(adicionales = [], bonoFallback = 0, bonoNotaFallback = "") {
  const list = $("liq-adicionales-list");
  if (!list) return;
  list.textContent = "";
  if (Array.isArray(adicionales) && adicionales.length > 0) {
    for (const item of adicionales) {
      if (Number(item?.monto) > 0) {
        list.appendChild(createAdicionalRow(item.concepto || "", Number(item.monto)));
      }
    }
  } else if (Number(bonoFallback) > 0) {
    list.appendChild(createAdicionalRow(bonoNotaFallback || "Bono", Number(bonoFallback)));
  }
}

function calcularPeriodoProyectado(fechaCierre) {
  const parsed = parsearFechaISO(fechaCierre);
  if (!parsed || !appState) return null;

  if (editingWeekId) {
    const simuladas = appState.semanas.map((s) =>
      s.id === editingWeekId ? { ...s, fechaInicio: fechaCierre, _editTarget: true } : s
    );
    const recalc = recalcularNumeracionSemanas(simuladas);
    const target = recalc.find((s) => s._editTarget);
    if (target) {
      return { anio: target.anio, mes: target.mes, semanaNro: target.semanaNro };
    }
  }

  const existente = appState.semanas.find((s) => s.fechaInicio === fechaCierre);
  if (existente) {
    return { anio: existente.anio, mes: existente.mes, semanaNro: existente.semanaNro };
  }

  const simuladas = [
    ...appState.semanas,
    { id: "__draft__", anio: parsed.anio, mes: parsed.mes, semanaNro: 99, fechaInicio: fechaCierre }
  ];
  const recalc = recalcularNumeracionSemanas(simuladas);
  const target = recalc.find((s) => s.fechaInicio === fechaCierre);
  return target
    ? { anio: target.anio, mes: target.mes, semanaNro: target.semanaNro }
    : { anio: parsed.anio, mes: parsed.mes, semanaNro: 1 };
}

function updateModoBannerAndBadge() {
  if (!appState) return;
  const fechaCierre = $("liq-fecha-cierre")?.value || "";
  const badge = $("liq-periodo-badge");
  const banner = $("liq-modo-banner");
  const bannerText = $("liq-modo-banner-text");
  const btnCancel = $("btn-cancelar-edicion");
  const btnGuardar = $("btn-guardar-semana");

  const periodo = calcularPeriodoProyectado(fechaCierre);
  if (badge) {
    badge.textContent = periodo
      ? `${MESES[periodo.mes - 1]} ${periodo.anio} \u00B7 Semana ${periodo.semanaNro}`
      : "-";
  }

  if (!banner || !bannerText || !btnCancel || !btnGuardar) return;

  banner.classList.remove("is-sum", "is-edit");
  if (editingWeekId) {
    banner.classList.remove("hidden");
    banner.classList.add("is-edit");
    btnCancel.classList.remove("hidden");
    bannerText.textContent = `Modo edición (${editingWeekId}): al guardar se reemplazará esta semana.`;
    btnGuardar.textContent = "Actualizar semana";
    return;
  }

  const existing = fechaCierre
    ? appState.semanas.find((s) => s.fechaInicio === fechaCierre)
    : null;
  if (existing) {
    banner.classList.remove("hidden");
    banner.classList.add("is-sum");
    btnCancel.classList.add("hidden");
    bannerText.textContent =
      `Ya hay ${existing.horas} hs \u00B7 ${existing.diasColectivo} col. \u00B7 ${formatARS(existing.bono || 0)} en esta fecha. Lo que ingreses se sumará.`;
    btnGuardar.textContent = "Sumar a esta semana";
    return;
  }

  banner.classList.add("hidden");
  btnCancel.classList.add("hidden");
  bannerText.textContent = "";
  btnGuardar.textContent = "Guardar semana";
}

function prepararProximaSemana() {
  if (!appState) return;
  editingWeekId = null;
  let targetFecha = hoyISO();

  const conFecha = appState.semanas.filter((s) => s.fechaInicio && parsearFechaISO(s.fechaInicio));
  if (conFecha.length > 0) {
    const ultima = conFecha[conFecha.length - 1];
    const siguiente = sumarDiasISO(ultima.fechaInicio, 7);
    if (siguiente) targetFecha = siguiente;
  }

  $("liq-fecha-cierre").value = targetFecha;
  $("liq-horas").value = "";
  const yaExiste = appState.semanas.some((s) => s.fechaInicio === targetFecha);
  $("liq-colectivos").value = yaExiste ? "" : String(appState.config.diasColectivoDefault ?? 2);
  setAdicionalesInForm([]);
  updateLiveBreakdownAndHero();
}

function onFechaCierreChange() {
  if (!appState) return;
  if (!editingWeekId) {
    const fechaCierre = $("liq-fecha-cierre").value;
    const existing = fechaCierre
      ? appState.semanas.find((s) => s.fechaInicio === fechaCierre)
      : null;
    if (existing) {
      $("liq-horas").value = "";
      $("liq-colectivos").value = "";
      setAdicionalesInForm([]);
    } else if ($("liq-colectivos").value === "") {
      $("liq-colectivos").value = String(appState.config.diasColectivoDefault ?? 2);
    }
  }
  updateLiveBreakdownAndHero();
}

function enterEditMode(sem) {
  if (!sem) return;
  editingWeekId = sem.id;
  $("liq-fecha-cierre").value = sem.fechaInicio || resolverFechaReferencia(sem.anio, sem.mes, "");
  $("liq-horas").value = String(sem.horas ?? 0);
  $("liq-colectivos").value = String(sem.diasColectivo ?? 0);
  setAdicionalesInForm(sem.adicionales, sem.bono, sem.bonoNota);
  updateLiveBreakdownAndHero();
}

function cancelEditMode() {
  prepararProximaSemana();
  showToast("Edición cancelada");
}

function getFormSemanaDraft() {
  const fechaCierre = $("liq-fecha-cierre").value || "";
  const periodo = calcularPeriodoProyectado(fechaCierre);
  const parsed = parsearFechaISO(fechaCierre);
  const anio = periodo?.anio || parsed?.anio || new Date().getFullYear();
  const mes = periodo?.mes || parsed?.mes || new Date().getMonth() + 1;
  const semanaNro = periodo?.semanaNro || 1;
  const horas = Math.max(0, Number($("liq-horas").value) || 0);
  const diasColectivo = Math.max(0, Number($("liq-colectivos").value) || 0);
  const adicionales = getAdicionalesFromForm();
  const resumenAdic = resumirAdicionales(adicionales);
  const id = generarIdSemana(anio, mes, semanaNro);

  const existing = editingWeekId
    ? appState?.semanas?.find((s) => s.id === editingWeekId)
    : null;

  return {
    id,
    anio,
    mes,
    semanaNro,
    fechaInicio: fechaCierre,
    horas,
    diasColectivo,
    adicionales: resumenAdic.adicionales,
    bono: resumenAdic.bono,
    bonoNota: resumenAdic.bonoNota,
    nota: existing?.nota || "",
    pagada: existing ? Boolean(existing.pagada) : false,
    fechaPago: existing?.fechaPago || ""
  };
}

function updateLiveBreakdownAndHero() {
  if (!appState) return;
  updateModoBannerAndBadge();
  const draft = getFormSemanaDraft();
  const calc = liquidarSemana(draft, appState.config, appState.escalas);

  const alerta = $("liq-alerta-escala");
  if (!calc.escalaVigente) {
    alerta.textContent = "No hay escala salarial vigente para esta fecha. Agregá una en Ajustes.";
    alerta.classList.remove("hidden");
  } else {
    alerta.classList.add("hidden");
  }

  $("bd-escala").textContent = calc.escalaVigente
    ? `Desde ${calc.escalaVigente.fechaVigencia}`
    : "Sin escala";
  $("bd-basico").textContent = formatARS(calc.basicoHora);
  $("bd-antiguedad").textContent = `${calc.aniosAntiguedad} años (${calc.antiguedadPct}%)`;
  $("bd-valor-hora").textContent = formatARS(calc.valorHoraTotal);
  $("bd-subtotal-horas").textContent = `${formatARS(calc.subtotalHoras)} (${calc.horas} hs)`;
  $("bd-colectivos").textContent = `${formatARS(calc.totalColectivos)} (${calc.diasColectivo} viajes x ${formatARS(calc.colectivoUnitario)})`;

  const bonoRow = $("bd-bono-row");
  if (calc.bono > 0) {
    bonoRow.classList.remove("hidden");
    $("bd-bono-label").textContent = calc.bonoNota
      ? `Bono (${calc.bonoNota})`
      : "Bono extraordinario";
    $("bd-bono").textContent = formatARS(calc.bono);
  } else {
    bonoRow.classList.add("hidden");
  }

  $("bd-total-semana").textContent = formatARS(calc.totalSemana);

  // Calcular TODO lo pendiente (pagada === false) sin cortar por mes calendario
  const pendientes = appState.semanas.filter((s) => !s.pagada);
  let sumaPendiente = 0;
  let subtotalSemanasSinBonos = 0;
  let totalHorasAcum = 0;
  let subtotalHorasAcum = 0;
  let totalColectivosAcum = 0;
  let subtotalColectivosAcum = 0;
  let totalBonosAcum = 0;
  const bonosConceptos = [];

  const listEl = $("pendientes-list");
  listEl.textContent = "";

  const bonosSection = $("pendientes-bonos-section");
  const bonosListEl = $("pendientes-bonos-list");
  bonosListEl.textContent = "";

  const openWeekForEdit = (sem) => {
    enterEditMode(sem);
    $("liq-horas").focus();
  };

  if (pendientes.length === 0) {
    const pEmpty = document.createElement("p");
    pEmpty.className = "muted";
    pEmpty.style.margin = "0";
    pEmpty.textContent = "No hay semanas pendientes de pago.";
    listEl.appendChild(pEmpty);
  } else {
    for (const sem of pendientes) {
      const res = liquidarSemana(sem, appState.config, appState.escalas);
      const totalSemanaSinBono = Number((res.totalSemana - res.bono).toFixed(2));
      sumaPendiente += res.totalSemana;
      subtotalSemanasSinBonos += totalSemanaSinBono;
      totalHorasAcum += res.horas;
      subtotalHorasAcum += res.subtotalHoras;
      totalColectivosAcum += res.diasColectivo;
      subtotalColectivosAcum += res.totalColectivos;
      totalBonosAcum += res.bono;

      const fechaLabel = sem.fechaInicio
        ? formatFechaCorta(sem.fechaInicio)
        : `${String(sem.mes).padStart(2, "0")}/S${sem.semanaNro}`;

      const card = document.createElement("button");
      card.type = "button";
      card.className = "pendiente-card";
      card.title = "Tocá para editar esta semana";
      card.addEventListener("click", () => openWeekForEdit(sem));

      const header = document.createElement("div");
      header.className = "pendiente-card-header";

      const title = document.createElement("span");
      title.className = "pendiente-card-title";
      title.textContent = `${fechaLabel} · Semana ${sem.semanaNro}`;

      const total = document.createElement("span");
      total.className = "pendiente-card-total";
      total.textContent = formatARS(totalSemanaSinBono);

      header.appendChild(title);
      header.appendChild(total);

      const lines = document.createElement("div");
      lines.className = "pendiente-card-lines";

      const lineHoras = document.createElement("p");
      lineHoras.className = "pendiente-card-line";
      lineHoras.textContent =
        `Básico (${formatARS(res.basicoHora)}) + Antig. (${res.antiguedadPct}% · ${res.aniosAntiguedad} años) = ` +
        `${formatARS(res.valorHoraTotal)}/h × ${res.horas} hs = ${formatARS(res.subtotalHoras)}`;
      lines.appendChild(lineHoras);

      const lineCol = document.createElement("p");
      lineCol.className = "pendiente-card-line";
      lineCol.textContent =
        `${res.diasColectivo} col. × ${formatARS(res.colectivoUnitario)} = ${formatARS(res.totalColectivos)}`;
      lines.appendChild(lineCol);

      card.appendChild(header);
      card.appendChild(lines);
      listEl.appendChild(card);

      if (res.bono > 0) {
        if (res.bonoNota) bonosConceptos.push(res.bonoNota);
        const bonoCard = document.createElement("button");
        bonoCard.type = "button";
        bonoCard.className = "pendiente-card pendiente-bono-card";
        bonoCard.title = "Tocá para editar esta semana";
        bonoCard.addEventListener("click", () => openWeekForEdit(sem));

        const bonoHeader = document.createElement("div");
        bonoHeader.className = "pendiente-card-header";

        const bonoTitle = document.createElement("span");
        bonoTitle.className = "pendiente-card-title";
        bonoTitle.textContent = `${fechaLabel} · Semana ${sem.semanaNro} · ${res.bonoNota || "Bono extraordinario"}`;

        const bonoAmount = document.createElement("span");
        bonoAmount.className = "pendiente-bono-amount";
        bonoAmount.textContent = formatARS(res.bono);

        bonoHeader.appendChild(bonoTitle);
        bonoHeader.appendChild(bonoAmount);
        bonoCard.appendChild(bonoHeader);
        bonosListEl.appendChild(bonoCard);
      }
    }
  }

  bonosSection.classList.toggle("hidden", totalBonosAcum <= 0);

  const totalRedondeado = calcularTotalMensual(sumaPendiente);

  let rangoTxt = "0 semanas pendientes";
  if (pendientes.length > 0) {
    const primera = pendientes[0];
    const ultima = pendientes[pendientes.length - 1];
    const f1 = primera.fechaInicio ? formatFechaCorta(primera.fechaInicio) : primera.id;
    const f2 = ultima.fechaInicio ? formatFechaCorta(ultima.fechaInicio) : ultima.id;
    rangoTxt = pendientes.length === 1
      ? `1 semana (${f1})`
      : `${pendientes.length} semanas (${f1} al ${f2})`;
  }

  $("hero-mes-label").textContent = "Total Pendiente de Pago";
  $("hero-total-mensual").textContent = formatARS(totalRedondeado);
  $("hero-semanas-count").textContent = rangoTxt;

  $("pendientes-horas-label").textContent = `Total Horas (${totalHorasAcum} hs)`;
  $("pendientes-total-horas").textContent = formatARS(subtotalHorasAcum);
  $("pendientes-col-label").textContent = `Total Colectivos (${totalColectivosAcum} col.)`;
  $("pendientes-total-col").textContent = formatARS(subtotalColectivosAcum);
  $("pendientes-subtotal-semanas").textContent = formatARS(subtotalSemanasSinBonos);

  const bonosRow = $("pendientes-bonos-row");
  if (totalBonosAcum > 0) {
    bonosRow.classList.remove("hidden");
    const uniqueConceptos = [...new Set(bonosConceptos)];
    $("pendientes-bonos-label").textContent = uniqueConceptos.length > 0 ? uniqueConceptos.join(", ") : "Bono";
    $("pendientes-total-bonos").textContent = formatARS(totalBonosAcum);
  } else {
    bonosRow.classList.add("hidden");
  }

  $("pendientes-total-redondeado").textContent = formatARS(totalRedondeado);

  const badge = $("hero-mes-badge");
  const btnCerrar = $("btn-cerrar-pago");
  badge.classList.remove("badge-paid", "badge-pending");
  if (pendientes.length === 0) {
    badge.classList.add("badge-paid");
    badge.textContent = "Al día";
    btnCerrar.classList.add("hidden");
  } else {
    badge.classList.add("badge-pending");
    badge.textContent = "Pendiente de pago";
    btnCerrar.classList.remove("hidden");
  }
}

function renderLiquidar() {
  updateLiveBreakdownAndHero();
}

function generarPagoId() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  const base = `pago-${y}${m}${day}-${hh}${mm}${ss}`;

  const existentes = new Set(
    (appState?.semanas || []).map((s) => s.pagoId).filter(Boolean)
  );
  if (!existentes.has(base)) return base;
  let seq = 2;
  while (existentes.has(`${base}-${seq}`)) {
    seq += 1;
  }
  return `${base}-${seq}`;
}

function getSemanasPendientesIncluidasHasta(hastaId) {
  if (!appState) return [];
  const pendientes = appState.semanas.filter((s) => !s.pagada);
  if (pendientes.length === 0) return [];
  const idx = pendientes.findIndex((s) => s.id === hastaId);
  const corte = idx >= 0 ? idx : pendientes.length - 1;
  return pendientes.slice(0, corte + 1);
}

function actualizarResumenModalCerrar() {
  if (!appState) return;
  const select = $("cerrar-hasta-semana");
  const incluidas = getSemanasPendientesIncluidasHasta(select.value);
  const listaEl = $("modal-cerrar-lista");
  listaEl.textContent = "";

  let suma = 0;
  for (const s of incluidas) {
    const calc = liquidarSemana(s, appState.config, appState.escalas);
    suma += calc.totalSemana;
    const item = document.createElement("div");
    item.className = "modal-semana-item";
    const fechaTxt = s.fechaInicio ? formatFechaCorta(s.fechaInicio) : `Sem ${s.semanaNro}`;
    const label = document.createElement("span");
    label.textContent = `${fechaTxt} (S${s.semanaNro} · ${MESES[s.mes - 1]})`;
    const monto = document.createElement("strong");
    monto.textContent = formatARS(calc.totalSemana);
    item.appendChild(label);
    item.appendChild(monto);
    listaEl.appendChild(item);
  }

  const totalRed = calcularTotalMensual(suma);
  $("modal-cerrar-count").textContent = `${incluidas.length} ${incluidas.length === 1 ? "semana" : "semanas"}`;
  $("modal-cerrar-total").textContent = formatARS(totalRed);
}

function abrirModalCerrarPago() {
  if (!appState) return;
  const pendientes = appState.semanas.filter((s) => !s.pagada);
  if (pendientes.length === 0) return;

  const select = $("cerrar-hasta-semana");
  select.textContent = "";
  for (const s of pendientes) {
    const calc = liquidarSemana(s, appState.config, appState.escalas);
    const fechaTxt = s.fechaInicio ? formatFechaCorta(s.fechaInicio) : `Sem ${s.semanaNro}`;
    const opt = document.createElement("option");
    opt.value = s.id;
    opt.textContent = `${fechaTxt} (S${s.semanaNro} · ${MESES[s.mes - 1]} ${s.anio}) — ${formatARS(calc.totalSemana)}`;
    select.appendChild(opt);
  }
  select.value = pendientes[pendientes.length - 1].id;
  actualizarResumenModalCerrar();
  $("modal-cerrar-pago").classList.remove("hidden");
  select.focus();
}

function cerrarModalCerrarPago() {
  $("modal-cerrar-pago").classList.add("hidden");
}

function confirmarCerrarPago() {
  if (!appState) return;
  const hastaId = $("cerrar-hasta-semana").value;
  const incluidas = getSemanasPendientesIncluidasHasta(hastaId);
  if (incluidas.length === 0) {
    cerrarModalCerrarPago();
    return;
  }

  const incluidasIds = new Set(incluidas.map((s) => s.id));
  const now = new Date().toISOString();
  const fechaPago = hoyISO();
  const pagoId = generarPagoId();

  appState.semanas = appState.semanas.map((s) => {
    if (!s.pagada && incluidasIds.has(s.id)) {
      return { ...s, pagada: true, fechaPago, pagoId, updatedAt: now };
    }
    return s;
  });

  saveState(appState);
  prepararProximaSemana();
  scheduleAutoGitHubSync();
  cerrarModalCerrarPago();
  showToast(`Pago cerrado (${incluidas.length} ${incluidas.length === 1 ? "semana marcada" : "semanas marcadas"} como pagadas)`);

  $("wa-modo").value = "pago";
  pendingWaPeriodoSelect = pagoId;
  switchTab("whatsapp");
}

function saveSemana() {
  if (!appState) return;
  const fechaCierre = $("liq-fecha-cierre").value.trim();
  if (!parsearFechaISO(fechaCierre)) {
    showToast("Ingresá una fecha de cierre válida");
    return;
  }

  const horasInput = Math.max(0, Number($("liq-horas").value) || 0);
  const colInput = Math.max(0, Number($("liq-colectivos").value) || 0);
  const adicionalesInput = getAdicionalesFromForm();
  const tieneAdicional = adicionalesInput.some((a) => a.monto > 0);

  if (horasInput <= 0 && colInput <= 0 && !tieneAdicional) {
    showToast("Ingresá horas, colectivos o algún adicional");
    return;
  }

  const now = new Date().toISOString();
  const draft = getFormSemanaDraft();

  if (editingWeekId) {
    const idx = appState.semanas.findIndex((s) => s.id === editingWeekId);
    const record = { ...draft, updatedAt: now };
    if (idx >= 0) {
      appState.semanas[idx] = record;
    } else {
      appState.semanas.push(record);
    }
    appState.semanas = recalcularNumeracionSemanas(appState.semanas);
    editingWeekId = null;
    saveState(appState);
    prepararProximaSemana();
    scheduleAutoGitHubSync();
    showToast("Semana actualizada correctamente");
    return;
  }

  const existingIdx = appState.semanas.findIndex((s) => s.fechaInicio === fechaCierre);
  if (existingIdx >= 0) {
    const prev = appState.semanas[existingIdx];
    const prevAdicionales =
      Array.isArray(prev.adicionales) && prev.adicionales.length > 0
        ? prev.adicionales.map((a) => ({ concepto: a.concepto || "", monto: Number(a.monto) || 0 }))
        : Number(prev.bono) > 0
          ? [{ concepto: prev.bonoNota || "Bono previo", monto: Number(prev.bono) }]
          : [];

    const combinedAdicionales = [...prevAdicionales, ...draft.adicionales];
    const combinedResumen = resumirAdicionales(combinedAdicionales);

    appState.semanas[existingIdx] = {
      ...prev,
      horas: Number(((Number(prev.horas) || 0) + horasInput).toFixed(4)),
      diasColectivo: Number(((Number(prev.diasColectivo) || 0) + colInput).toFixed(4)),
      adicionales: combinedResumen.adicionales,
      bono: combinedResumen.bono,
      bonoNota: combinedResumen.bonoNota,
      updatedAt: now
    };
    appState.semanas = recalcularNumeracionSemanas(appState.semanas);
    saveState(appState);
    prepararProximaSemana();
    scheduleAutoGitHubSync();
    showToast("Valores sumados a la semana");
    return;
  }

  appState.semanas.push({ ...draft, updatedAt: now });
  appState.semanas = recalcularNumeracionSemanas(appState.semanas);
  saveState(appState);
  prepararProximaSemana();
  scheduleAutoGitHubSync();
  showToast("Semana guardada correctamente");
}

function buildReceiptData(titulo, subtitulo, semanasList) {
  let totalHoras = 0;
  let subtotalHoras = 0;
  let totalColectivos = 0;
  let subtotalColectivos = 0;
  let subtotalSemanas = 0;
  let totalBonos = 0;
  let sumaExacta = 0;
  const filas = [];
  const bonos = [];
  const bonosConceptos = [];

  for (const s of semanasList) {
    const calc = liquidarSemana(s, appState.config, appState.escalas);
    const totalSinBono = Number((calc.totalSemana - calc.bono).toFixed(2));
    const fechaLabel = s.fechaInicio ? formatFechaCorta(s.fechaInicio) : `S${s.semanaNro}`;

    totalHoras += calc.horas;
    subtotalHoras += calc.subtotalHoras;
    totalColectivos += calc.diasColectivo;
    subtotalColectivos += calc.totalColectivos;
    subtotalSemanas += totalSinBono;
    totalBonos += calc.bono;
    sumaExacta += calc.totalSemana;

    filas.push({
      fecha: fechaLabel,
      basicoHora: calc.basicoHora,
      antiguedadMonto: Number((calc.valorHoraTotal - calc.basicoHora).toFixed(2)),
      antiguedadPct: calc.antiguedadPct,
      valorHora: calc.valorHoraTotal,
      horas: calc.horas,
      subtotalHoras: calc.subtotalHoras,
      colectivos: calc.diasColectivo,
      subtotalCol: calc.totalColectivos,
      totalSinBono
    });

    if (calc.bono > 0) {
      if (calc.bonoNota) bonosConceptos.push(calc.bonoNota);
      bonos.push({
        fecha: fechaLabel,
        motivo: calc.bonoNota || "Bono extraordinario",
        monto: calc.bono
      });
    }
  }

  const uniqueConceptos = [...new Set(bonosConceptos)];

  return {
    titulo,
    subtitulo,
    filas,
    bonos,
    resumen: {
      totalHoras,
      subtotalHoras,
      totalColectivos,
      subtotalColectivos,
      subtotalSemanas,
      totalBonos,
      conceptoBonos: uniqueConceptos.length > 0 ? uniqueConceptos.join(", ") : "Bono",
      sumaExacta,
      totalRedondeado: calcularTotalMensual(sumaExacta)
    }
  };
}

async function updateWaImagePreview() {
  const wrap = $("wa-image-preview-wrap");
  const img = $("wa-image-preview");
  const btnShare = $("btn-share-wa");
  const btnDownload = $("btn-download-wa-img");

  if (!currentWaReceiptData) {
    if (currentWaImageUrl) {
      URL.revokeObjectURL(currentWaImageUrl);
      currentWaImageUrl = null;
    }
    img.removeAttribute("src");
    wrap.classList.add("hidden");
    btnShare.disabled = true;
    btnDownload.disabled = true;
    return;
  }

  btnShare.disabled = false;
  btnDownload.disabled = false;

  try {
    const blob = await generateReceiptPngBlob(currentWaReceiptData);
    if (currentWaImageUrl) {
      URL.revokeObjectURL(currentWaImageUrl);
    }
    currentWaImageUrl = URL.createObjectURL(blob);
    img.src = currentWaImageUrl;
    wrap.classList.remove("hidden");
  } catch (err) {
    console.error("[whatsapp] Error al generar vista previa PNG:", err);
    wrap.classList.add("hidden");
  }
}

function calcularTotalGrupoSemanas(semanasList) {
  let suma = 0;
  for (const s of semanasList) {
    suma += liquidarSemana(s, appState.config, appState.escalas).totalSemana;
  }
  return calcularTotalMensual(suma);
}

function renderComprobanteSemanas(semanasList, { saludo, fechaPago = "", totalLabel = "Total a pagar", subtituloPrefijo = "Detalle de pagos" }) {
  let suma = 0;
  const bonosDetalle = [];
  const detalle = semanasList.map((s) => {
    const calc = liquidarSemana(s, appState.config, appState.escalas);
    const totalSinBono = Number((calc.totalSemana - calc.bono).toFixed(2));
    suma += calc.totalSemana;
    const fechaTxt = s.fechaInicio ? formatFechaCorta(s.fechaInicio) : `Sem ${s.semanaNro}`;
    if (calc.bono > 0) {
      const motivo = calc.bonoNota || "Bono extraordinario";
      bonosDetalle.push(`- ${fechaTxt}: ${formatARS(calc.bono)} (${motivo.toUpperCase()})`);
    }
    return `- ${fechaTxt}: ${calc.horas} hs + ${calc.diasColectivo} col. = ${formatARS(totalSinBono)}`;
  });

  const primera = semanasList[0];
  const ultima = semanasList[semanasList.length - 1];
  const f1 = primera.fechaInicio ? formatFechaCorta(primera.fechaInicio) : primera.id;
  const f2 = ultima.fechaInicio ? formatFechaCorta(ultima.fechaInicio) : ultima.id;
  const rango = semanasList.length === 1 ? f1 : `${f1} al ${f2}`;
  const totalRedondeado = calcularTotalMensual(suma);

  const lineas = [
    saludo,
    fechaPago ? `Fecha de pago: ${formatFechaCorta(fechaPago)}` : null,
    `Periodo: (${rango})`,
    ...detalle,
    ...bonosDetalle,
    "",
    `*${totalLabel} : ${formatARS(totalRedondeado)}*`
  ].filter((line) => line !== null);

  $("wa-preview").textContent = lineas.join("\n");
  const subtitulo = fechaPago
    ? `${subtituloPrefijo} · Pago ${formatFechaCorta(fechaPago)} (${rango})`
    : `${subtituloPrefijo} (${rango})`;
  currentWaReceiptData = buildReceiptData(
    appState.config.etiqueta || "Pagos semanales",
    subtitulo,
    semanasList
  );
  updateWaImagePreview();
}

function renderWhatsApp() {
  if (!appState) return;
  const modo = $("wa-modo").value;
  const periodoSelect = $("wa-periodo");
  const periodoGroup = $("wa-periodo-group");
  const prevVal = periodoSelect.value;
  periodoSelect.textContent = "";

  if (modo === "pendiente") {
    periodoGroup.classList.add("hidden");
    const pendientes = appState.semanas.filter((s) => !s.pagada);
    if (pendientes.length === 0) {
      $("wa-preview").textContent = "No hay semanas pendientes de pago.";
      currentWaReceiptData = null;
      updateWaImagePreview();
      return;
    }
    renderComprobanteSemanas(pendientes, {
      saludo: "Buenas, paso el detalle de pago:",
      totalLabel: "Total a pagar",
      subtituloPrefijo: "Detalle de pagos"
    });
    return;
  }

  periodoGroup.classList.remove("hidden");

  if (modo === "semanal") {
    const semanasDesc = [...appState.semanas].reverse();
    if (semanasDesc.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "Sin semanas cargadas";
      periodoSelect.appendChild(opt);
      $("wa-preview").textContent = "Todavía no hay semanas guardadas para generar un comprobante.";
      currentWaReceiptData = null;
      updateWaImagePreview();
      return;
    }
    for (const s of semanasDesc) {
      const opt = document.createElement("option");
      opt.value = s.id;
      opt.textContent = `${s.id} (${MESES[s.mes - 1]} ${s.anio} - Sem ${s.semanaNro})`;
      periodoSelect.appendChild(opt);
    }
    if (prevVal && semanasDesc.some((s) => s.id === prevVal)) {
      periodoSelect.value = prevVal;
    }
    const sel = appState.semanas.find((s) => s.id === periodoSelect.value) || semanasDesc[0];
    const calc = liquidarSemana(sel, appState.config, appState.escalas);
    const lineas = [
      `*${appState.config.etiqueta}*`,
      `Detalle semanal - ${MESES[sel.mes - 1]} ${sel.anio} (Semana ${sel.semanaNro})`,
      sel.fechaInicio ? `Inicio: ${sel.fechaInicio}` : null,
      `Horas: ${calc.horas} hs x ${formatARS(calc.valorHoraTotal)} = ${formatARS(calc.subtotalHoras)}`,
      `Colectivo: ${calc.diasColectivo} viaje(s) x ${formatARS(calc.colectivoUnitario)} = ${formatARS(calc.totalColectivos)}`,
      calc.bono > 0
        ? `Bono${calc.bonoNota ? ` (${calc.bonoNota})` : ""}: ${formatARS(calc.bono)}`
        : null,
      sel.nota ? `Nota: ${sel.nota}` : null,
      `*Total Semana: ${formatARS(calc.totalSemana)}*`,
      `Estado: ${sel.pagada ? "Pagada" : "Pendiente"}`
    ].filter(Boolean);
    $("wa-preview").textContent = lineas.join("\n");
    currentWaReceiptData = buildReceiptData(
      appState.config.etiqueta || "Pagos semanales",
      `Detalle semanal · ${MESES[sel.mes - 1]} ${sel.anio} (Sem ${sel.semanaNro})`,
      [sel]
    );
    updateWaImagePreview();
  } else {
    const pagos = agruparPagosCerrados(appState.semanas);
    if (pagos.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "Sin cierres realizados";
      periodoSelect.appendChild(opt);
      $("wa-preview").textContent = "Todavía no hay cierres de pago registrados.";
      currentWaReceiptData = null;
      updateWaImagePreview();
      return;
    }
    for (const p of pagos) {
      const totalPago = calcularTotalGrupoSemanas(p.semanas);
      const fechaTxt = p.fechaPago ? formatFechaCorta(p.fechaPago) : "Sin fecha";
      const opt = document.createElement("option");
      opt.value = p.key;
      opt.textContent = `${fechaTxt} · ${p.semanas.length} sem. · ${formatARS(totalPago)}`;
      periodoSelect.appendChild(opt);
    }
    if (pendingWaPeriodoSelect && pagos.some((p) => p.key === pendingWaPeriodoSelect)) {
      periodoSelect.value = pendingWaPeriodoSelect;
      pendingWaPeriodoSelect = "";
    } else if (prevVal && pagos.some((p) => p.key === prevVal)) {
      periodoSelect.value = prevVal;
    }
    const chosenKey = periodoSelect.value || pagos[0].key;
    const pagoSel = pagos.find((p) => p.key === chosenKey) || pagos[0];
    renderComprobanteSemanas(pagoSel.semanas, {
      saludo: "Buenas, paso el detalle de pago:",
      fechaPago: pagoSel.fechaPago,
      totalLabel: "Total pagado",
      subtituloPrefijo: "Comprobante de pago"
    });
  }
}

function downloadBlobAsFile(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

async function copyTextToClipboard(texto) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(texto);
    return;
  }
  const ta = document.createElement("textarea");
  ta.value = texto;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  document.execCommand("copy");
  document.body.removeChild(ta);
}

async function copyWhatsApp() {
  const texto = $("wa-preview").textContent;
  if (!texto) return;
  try {
    await copyTextToClipboard(texto);
    showToast("Comprobante copiado para WhatsApp");
  } catch (err) {
    console.error("[whatsapp] Error al copiar:", err);
    showToast("No se pudo copiar automáticamente");
  }
}

async function downloadWaImage() {
  if (!currentWaReceiptData) return;
  try {
    const blob = await generateReceiptPngBlob(currentWaReceiptData);
    downloadBlobAsFile(blob, `detalle-pago-${hoyISO()}.png`);
    showToast("Imagen PNG descargada");
  } catch (err) {
    console.error("[whatsapp] Error al descargar PNG:", err);
    showToast("No se pudo generar la imagen PNG");
  }
}

async function shareWhatsAppWithImage() {
  const texto = $("wa-preview").textContent;
  if (!currentWaReceiptData || !texto) return;

  try {
    const blob = await generateReceiptPngBlob(currentWaReceiptData);
    const pngFile = new File([blob], "detalle-pago.png", { type: "image/png" });

    if (navigator.canShare && navigator.canShare({ files: [pngFile] })) {
      try {
        await navigator.share({
          files: [pngFile],
          text: texto
        });
        return;
      } catch (err) {
        if (err?.name === "AbortError") return;
      }
    }

    // Fallback para navegadores de escritorio o sin Web Share de archivos
    downloadBlobAsFile(blob, "detalle-pago.png");
    try {
      await copyTextToClipboard(texto);
    } catch (copyErr) {
      console.warn("[whatsapp] No se pudo copiar al portapapeles:", copyErr);
    }
    window.open(`https://wa.me/?text=${encodeURIComponent(texto)}`, "_blank", "noopener,noreferrer");
    showToast("Imagen descargada y texto copiado: adjuntala en WhatsApp");
  } catch (err) {
    console.error("[whatsapp] Error al compartir con imagen:", err);
    showToast("No se pudo preparar el envío con imagen");
  }
}

function renderAguinaldoSAC() {
  if (!appState) return;
  const sacAnioSel = $("sac-anio");
  const sacSemSel = $("sac-semestre");
  const prevAnio = sacAnioSel.value;

  const hoy = new Date();
  const aniosSet = new Set(appState.semanas.map((s) => s.anio));
  aniosSet.add(hoy.getFullYear());
  const anios = [...aniosSet].sort((a, b) => b - a);

  sacAnioSel.textContent = "";
  anios.forEach((a) => {
    const opt = document.createElement("option");
    opt.value = String(a);
    opt.textContent = String(a);
    sacAnioSel.appendChild(opt);
  });

  if (prevAnio && anios.includes(Number(prevAnio))) {
    sacAnioSel.value = prevAnio;
  } else {
    sacAnioSel.value = String(hoy.getFullYear());
    sacSemSel.value = hoy.getMonth() + 1 <= 6 ? "1" : "2";
  }

  const anio = Number(sacAnioSel.value) || hoy.getFullYear();
  const semestre = Number(sacSemSel.value) === 1 ? 1 : 2;
  const sac = calcularAguinaldoSAC(
    appState.semanas,
    appState.config,
    appState.escalas,
    anio,
    semestre
  );

  $("sac-mejor-mes").textContent = sac.mejorMes ? `${MESES[sac.mejorMes - 1]} ${anio}` : "Sin datos";
  $("sac-remuneracion").textContent = formatARS(sac.remuneracionMaxima);
  $("sac-ref-colectivos").textContent = formatARS(sac.referenciaConColectivos);
  $("sac-aguinaldo-exacto").textContent = formatARS(sac.aguinaldoExacto);
  $("sac-aguinaldo-redondeado").textContent = formatARS(sac.aguinaldoRedondeado);
}

function createHistWeekRow(sem) {
  const calc = liquidarSemana(sem, appState.config, appState.escalas);
  const row = document.createElement("div");
  row.className = "hist-week-row";

  const info = document.createElement("div");
  info.className = "hist-week-info";

  const wTitle = document.createElement("div");
  wTitle.className = "hist-week-title";
  const fechaTxt = sem.fechaInicio ? formatFechaCorta(sem.fechaInicio) : `Sem ${sem.semanaNro}`;
  const pagoTxt = sem.pagada
    ? (sem.fechaPago ? `Pagada ${formatFechaCorta(sem.fechaPago)}` : "Pagada")
    : "Pendiente";
  wTitle.textContent = `${fechaTxt} (S${sem.semanaNro}) \u00B7 ${formatARS(calc.totalSemana)} \u00B7 ${pagoTxt}`;

  const wMeta = document.createElement("div");
  wMeta.className = "hist-week-meta";
  const bonoTxt = calc.bono > 0
    ? ` \u00B7 Bono ${formatARS(calc.bono)}${calc.bonoNota ? ` (${calc.bonoNota})` : ""}`
    : "";
  wMeta.textContent = `${sem.horas} hs \u00B7 ${sem.diasColectivo} col.${bonoTxt}${sem.nota ? " \u00B7 " + sem.nota : ""}`;

  info.appendChild(wTitle);
  info.appendChild(wMeta);

  const actions = document.createElement("div");
  actions.className = "hist-week-actions";

  const btnEdit = document.createElement("button");
  btnEdit.type = "button";
  btnEdit.className = "btn btn-secondary btn-sm";
  btnEdit.textContent = "Editar";
  btnEdit.addEventListener("click", () => {
    enterEditMode(sem);
    switchTab("liquidar");
    $("liq-horas").focus();
  });

  const btnDel = document.createElement("button");
  btnDel.type = "button";
  btnDel.className = "btn btn-danger btn-sm";
  btnDel.textContent = "Eliminar";
  btnDel.addEventListener("click", () => {
    if (!window.confirm(`¿Eliminar ${sem.id}?`)) return;
    if (editingWeekId === sem.id) {
      editingWeekId = null;
    }
    appState.semanas = recalcularNumeracionSemanas(
      appState.semanas.filter((item) => item.id !== sem.id)
    );
    saveState(appState);
    prepararProximaSemana();
    renderHistorial();
    scheduleAutoGitHubSync();
    showToast("Semana eliminada");
  });

  actions.appendChild(btnEdit);
  actions.appendChild(btnDel);

  row.appendChild(info);
  row.appendChild(actions);
  return row;
}

function createHistGroupDetails({ titulo, count, badgeText, badgeClass, total, isOpen = false, actionsNode = null, semanasList }) {
  const detailsEl = document.createElement("details");
  detailsEl.className = "hist-month-group";
  if (isOpen) detailsEl.open = true;

  const summary = document.createElement("summary");
  summary.className = "hist-month-summary";

  const left = document.createElement("div");
  left.className = "hist-month-left";

  const chevron = document.createElement("span");
  chevron.className = "hist-month-chevron";
  chevron.textContent = "\u25B6";

  const titleEl = document.createElement("span");
  titleEl.textContent = titulo;

  const countSpan = document.createElement("span");
  countSpan.className = "muted";
  countSpan.textContent = `(${count} sem.)`;

  const badge = document.createElement("span");
  badge.className = `badge ${badgeClass}`;
  badge.textContent = badgeText;

  left.appendChild(chevron);
  left.appendChild(titleEl);
  left.appendChild(countSpan);
  left.appendChild(badge);

  const right = document.createElement("div");
  right.className = "hist-month-right";

  const totalEl = document.createElement("span");
  totalEl.className = "hist-month-total";
  totalEl.textContent = formatARS(total);
  right.appendChild(totalEl);

  summary.appendChild(left);
  summary.appendChild(right);
  detailsEl.appendChild(summary);

  const body = document.createElement("div");
  body.className = "hist-month-body";

  if (actionsNode) {
    body.appendChild(actionsNode);
  }

  for (const sem of semanasList) {
    body.appendChild(createHistWeekRow(sem));
  }

  detailsEl.appendChild(body);
  return detailsEl;
}

function renderHistorial() {
  if (!appState) return;
  renderAguinaldoSAC();

  const anioSelect = $("hist-anio");
  const mesSelect = $("hist-mes");
  const estadoSelect = $("hist-estado");
  const prevAnio = anioSelect.value;

  const anios = [...new Set(appState.semanas.map((s) => s.anio))].sort((a, b) => b - a);
  anioSelect.textContent = "";
  const optAll = document.createElement("option");
  optAll.value = "all";
  optAll.textContent = "Todos los años";
  anioSelect.appendChild(optAll);
  anios.forEach((a) => {
    const opt = document.createElement("option");
    opt.value = String(a);
    opt.textContent = String(a);
    anioSelect.appendChild(opt);
  });
  if (prevAnio && (prevAnio === "all" || anios.includes(Number(prevAnio)))) {
    anioSelect.value = prevAnio;
  }

  const filterAnio = anioSelect.value;
  const filterMes = mesSelect.value;
  const filterEstado = estadoSelect.value;
  const filtradas = appState.semanas
    .filter((s) => (filterAnio === "all" || s.anio === Number(filterAnio)))
    .filter((s) => (filterMes === "all" || s.mes === Number(filterMes)))
    .filter((s) => {
      if (filterEstado === "pending") return !s.pagada;
      if (filterEstado === "paid") return Boolean(s.pagada);
      return true;
    });

  const container = $("hist-semanas-list");
  container.textContent = "";

  if (filtradas.length === 0) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "No hay semanas registradas para el filtro seleccionado.";
    container.appendChild(p);
  } else {
    const pendientesFiltradas = filtradas.filter((s) => !s.pagada);
    const pagadasFiltradas = filtradas.filter((s) => Boolean(s.pagada));
    let openedFirst = false;

    if (pendientesFiltradas.length > 0) {
      const totalPend = calcularTotalGrupoSemanas(pendientesFiltradas);
      container.appendChild(
        createHistGroupDetails({
          titulo: "Pendientes de pago",
          count: pendientesFiltradas.length,
          badgeText: "Pendiente",
          badgeClass: "badge-pending",
          total: totalPend,
          isOpen: true,
          semanasList: pendientesFiltradas
        })
      );
      openedFirst = true;
    }

    const pagosCerrados = agruparPagosCerrados(pagadasFiltradas);
    for (const pago of pagosCerrados) {
      const totalPago = calcularTotalGrupoSemanas(pago.semanas);
      const actionsBar = document.createElement("div");
      actionsBar.className = "hist-pago-actions";

      const btnVer = document.createElement("button");
      btnVer.type = "button";
      btnVer.className = "btn btn-secondary btn-sm";
      btnVer.textContent = "Ver comprobante";
      btnVer.addEventListener("click", () => {
        $("wa-modo").value = "pago";
        pendingWaPeriodoSelect = pago.key;
        switchTab("whatsapp");
      });

      const btnUndo = document.createElement("button");
      btnUndo.type = "button";
      btnUndo.className = "btn btn-danger btn-sm";
      btnUndo.textContent = "Deshacer pago";
      btnUndo.addEventListener("click", () => {
        if (!window.confirm(`¿Deshacer el pago de ${pago.semanas.length} semana(s) por ${formatARS(totalPago)}? Volverán a quedar como pendientes.`)) {
          return;
        }
        const idsSet = new Set(pago.semanas.map((s) => s.id));
        const now = new Date().toISOString();
        appState.semanas = appState.semanas.map((s) =>
          idsSet.has(s.id)
            ? { ...s, pagada: false, fechaPago: "", pagoId: "", updatedAt: now }
            : s
        );
        saveState(appState);
        prepararProximaSemana();
        renderHistorial();
        scheduleAutoGitHubSync();
        showToast("Pago deshecho: las semanas volvieron a pendientes");
      });

      actionsBar.appendChild(btnVer);
      actionsBar.appendChild(btnUndo);

      const tituloPago = pago.fechaPago
        ? `Pago ${formatFechaCorta(pago.fechaPago)}`
        : "Pago sin fecha";

      container.appendChild(
        createHistGroupDetails({
          titulo: tituloPago,
          count: pago.semanas.length,
          badgeText: "Pagada",
          badgeClass: "badge-paid",
          total: totalPago,
          isOpen: !openedFirst,
          actionsNode: actionsBar,
          semanasList: pago.semanas
        })
      );
      openedFirst = true;
    }
  }

  // Escalas salariales
  const tbody = $("hist-escalas-body");
  tbody.textContent = "";
  const escalasDesc = [...appState.escalas].reverse();
  if (escalasDesc.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 3;
    td.className = "muted";
    td.textContent = "Sin escalas registradas.";
    tr.appendChild(td);
    tbody.appendChild(tr);
  } else {
    for (const esc of escalasDesc) {
      const tr = document.createElement("tr");
      const tdF = document.createElement("td");
      tdF.textContent = esc.fechaVigencia;
      const tdB = document.createElement("td");
      tdB.textContent = formatARS(esc.basicoHora);
      const tdC = document.createElement("td");
      tdC.textContent = formatARS(esc.colectivoUnitario);
      tr.appendChild(tdF);
      tr.appendChild(tdB);
      tr.appendChild(tdC);
      tbody.appendChild(tr);
    }
  }
}

function renderAjustes() {
  if (!appState) return;
  $("cfg-etiqueta").value = appState.config.etiqueta || "";
  $("cfg-ingreso").value = appState.config.fechaIngreso || "";
  $("cfg-antiguedad").value = String(appState.config.antiguedadAnualPct ?? 1);
  $("cfg-colectivo-default").value = String(appState.config.diasColectivoDefault ?? 2);

  const ghCfg = loadGitHubSyncConfig();
  $("gh-owner").value = ghCfg.owner || "planning230289";
  $("gh-repo").value = ghCfg.repo || "vale-datos";
  $("gh-token").value = ghCfg.token || "";
  updateSyncStatusUI();

  const list = $("ajustes-escalas-list");
  list.textContent = "";
  const escalasDesc = [...appState.escalas].reverse();

  for (const esc of escalasDesc) {
    const row = document.createElement("div");
    row.className = "week-item";

    const top = document.createElement("div");
    top.className = "week-item-header";

    const label = document.createElement("span");
    label.className = "week-item-title";
    label.textContent = `Vigencia ${esc.fechaVigencia}`;

    const val = document.createElement("span");
    val.textContent = `Básico ${formatARS(esc.basicoHora)} · Col. ${formatARS(esc.colectivoUnitario)}`;

    top.appendChild(label);
    top.appendChild(val);

    const btnDel = document.createElement("button");
    btnDel.type = "button";
    btnDel.className = "btn btn-danger btn-sm";
    btnDel.textContent = "Eliminar escala";
    btnDel.addEventListener("click", () => {
      if (!window.confirm(`¿Eliminar escala del ${esc.fechaVigencia}?`)) return;
      appState.escalas = appState.escalas.filter((e) => e.fechaVigencia !== esc.fechaVigencia);
      saveState(appState);
      renderAjustes();
      scheduleAutoGitHubSync();
      showToast("Escala eliminada");
    });

    row.appendChild(top);
    row.appendChild(btnDel);
    list.appendChild(row);
  }
}

function handleImportFile(file, mode) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result));
      const normalized = validateAndNormalizePayload(parsed);
      const { state, stats } = mergeImport(appState, normalized, mode);
      appState = state;
      saveState(appState);
      showWelcomeOrApp();
      prepararProximaSemana();
      showToast(
        `Importado: +${stats.semanasNuevas} sem. nuevas, ${stats.semanasActualizadas} act.`
      );
    } catch (err) {
      console.error("[import] Error al importar JSON:", err);
      showToast(err.message || "Error al leer el archivo JSON");
    }
  };
  reader.readAsText(file, "UTF-8");
}

function handleExportJson() {
  if (!appState) return;
  const json = exportToJson(appState);
  const blob = new Blob([json], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "sueldo-valeria-sync.json";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast("Archivo sueldo-valeria-sync.json descargado");
}

function getUltimaEscalaLocal() {
  if (!appState || !Array.isArray(appState.escalas) || appState.escalas.length === 0) {
    return null;
  }
  const ordenadas = ordenarEscalas(appState.escalas);
  return ordenadas[ordenadas.length - 1];
}

function isOficialAplicable(oficial) {
  if (!oficial || !parsearFechaISO(oficial.fechaVigencia)) return false;
  const basicoOficial = Number(oficial.basicoRedondeado);
  if (!Number.isFinite(basicoOficial) || basicoOficial <= 0) return false;

  const ultima = getUltimaEscalaLocal();
  if (!ultima) return true;
  if (oficial.fechaVigencia > ultima.fechaVigencia) return true;
  if (
    oficial.fechaVigencia === ultima.fechaVigencia &&
    basicoOficial !== Number(ultima.basicoHora)
  ) {
    return true;
  }
  return false;
}

async function fetchEscalaOficial() {
  const resp = await fetch("./data/escala-oficial.json", { cache: "no-store" });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}`);
  }
  const data = await resp.json();
  const basicoOriginal = Number(data?.basicoHora);
  if (!data || !parsearFechaISO(data.fechaVigencia) || !Number.isFinite(basicoOriginal) || basicoOriginal <= 0) {
    throw new Error("Formato de escala oficial inválido.");
  }
  return {
    ...data,
    basicoOriginal,
    basicoRedondeado: redondearMultiplo100(basicoOriginal)
  };
}

function aplicarEscalaOficial() {
  if (!appState || !escalaOficialCache) return;
  const ultima = getUltimaEscalaLocal();
  const colectivoVigente = ultima ? Number(ultima.colectivoUnitario) || 0 : 0;
  const now = new Date().toISOString();

  const nueva = {
    fechaVigencia: escalaOficialCache.fechaVigencia,
    basicoHora: Number(escalaOficialCache.basicoRedondeado),
    colectivoUnitario: colectivoVigente,
    updatedAt: now
  };

  const idx = appState.escalas.findIndex((e) => e.fechaVigencia === nueva.fechaVigencia);
  if (idx >= 0) {
    appState.escalas[idx] = nueva;
  } else {
    appState.escalas.push(nueva);
  }
  appState.escalas = ordenarEscalas(appState.escalas);
  saveState(appState);

  $("upacp-banner").classList.add("hidden");
  $("upacp-status").classList.add("hidden");
  updateLiveBreakdownAndHero();
  if (activeTab === "ajustes") renderAjustes();
  scheduleAutoGitHubSync();
  showToast(`Escala UPACP (${nueva.fechaVigencia}: ${formatARS(nueva.basicoHora)}) aplicada`);
}

async function verificarEscalaUpacp(silent = false) {
  const banner = $("upacp-banner");
  const statusBox = $("upacp-status");
  try {
    const oficial = await fetchEscalaOficial();
    escalaOficialCache = oficial;
    const aplicable = isOficialAplicable(oficial);
    const resumenMonto = `${formatARS(oficial.basicoOriginal)} \u2192 redondeado a ${formatARS(oficial.basicoRedondeado)}`;

    if (aplicable) {
      $("upacp-banner-text").textContent =
        `Nueva escala UPACP (${oficial.resolucion || "Oficial"}): ` +
        `Traído de UPACP: ${resumenMonto} (vigente desde ${oficial.fechaVigencia}).`;
      banner.classList.remove("hidden");
    } else {
      banner.classList.add("hidden");
    }

    if (!silent) {
      statusBox.textContent = "";
      const p = document.createElement("div");
      p.style.marginBottom = aplicable ? "8px" : "0";
      p.textContent = aplicable
        ? `Actualización disponible (${oficial.categoria || "UPACP"}): Traído de UPACP: ${resumenMonto} desde ${oficial.fechaVigencia}.`
        : `Tu escala está al día con UPACP (${oficial.fechaVigencia}: ${resumenMonto}).`;
      statusBox.appendChild(p);

      if (aplicable) {
        const btnApply = document.createElement("button");
        btnApply.type = "button";
        btnApply.className = "btn btn-primary btn-sm";
        btnApply.textContent = "Aplicar escala UPACP en 1 toque";
        btnApply.addEventListener("click", aplicarEscalaOficial);
        statusBox.appendChild(btnApply);
      }
      statusBox.classList.remove("hidden");
    }
  } catch (err) {
    if (!silent) {
      statusBox.textContent =
        "No se pudo consultar la escala oficial UPACP (sin conexión o archivo aún no publicado).";
      statusBox.classList.remove("hidden");
      showToast("No se pudo verificar UPACP");
    }
  }
}

function initEvents() {
  $("btn-theme-toggle").addEventListener("click", cycleTheme);

  $("btn-exit-demo").addEventListener("click", () => {
    clearState();
    appState = null;
    showWelcomeOrApp();
    showToast("Saliste del Modo Demo");
  });

  // Bienvenida
  $("btn-welcome-import").addEventListener("click", () => {
    $("welcome-import-file").click();
  });

  $("welcome-import-file").addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    handleImportFile(file, "replace");
    e.target.value = "";
  });

  $("form-welcome-setup").addEventListener("submit", (e) => {
    e.preventDefault();
    const now = new Date().toISOString();
    const state = crearEstadoVacio();
    state.config = {
      etiqueta: $("setup-etiqueta").value.trim() || "Pagos semanales",
      fechaIngreso: $("setup-ingreso").value,
      antiguedadAnualPct: 1,
      diasColectivoDefault: 2,
      updatedAt: now
    };
    state.escalas = [
      {
        fechaVigencia: $("setup-vigencia").value,
        basicoHora: parseFormattedNumber($("setup-basico").value),
        colectivoUnitario: parseFormattedNumber($("setup-colectivo").value),
        updatedAt: now
      }
    ];
    appState = state;
    saveState(appState);
    showWelcomeOrApp();
    prepararProximaSemana();
    scheduleAutoGitHubSync();
    showToast("Configuración inicial guardada");
  });

  $("btn-welcome-demo").addEventListener("click", () => {
    appState = crearDatosDemo();
    saveState(appState);
    showWelcomeOrApp();
    prepararProximaSemana();
    showToast("Modo Demo activado con datos ficticios");
  });

  document.querySelectorAll("[data-toggle-password]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetId = btn.getAttribute("data-toggle-password");
      const input = targetId ? $(targetId) : null;
      if (!input) return;
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      btn.setAttribute("aria-pressed", String(show));
      btn.setAttribute("aria-label", show ? "Ocultar token" : "Mostrar token");
      const label = btn.querySelector(".toggle-label");
      if (label) {
        label.textContent = show ? "Ocultar" : "Ver";
      }
    });
  });

  $("form-welcome-gh").addEventListener("submit", async (e) => {
    e.preventDefault();
    const owner = $("welcome-gh-owner").value.trim();
    const repo = $("welcome-gh-repo").value.trim();
    const token = $("welcome-gh-token").value.trim();
    if (!owner || !repo || !token) {
      showToast("Completá usuario, repositorio y token");
      return;
    }
    if (token.length < 20) {
      showToast("El token parece incompleto (mínimo 20 caracteres). Revisá que lo hayas copiado entero.");
      return;
    }
    const prevCfg = loadGitHubSyncConfig();
    const candidateCfg = {
      ...prevCfg,
      owner,
      repo,
      token,
      pendingPush: false
    };
    const btn = $("btn-welcome-gh-connect");
    btn.disabled = true;
    try {
      const res = await syncWithGitHub(null, {
        pushIfChanged: false,
        configOverride: candidateCfg,
        persistConfig: false
      });
      if (res.offline) {
        showToast("Sin conexión a Internet para conectar con GitHub");
        return;
      }
      saveGitHubSyncConfig({
        ...candidateCfg,
        lastSyncAt: res.lastSyncAt || new Date().toISOString(),
        pendingPush: false
      });
      if (res.state) {
        appState = res.state;
        saveState(appState);
        showWelcomeOrApp();
        prepararProximaSemana();
        showToast("Conectado y datos descargados de GitHub");
      } else {
        appState = crearEstadoVacio();
        saveState(appState);
        showWelcomeOrApp();
        prepararProximaSemana();
        showToast("Repositorio vacío: conectado. Cargá tu configuración en Ajustes.");
      }
    } catch (err) {
      console.error("[github-sync] Error al conectar en bienvenida:", err);
      showToast(err?.message || "No se pudo conectar con GitHub");
    } finally {
      btn.disabled = false;
    }
  });

  // Navegación inferior
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // Inputs monetarios con formato es-AR
  bindCurrencyInput($("setup-basico"));
  bindCurrencyInput($("setup-colectivo"));
  bindCurrencyInput($("esc-basico"));
  bindCurrencyInput($("esc-colectivo"));

  // Pestaña Liquidar
  $("liq-fecha-cierre").addEventListener("change", onFechaCierreChange);
  ["liq-fecha-cierre", "liq-horas", "liq-colectivos"].forEach((id) => {
    $(id).addEventListener("input", updateLiveBreakdownAndHero);
  });
  $("btn-agregar-adicional").addEventListener("click", () => {
    const list = $("liq-adicionales-list");
    const row = createAdicionalRow();
    list.appendChild(row);
    row.querySelector(".adicional-concepto")?.focus();
  });
  $("btn-cancelar-edicion").addEventListener("click", cancelEditMode);
  $("btn-apply-upacp-banner").addEventListener("click", aplicarEscalaOficial);
  $("btn-cerrar-pago").addEventListener("click", abrirModalCerrarPago);
  $("cerrar-hasta-semana").addEventListener("change", actualizarResumenModalCerrar);
  $("btn-modal-cerrar-confirm").addEventListener("click", confirmarCerrarPago);
  $("btn-modal-cerrar-cancel").addEventListener("click", cerrarModalCerrarPago);
  $("btn-modal-cerrar-x").addEventListener("click", cerrarModalCerrarPago);
  $("modal-cerrar-pago").addEventListener("click", (e) => {
    if (e.target === $("modal-cerrar-pago")) cerrarModalCerrarPago();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("modal-cerrar-pago").classList.contains("hidden")) {
      cerrarModalCerrarPago();
    }
  });

  $("form-semana").addEventListener("submit", (e) => {
    e.preventDefault();
    saveSemana();
  });

  // Pestaña WhatsApp
  $("wa-modo").addEventListener("change", renderWhatsApp);
  $("wa-periodo").addEventListener("change", renderWhatsApp);
  $("btn-share-wa").addEventListener("click", shareWhatsAppWithImage);
  $("btn-download-wa-img").addEventListener("click", downloadWaImage);
  $("btn-copy-wa").addEventListener("click", copyWhatsApp);

  // Pestaña Historial y Aguinaldo (SAC)
  $("hist-anio").addEventListener("change", renderHistorial);
  $("hist-mes").addEventListener("change", renderHistorial);
  $("hist-estado").addEventListener("change", renderHistorial);
  $("sac-anio").addEventListener("change", renderAguinaldoSAC);
  $("sac-semestre").addEventListener("change", renderAguinaldoSAC);

  // Pestaña Ajustes
  $("form-config").addEventListener("submit", (e) => {
    e.preventDefault();
    if (!appState) return;
    appState.config = {
      etiqueta: $("cfg-etiqueta").value.trim() || "Pagos semanales",
      fechaIngreso: $("cfg-ingreso").value,
      antiguedadAnualPct: Math.max(0, Number($("cfg-antiguedad").value) || 0),
      diasColectivoDefault: Math.max(0, Number($("cfg-colectivo-default").value) || 0),
      updatedAt: new Date().toISOString()
    };
    saveState(appState);
    showWelcomeOrApp();
    scheduleAutoGitHubSync();
    showToast("Configuración actualizada");
  });

  $("form-escala").addEventListener("submit", (e) => {
    e.preventDefault();
    if (!appState) return;
    const fechaVigencia = $("esc-vigencia").value;
    const basicoHora = parseFormattedNumber($("esc-basico").value);
    const colectivoUnitario = parseFormattedNumber($("esc-colectivo").value);
    const now = new Date().toISOString();

    const idx = appState.escalas.findIndex((item) => item.fechaVigencia === fechaVigencia);
    const item = { fechaVigencia, basicoHora, colectivoUnitario, updatedAt: now };
    if (idx >= 0) {
      appState.escalas[idx] = item;
    } else {
      appState.escalas.push(item);
    }
    appState.escalas = ordenarEscalas(appState.escalas);
    saveState(appState);
    renderAjustes();
    $("form-escala").reset();
    scheduleAutoGitHubSync();
    showToast("Escala salarial guardada");
  });

  $("form-gh-sync").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (isGhSyncing) return;

    const prevCfg = loadGitHubSyncConfig();
    const owner = $("gh-owner").value.trim() || prevCfg.owner;
    const repo = $("gh-repo").value.trim() || prevCfg.repo;
    const tokenInput = $("gh-token").value.trim();
    const token = tokenInput || prevCfg.token;

    if (!owner || !repo || !token) {
      showToast("Ingresá usuario, repositorio y token");
      return;
    }
    if (token.length < 20) {
      showToast("El token parece incompleto (mínimo 20 caracteres). Revisá que lo hayas copiado entero.");
      return;
    }

    const candidateCfg = {
      ...prevCfg,
      owner,
      repo,
      token
    };

    const btn = $("btn-gh-sync-save");
    btn.disabled = true;
    isGhSyncing = true;
    updateSyncStatusUI();

    try {
      const res = await syncWithGitHub(appState, {
        pushIfChanged: true,
        configOverride: candidateCfg,
        persistConfig: false
      });

      isGhSyncing = false;

      if (res.skippedDemo) {
        updateSyncStatusUI();
        showToast("En Modo Demo no se sincroniza con GitHub");
        return;
      }

      if (res.offline) {
        if (prevCfg.token) {
          saveGitHubSyncConfig({
            ...candidateCfg,
            pendingPush: true
          });
          updateSyncStatusUI();
          showToast("Sin conexión: configuración guardada para sincronizar luego");
        } else {
          updateSyncStatusUI("Sin conexión para verificar el token");
          showToast("Sin conexión a Internet para verificar el token");
        }
        return;
      }

      saveGitHubSyncConfig({
        ...candidateCfg,
        lastSyncAt: res.lastSyncAt || new Date().toISOString(),
        pendingPush: false
      });

      if (res.synced && res.state && res.changedLocal) {
        appState = res.state;
        saveState(appState);
        showWelcomeOrApp();
      }
      updateSyncStatusUI();
      showToast(res.pushed ? "Conectado y sincronizado con GitHub" : "Conectado · Todo al día con GitHub");
    } catch (err) {
      isGhSyncing = false;
      console.error("[github-sync] Error al guardar configuración de GitHub:", err);
      updateSyncStatusUI(err?.message || "Error al sincronizar");
      showToast(err?.message || "No se pudo conectar con GitHub");
    } finally {
      btn.disabled = false;
    }
  });

  $("btn-gh-sync-now").addEventListener("click", () => {
    if (!isGitHubSyncConfigured()) {
      showToast("Primero guardá tu token de GitHub");
      return;
    }
    runAutoGitHubSync({ silent: false, pushIfChanged: true });
  });

  $("btn-gh-disconnect").addEventListener("click", () => {
    if (!window.confirm("¿Desconectar sincronización automática y borrar el token de este dispositivo?")) {
      return;
    }
    disconnectGitHubSync();
    $("gh-token").value = "";
    updateSyncStatusUI();
    showToast("GitHub desconectado");
  });

  window.addEventListener("online", () => {
    if (appState && !appState.isDemo && isGitHubSyncConfigured() && loadGitHubSyncConfig().pendingPush) {
      runAutoGitHubSync({ silent: true, pushIfChanged: true });
    }
  });

  $("btn-check-upacp").addEventListener("click", () => verificarEscalaUpacp(false));
  $("btn-export-json").addEventListener("click", handleExportJson);
  $("btn-import-json").addEventListener("click", () => $("ajustes-import-file").click());
  $("ajustes-import-file").addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    const mode = $("import-mode").value === "replace" ? "replace" : "merge";
    handleImportFile(file, mode);
    e.target.value = "";
  });

  $("btn-reset-all").addEventListener("click", () => {
    if (!window.confirm("¿Seguro que querés borrar todos los datos locales de este dispositivo?")) {
      return;
    }
    clearState();
    appState = null;
    showWelcomeOrApp();
    showToast("Datos locales eliminados");
  });
}

function bootstrap() {
  applyTheme(loadThemePreference());
  populateMesSelect($("hist-mes"), true);

  appState = loadState();
  initEvents();
  registerServiceWorker();
  showWelcomeOrApp();

  if (appState) {
    prepararProximaSemana();
    verificarEscalaUpacp(true);
    updateSyncStatusUI();
    if (!appState.isDemo && isGitHubSyncConfigured() && (typeof navigator === "undefined" || navigator.onLine !== false)) {
      runAutoGitHubSync({ silent: true, pushIfChanged: true });
    }
  }
}

document.addEventListener("DOMContentLoaded", bootstrap);
