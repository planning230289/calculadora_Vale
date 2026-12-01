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
  redondearMultiplo100
} from "./calc.js";
import {
  clearState,
  crearEstadoVacio,
  exportToJson,
  loadState,
  loadThemePreference,
  mergeImport,
  ordenarEscalas,
  ordenarSemanas,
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
    ? `Ingreso: ${appState.config.fechaIngreso} · Pago mensual`
    : "Carga semanal · Pago mensual";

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

function ensureSemanaOption(semanaNro) {
  const semSelect = $("liq-semana");
  const semVal = String(semanaNro);
  if (![...semSelect.options].some((o) => o.value === semVal)) {
    const opt = document.createElement("option");
    opt.value = semVal;
    opt.textContent = `Semana ${semVal}`;
    semSelect.appendChild(opt);
  }
  semSelect.value = semVal;
}

function prepararProximaSemana() {
  if (!appState) return;
  const hoy = new Date();
  let targetAnio = hoy.getFullYear();
  let targetMes = hoy.getMonth() + 1;
  let targetSem = 1;
  let targetFecha = "";

  if (appState.semanas.length > 0) {
    const ultima = appState.semanas[appState.semanas.length - 1];
    if (ultima.fechaInicio && parsearFechaISO(ultima.fechaInicio)) {
      targetFecha = sumarDiasISO(ultima.fechaInicio, 7);
      const p = parsearFechaISO(targetFecha);
      if (p) {
        targetAnio = p.anio;
        targetMes = p.mes;
        const delMes = appState.semanas.filter((s) => s.anio === targetAnio && s.mes === targetMes);
        const maxSem = delMes.reduce((m, s) => Math.max(m, s.semanaNro), 0);
        targetSem = Math.min(9, maxSem + 1);
      }
    } else {
      targetAnio = ultima.anio;
      targetMes = ultima.mes;
      targetSem = ultima.semanaNro + 1;
      if (targetSem > 5) {
        targetSem = 1;
        targetMes += 1;
        if (targetMes > 12) {
          targetMes = 1;
          targetAnio += 1;
        }
      }
    }
  }

  $("liq-anio").value = String(targetAnio);
  $("liq-mes").value = String(targetMes);
  ensureSemanaOption(targetSem);
  $("liq-fecha-inicio").value = targetFecha;
  $("liq-horas").value = "";
  $("liq-colectivos").value = String(appState.config.diasColectivoDefault ?? 2);
  $("liq-bono").value = "";
  $("liq-bono-nota").value = "";
  $("liq-nota").value = "";
  updateLiveBreakdownAndHero();
}

function getFormSemanaDraft() {
  const anio = Math.trunc(Number($("liq-anio").value)) || new Date().getFullYear();
  const mes = Math.trunc(Number($("liq-mes").value)) || new Date().getMonth() + 1;
  const semanaNro = Math.trunc(Number($("liq-semana").value)) || 1;
  const fechaInicio = $("liq-fecha-inicio").value || "";
  const horas = Math.max(0, Number($("liq-horas").value) || 0);
  const diasColectivo = Math.max(0, Number($("liq-colectivos").value) || 0);
  const bono = parseFormattedNumber($("liq-bono").value);
  const bonoNota = $("liq-bono-nota").value.trim();
  const nota = $("liq-nota").value.trim();
  const id = generarIdSemana(anio, mes, semanaNro);

  const existing = appState?.semanas?.find((s) => s.id === id);

  return {
    id,
    anio,
    mes,
    semanaNro,
    fechaInicio,
    horas,
    diasColectivo,
    bono,
    bonoNota,
    nota,
    pagada: existing ? Boolean(existing.pagada) : false,
    fechaPago: existing?.fechaPago || ""
  };
}

function loadSelectedWeekIntoForm() {
  if (!appState) return;
  const anio = Math.trunc(Number($("liq-anio").value));
  const mes = Math.trunc(Number($("liq-mes").value));
  const semanaNro = Math.trunc(Number($("liq-semana").value));
  const id = generarIdSemana(anio, mes, semanaNro);

  const existing = appState.semanas.find((s) => s.id === id);
  if (existing) {
    $("liq-fecha-inicio").value = existing.fechaInicio || "";
    $("liq-horas").value = String(existing.horas);
    $("liq-colectivos").value = String(existing.diasColectivo);
    $("liq-bono").value = existing.bono ? formatInputCurrency(existing.bono, true) : "";
    $("liq-bono-nota").value = existing.bonoNota || "";
    $("liq-nota").value = existing.nota || "";
  } else {
    $("liq-fecha-inicio").value = "";
    $("liq-horas").value = "";
    $("liq-colectivos").value = String(appState.config.diasColectivoDefault ?? 2);
    $("liq-bono").value = "";
    $("liq-bono-nota").value = "";
    $("liq-nota").value = "";
  }
  updateLiveBreakdownAndHero();
}

function updateLiveBreakdownAndHero() {
  if (!appState) return;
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
    $("liq-anio").value = String(sem.anio);
    $("liq-mes").value = String(sem.mes);
    ensureSemanaOption(sem.semanaNro);
    loadSelectedWeekIntoForm();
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

function cerrarPagoPendiente() {
  if (!appState) return;
  const pendientes = appState.semanas.filter((s) => !s.pagada);
  if (pendientes.length === 0) return;

  let suma = 0;
  for (const s of pendientes) {
    suma += liquidarSemana(s, appState.config, appState.escalas).totalSemana;
  }
  const totalRed = calcularTotalMensual(suma);

  if (!window.confirm(`¿Cerrar y marcar como pagadas ${pendientes.length} semana(s) por ${formatARS(totalRed)}?`)) {
    return;
  }

  const now = new Date().toISOString();
  const fechaPago = hoyISO();

  appState.semanas = appState.semanas.map((s) => {
    if (!s.pagada) {
      return { ...s, pagada: true, fechaPago, updatedAt: now };
    }
    return s;
  });

  saveState(appState);
  prepararProximaSemana();
  scheduleAutoGitHubSync();
  showToast(`Pago cerrado (${pendientes.length} semanas marcadas como pagadas)`);
}

function saveSemana() {
  if (!appState) return;
  const draft = getFormSemanaDraft();

  const now = new Date().toISOString();
  const idx = appState.semanas.findIndex((s) => s.id === draft.id);
  const record = { ...draft, updatedAt: now };

  if (idx >= 0) {
    appState.semanas[idx] = record;
  } else {
    appState.semanas.push(record);
  }
  appState.semanas = ordenarSemanas(appState.semanas);
  saveState(appState);
  if (idx < 0) {
    prepararProximaSemana();
  } else {
    updateLiveBreakdownAndHero();
  }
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
    let suma = 0;
    const bonosDetalle = [];
    const detalle = pendientes.map((s) => {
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
    const primera = pendientes[0];
    const ultima = pendientes[pendientes.length - 1];
    const f1 = primera.fechaInicio ? formatFechaCorta(primera.fechaInicio) : primera.id;
    const f2 = ultima.fechaInicio ? formatFechaCorta(ultima.fechaInicio) : ultima.id;
    const rango = pendientes.length === 1 ? f1 : `${f1} al ${f2}`;
    const totalRedondeado = calcularTotalMensual(suma);

    const lineas = [
      "Buenas, paso el detalle de pago:",
      `Periodo: (${rango})`,
      ...detalle,
      ...bonosDetalle,
      "",
      `*Total a pagar : ${formatARS(totalRedondeado)}*`
    ];
    $("wa-preview").textContent = lineas.join("\n");
    currentWaReceiptData = buildReceiptData(
      appState.config.etiqueta || "Pagos semanales",
      `Detalle de pagos (${rango})`,
      pendientes
    );
    updateWaImagePreview();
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
    const mesesSet = new Map();
    for (const s of appState.semanas) {
      const key = `${s.anio}-${String(s.mes).padStart(2, "0")}`;
      if (!mesesSet.has(key)) mesesSet.set(key, { anio: s.anio, mes: s.mes });
    }
    const mesesArr = [...mesesSet.entries()].reverse();
    if (mesesArr.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "Sin meses cargados";
      periodoSelect.appendChild(opt);
      $("wa-preview").textContent = "Todavía no hay semanas guardadas para generar un resumen mensual.";
      currentWaReceiptData = null;
      updateWaImagePreview();
      return;
    }
    for (const [key, info] of mesesArr) {
      const opt = document.createElement("option");
      opt.value = key;
      opt.textContent = `${MESES[info.mes - 1]} ${info.anio}`;
      periodoSelect.appendChild(opt);
    }
    if (prevVal && mesesSet.has(prevVal)) {
      periodoSelect.value = prevVal;
    }
    const chosenKey = periodoSelect.value || mesesArr[0][0];
    const chosen = mesesSet.get(chosenKey);
    const semanasMes = appState.semanas.filter(
      (s) => s.anio === chosen.anio && s.mes === chosen.mes
    );
    let suma = 0;
    let sumaBonos = 0;
    const detalle = semanasMes.map((s) => {
      const calc = liquidarSemana(s, appState.config, appState.escalas);
      suma += calc.totalSemana;
      sumaBonos += calc.bono;
      const bonoStr = calc.bono > 0
        ? ` + bono ${formatARS(calc.bono)}${calc.bonoNota ? ` (${calc.bonoNota})` : ""}`
        : "";
      return `- Sem ${s.semanaNro}: ${calc.horas} hs + ${calc.diasColectivo} col.${bonoStr} = ${formatARS(calc.totalSemana)}`;
    });
    const totalMensual = calcularTotalMensual(suma);
    const mesPagado = semanasMes.length > 0 && semanasMes.every((s) => Boolean(s.pagada));
    const lineas = [
      `*${appState.config.etiqueta}*`,
      `Resumen Mensual - ${MESES[chosen.mes - 1]} ${chosen.anio}`,
      ...detalle,
      sumaBonos > 0 ? `Bonos incluidos en el mes: ${formatARS(sumaBonos)}` : null,
      `Suma semanal: ${formatARS(suma)}`,
      `*Total Mensual (redondeo a 100): ${formatARS(totalMensual)}*`,
      `Estado: ${mesPagado ? "Pagado" : "Pendiente de pago"}`
    ].filter(Boolean);
    $("wa-preview").textContent = lineas.join("\n");
    currentWaReceiptData = buildReceiptData(
      appState.config.etiqueta || "Pagos semanales",
      `Resumen Mensual · ${MESES[chosen.mes - 1]} ${chosen.anio}`,
      semanasMes
    );
    updateWaImagePreview();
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
  const filtradas = [...appState.semanas]
    .filter((s) => (filterAnio === "all" || s.anio === Number(filterAnio)))
    .filter((s) => (filterMes === "all" || s.mes === Number(filterMes)))
    .filter((s) => {
      if (filterEstado === "pending") return !s.pagada;
      if (filterEstado === "paid") return Boolean(s.pagada);
      return true;
    })
    .reverse();

  const container = $("hist-semanas-list");
  container.textContent = "";

  if (filtradas.length === 0) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "No hay semanas registradas para el filtro seleccionado.";
    container.appendChild(p);
  } else {
    // Agrupar por Mes y Año (ya vienen ordenadas del más reciente al más antiguo)
    const grupos = new Map();
    for (const sem of filtradas) {
      const key = `${sem.anio}-${String(sem.mes).padStart(2, "0")}`;
      if (!grupos.has(key)) {
        grupos.set(key, { anio: sem.anio, mes: sem.mes, semanas: [] });
      }
      grupos.get(key).semanas.push(sem);
    }

    let groupIdx = 0;
    for (const grupo of grupos.values()) {
      const detailsEl = document.createElement("details");
      detailsEl.className = "hist-month-group";
      if (groupIdx === 0) detailsEl.open = true;
      groupIdx += 1;

      // Ordenar semanas dentro del mes cronológicamente (S1..S6)
      const semanasMes = [...grupo.semanas].sort((a, b) => a.semanaNro - b.semanaNro);
      let sumaMes = 0;
      let pagadasCount = 0;
      const calcs = semanasMes.map((sem) => {
        const calc = liquidarSemana(sem, appState.config, appState.escalas);
        sumaMes += calc.totalSemana;
        if (sem.pagada) pagadasCount += 1;
        return { sem, calc };
      });
      const totalMesRedondeado = calcularTotalMensual(sumaMes);

      let estadoLabel = "Pendiente";
      let estadoClass = "badge-pending";
      if (pagadasCount === semanasMes.length) {
        estadoLabel = "Pagada";
        estadoClass = "badge-paid";
      } else if (pagadasCount > 0) {
        estadoLabel = "Parcial";
        estadoClass = "badge-pending";
      }

      const summary = document.createElement("summary");
      summary.className = "hist-month-summary";

      const left = document.createElement("div");
      left.className = "hist-month-left";

      const chevron = document.createElement("span");
      chevron.className = "hist-month-chevron";
      chevron.textContent = "\u25B6";

      const title = document.createElement("span");
      title.textContent = `${MESES[grupo.mes - 1]} ${grupo.anio}`;

      const countSpan = document.createElement("span");
      countSpan.className = "muted";
      countSpan.textContent = `(${semanasMes.length} sem.)`;

      const badge = document.createElement("span");
      badge.className = `badge ${estadoClass}`;
      badge.textContent = estadoLabel;

      left.appendChild(chevron);
      left.appendChild(title);
      left.appendChild(countSpan);
      left.appendChild(badge);

      const right = document.createElement("div");
      right.className = "hist-month-right";

      const totalEl = document.createElement("span");
      totalEl.className = "hist-month-total";
      totalEl.textContent = formatARS(totalMesRedondeado);
      right.appendChild(totalEl);

      summary.appendChild(left);
      summary.appendChild(right);
      detailsEl.appendChild(summary);

      const body = document.createElement("div");
      body.className = "hist-month-body";

      for (const { sem, calc } of calcs) {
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
          $("liq-anio").value = String(sem.anio);
          $("liq-mes").value = String(sem.mes);
          ensureSemanaOption(sem.semanaNro);
          loadSelectedWeekIntoForm();
          switchTab("liquidar");
        });

        const btnDel = document.createElement("button");
        btnDel.type = "button";
        btnDel.className = "btn btn-danger btn-sm";
        btnDel.textContent = "Eliminar";
        btnDel.addEventListener("click", () => {
          if (!window.confirm(`¿Eliminar ${sem.id}?`)) return;
          appState.semanas = appState.semanas.filter((item) => item.id !== sem.id);
          saveState(appState);
          renderHistorial();
          scheduleAutoGitHubSync();
          showToast("Semana eliminada");
        });

        actions.appendChild(btnEdit);
        actions.appendChild(btnDel);

        row.appendChild(info);
        row.appendChild(actions);
        body.appendChild(row);
      }

      detailsEl.appendChild(body);
      container.appendChild(detailsEl);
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

  $("form-welcome-gh").addEventListener("submit", async (e) => {
    e.preventDefault();
    const owner = $("welcome-gh-owner").value.trim();
    const repo = $("welcome-gh-repo").value.trim();
    const token = $("welcome-gh-token").value.trim();
    if (!owner || !repo || !token) {
      showToast("Completá usuario, repositorio y token");
      return;
    }
    const prevCfg = loadGitHubSyncConfig();
    saveGitHubSyncConfig({
      ...prevCfg,
      owner,
      repo,
      token,
      pendingPush: false
    });
    const btn = $("btn-welcome-gh-connect");
    btn.disabled = true;
    try {
      const res = await syncWithGitHub(null, { pushIfChanged: false });
      if (res.offline) {
        showToast("Sin conexión a Internet para conectar con GitHub");
        return;
      }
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
  bindCurrencyInput($("liq-bono"), { allowEmptyZero: true, onInput: updateLiveBreakdownAndHero });
  bindCurrencyInput($("esc-basico"));
  bindCurrencyInput($("esc-colectivo"));

  // Pestaña Liquidar
  ["liq-mes", "liq-anio", "liq-semana"].forEach((id) => {
    $(id).addEventListener("change", loadSelectedWeekIntoForm);
  });
  ["liq-fecha-inicio", "liq-horas", "liq-colectivos", "liq-bono-nota", "liq-nota"].forEach((id) => {
    $(id).addEventListener("input", updateLiveBreakdownAndHero);
  });
  $("btn-apply-upacp-banner").addEventListener("click", aplicarEscalaOficial);
  $("btn-cerrar-pago").addEventListener("click", cerrarPagoPendiente);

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
    const prevCfg = loadGitHubSyncConfig();
    const owner = $("gh-owner").value.trim() || prevCfg.owner;
    const repo = $("gh-repo").value.trim() || prevCfg.repo;
    const tokenInput = $("gh-token").value.trim();
    const token = tokenInput || prevCfg.token;

    if (!owner || !repo || !token) {
      showToast("Ingresá usuario, repositorio y token");
      return;
    }

    saveGitHubSyncConfig({
      ...prevCfg,
      owner,
      repo,
      token
    });
    updateSyncStatusUI();
    await runAutoGitHubSync({ silent: false, pushIfChanged: true });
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
  populateMesSelect($("liq-mes"), false);
  populateMesSelect($("hist-mes"), true);

  const hoy = new Date();
  $("liq-mes").value = String(hoy.getMonth() + 1);
  $("liq-anio").value = String(hoy.getFullYear());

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
