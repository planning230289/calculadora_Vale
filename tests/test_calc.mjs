import test from "node:test";
import assert from "node:assert/strict";
import {
  calcularAguinaldoSAC,
  calcularAniosAntiguedad,
  calcularTotalMensual,
  calcularTotalSemana,
  calcularValorHoraTotal,
  generarIdSemana,
  liquidarSemana,
  obtenerEscalaVigente,
  recalcularNumeracionSemanas,
  redondearMultiplo100,
  resumirAdicionales
} from "../js/calc.js";
import {
  agruparPagosCerrados,
  validateAndNormalizePayload
} from "../js/storage.js";
import {
  formatEditableNumber,
  formatInputCurrency,
  parseFormattedNumber
} from "../js/format.js";
import {
  decodeUtf8Base64,
  encodeUtf8Base64,
  syncWithGitHub
} from "../js/github-sync.js";

test("calcularAniosAntiguedad respeta aniversario exacto (mes, dia)", () => {
  assert.equal(calcularAniosAntiguedad("2022-04-10", "2026-04-09"), 3);
  assert.equal(calcularAniosAntiguedad("2022-04-10", "2026-04-10"), 4);
  assert.equal(calcularAniosAntiguedad("2022-04-10", "2026-05-01"), 4);
});

test("calcularValorHoraTotal aplica ROUNDUP(..., 0) sin error de punto flotante", () => {
  // 4000 * 1.04 = 4160 exacto
  assert.equal(calcularValorHoraTotal(4000, 4), 4160);
  // 4500 * 1.03 = 4635 exacto
  assert.equal(calcularValorHoraTotal(4500, 3), 4635);
  // 4251 * 1.03 = 4378.53 -> ROUNDUP = 4379
  assert.equal(calcularValorHoraTotal(4251, 3), 4379);
});

test("calcularTotalSemana aplica ROUNDUP(..., 0)", () => {
  const res = calcularTotalSemana(4379, 12.5, 1200, 2);
  // 4379 * 12.5 = 54737.5 + 2400 = 57137.5 -> 57138
  assert.equal(res.subtotalHoras, 54737.5);
  assert.equal(res.totalColectivos, 2400);
  assert.equal(res.totalSemana, 57138);
});

test("redondearMultiplo100 y calcularTotalMensual aplican CEILING.MATH(valor, 100)", () => {
  assert.equal(redondearMultiplo100(0), 0);
  assert.equal(redondearMultiplo100(4170.52), 4200);
  assert.equal(redondearMultiplo100(4200), 4200);
  assert.equal(calcularTotalMensual(0), 0);
  assert.equal(calcularTotalMensual(150000), 150000);
  assert.equal(calcularTotalMensual(150001), 150100);
  assert.equal(calcularTotalMensual(150099), 150100);
});

test("obtenerEscalaVigente selecciona la escala mas reciente <= fecha", () => {
  const escalas = [
    { fechaVigencia: "2025-01-01", basicoHora: 3500, colectivoUnitario: 900 },
    { fechaVigencia: "2026-01-01", basicoHora: 4500, colectivoUnitario: 1200 }
  ];
  assert.equal(obtenerEscalaVigente(escalas, "2025-12-15").basicoHora, 3500);
  assert.equal(obtenerEscalaVigente(escalas, "2026-01-01").basicoHora, 4500);
});

test("liquidarSemana y generarIdSemana integran el flujo nominal", () => {
  assert.equal(generarIdSemana(2026, 3, 2), "2026-03-S2");
  const config = { fechaIngreso: "2022-03-15", antiguedadAnualPct: 1 };
  const escalas = [{ fechaVigencia: "2026-01-01", basicoHora: 4500, colectivoUnitario: 1200 }];
  const res = liquidarSemana(
    { anio: 2026, mes: 3, semanaNro: 2, fechaInicio: "2026-03-16", horas: 10, diasColectivo: 2 },
    config,
    escalas
  );
  assert.equal(res.aniosAntiguedad, 4);
  assert.equal(res.valorHoraTotal, 4680);
  assert.equal(res.bono, 0);
  assert.equal(res.totalSemana, 49200);
});

test("calcularTotalSemana y liquidarSemana incluyen bono extraordinario", () => {
  const sinBono = calcularTotalSemana(4000, 10, 1000, 2);
  assert.equal(sinBono.bono, 0);
  assert.equal(sinBono.totalSemana, 42000);

  const conBono = calcularTotalSemana(4000, 10, 1000, 2, 15000.4);
  assert.equal(conBono.bono, 15000.4);
  assert.equal(conBono.totalSemana, 57001);

  const config = { fechaIngreso: "2022-03-15", antiguedadAnualPct: 1 };
  const escalas = [{ fechaVigencia: "2026-01-01", basicoHora: 4500, colectivoUnitario: 1200 }];
  const liq = liquidarSemana(
    {
      anio: 2026,
      mes: 3,
      semanaNro: 2,
      fechaInicio: "2026-03-16",
      horas: 10,
      diasColectivo: 2,
      bono: 10000,
      bonoNota: "Premio"
    },
    config,
    escalas
  );
  assert.equal(liq.bono, 10000);
  assert.equal(liq.bonoNota, "Premio");
  assert.equal(liq.totalSemana, 59200);
});

test("validateAndNormalizePayload acepta numeroSemana, semana 6 (2024-04-S6) y rechaza Infinity", () => {
  const payload = {
    schemaVersion: 1,
    config: {
      etiqueta: "Test",
      fechaIngreso: "2022-03-15",
      antiguedadAnualPct: Infinity,
      diasColectivoDefault: 2
    },
    escalas: [
      { fechaVigencia: "2024-04-01", basicoHora: 3000, colectivoUnitario: Infinity }
    ],
    semanas: [
      {
        id: "2024-04-S6",
        anio: 2024,
        mes: 4,
        numeroSemana: 6,
        horas: 10,
        diasColectivo: 2,
        bono: Infinity,
        pagada: true
      }
    ]
  };
  const norm = validateAndNormalizePayload(payload);
  assert.equal(norm.config.antiguedadAnualPct, 1);
  assert.equal(norm.escalas[0].colectivoUnitario, 0);
  assert.equal(norm.semanas.length, 1);
  assert.equal(norm.semanas[0].id, "2024-04-S6");
  assert.equal(norm.semanas[0].semanaNro, 6);
  assert.equal(norm.semanas[0].bono, 0);
});

test("calcularAguinaldoSAC toma la mayor remuneracion mensual con colectivos y calcula 50% redondeado", () => {
  const config = { fechaIngreso: "2022-03-15", antiguedadAnualPct: 1 };
  const escalas = [{ fechaVigencia: "2026-01-01", basicoHora: 4500, colectivoUnitario: 1200 }];
  // valorHoraTotal = ceil(4500 * 1.04) = 4680
  const semanas = [
    { anio: 2026, mes: 8, semanaNro: 1, fechaInicio: "2026-08-03", horas: 10, diasColectivo: 2, bono: 0 },
    { anio: 2026, mes: 9, semanaNro: 1, fechaInicio: "2026-09-07", horas: 20, diasColectivo: 2, bono: 5000 }
  ];
  const sac = calcularAguinaldoSAC(semanas, config, escalas, 2026, 2);
  // Mes 9 con colectivos: 4680 * 20 + 1200 * 2 + 5000 = 101000; 50% = 50500
  assert.equal(sac.mejorMes, 9);
  assert.equal(sac.remuneracionMaxima, 98600);
  assert.equal(sac.referenciaConColectivos, 101000);
  assert.equal(sac.aguinaldoExacto, 50500);
  assert.equal(sac.aguinaldoRedondeado, 50500);
});

test("validateAndNormalizePayload respeta pagado: true cuando pagada no esta presente", () => {
  const payload = {
    schemaVersion: 1,
    config: { etiqueta: "Test", fechaIngreso: "2022-03-15", antiguedadAnualPct: 1, diasColectivoDefault: 2 },
    escalas: [{ fechaVigencia: "2024-01-01", basicoHora: 3000, colectivoUnitario: 1000 }],
    semanas: [
      { id: "2024-01-S1", anio: 2024, mes: 1, numeroSemana: 1, horas: 10, diasColectivo: 2, pagado: true },
      { id: "2024-01-S2", anio: 2024, mes: 1, numeroSemana: 2, horas: 10, diasColectivo: 2, pagado: false }
    ]
  };
  const norm = validateAndNormalizePayload(payload);
  assert.equal(norm.semanas[0].pagada, true);
  assert.equal(norm.semanas[1].pagada, false);
});

test("parseFormattedNumber parsea formato es-AR, estándar y maneja inválidos o negativos", () => {
  assert.equal(parseFormattedNumber("126.650,50"), 126650.5);
  assert.equal(parseFormattedNumber("126.650"), 126650);
  assert.equal(parseFormattedNumber("126650.5"), 126650.5);
  assert.equal(parseFormattedNumber("0.500"), 0.5);
  assert.equal(parseFormattedNumber("$ 126.650,00"), 126650);
  assert.equal(parseFormattedNumber("4.368,00"), 4368);
  assert.equal(parseFormattedNumber("126650,75"), 126650.75);
  assert.equal(parseFormattedNumber(4500), 4500);
  assert.equal(parseFormattedNumber(""), 0);
  assert.equal(parseFormattedNumber("-1500"), 0);
  assert.equal(parseFormattedNumber("abc"), 0);
  assert.equal(parseFormattedNumber(null), 0);
});

test("formatInputCurrency formatea en es-AR con 2 decimales y respeta allowEmptyZero", () => {
  assert.equal(formatInputCurrency(126650), "126.650,00");
  assert.equal(formatInputCurrency("126650.5"), "126.650,50");
  assert.equal(formatInputCurrency(0), "0,00");
  assert.equal(formatInputCurrency(0, true), "");
  assert.equal(formatInputCurrency("", true), "");
  assert.equal(formatEditableNumber("126.650,50"), "126650,5");
  assert.equal(formatEditableNumber("0,00", true), "");
});

test("encodeUtf8Base64 y decodeUtf8Base64 preservan tildes, ñ, ° y $", () => {
  const original = JSON.stringify({
    etiqueta: "Liquidación Año 2026 · N° 1 ($ 126.650,00)",
    nota: "Niño / Aguinaldo"
  });
  const encoded = encodeUtf8Base64(original);
  const decoded = decodeUtf8Base64(encoded);
  assert.equal(decoded, original);
});

test("syncWithGitHub maneja 404 inicial, merge remoto+local, 409 conflict con retry y bloqueo isDemo", async () => {
  const cfg = {
    owner: "planning230289",
    repo: "vale-datos",
    branch: "main",
    path: "sueldo-valeria-sync.json",
    token: "test-token",
    lastSyncAt: "",
    pendingPush: false
  };
  const localState = {
    schemaVersion: 1,
    isDemo: false,
    config: { etiqueta: "Vale", fechaIngreso: "2022-03-15", antiguedadAnualPct: 1, diasColectivoDefault: 2, updatedAt: "2026-12-01T10:00:00.000Z" },
    escalas: [{ fechaVigencia: "2026-01-01", basicoHora: 4500, colectivoUnitario: 1200, updatedAt: "2026-12-01T10:00:00.000Z" }],
    semanas: [{ id: "2026-11-S1", anio: 2026, mes: 11, semanaNro: 1, fechaInicio: "2026-11-08", horas: 9, diasColectivo: 6, bono: 0, bonoNota: "", nota: "", pagada: false, fechaPago: "", updatedAt: "2026-12-01T10:00:00.000Z" }]
  };

  // 1. Bloqueo isDemo
  let fetchCalled = false;
  const demoRes = await syncWithGitHub(
    { ...localState, isDemo: true },
    { configOverride: cfg, persistConfig: false, fetchImpl: async () => { fetchCalled = true; } }
  );
  assert.equal(demoRes.skippedDemo, true);
  assert.equal(fetchCalled, false);

  // 2. Caso 404 inicial -> crea archivo con PUT
  let putBody = null;
  const res404 = await syncWithGitHub(localState, {
    configOverride: cfg,
    persistConfig: false,
    fetchImpl: async (_url, opts) => {
      if (opts.method === "GET") return { status: 404, ok: false };
      putBody = JSON.parse(opts.body);
      return { status: 201, ok: true, json: async () => ({ content: { sha: "sha-1" } }) };
    }
  });
  assert.equal(res404.synced, true);
  assert.equal(res404.pushed, true);
  assert.equal(putBody.sha, undefined);

  // 3. Caso merge remoto + local y 409 conflict con retry
  const remotePayload = {
    schemaVersion: 1,
    config: localState.config,
    escalas: localState.escalas,
    semanas: [{ id: "2026-11-S2", anio: 2026, mes: 11, semanaNro: 2, fechaInicio: "2026-11-15", horas: 9, diasColectivo: 6, bono: 0, bonoNota: "", nota: "", pagada: false, fechaPago: "", updatedAt: "2026-12-01T11:00:00.000Z" }]
  };
  let getCount = 0;
  let putCount = 0;
  const res409 = await syncWithGitHub(localState, {
    configOverride: cfg,
    persistConfig: false,
    fetchImpl: async (_url, opts) => {
      if (opts.method === "GET") {
        getCount += 1;
        return {
          status: 200,
          ok: true,
          json: async () => ({
            sha: getCount === 1 ? "sha-old" : "sha-new",
            content: encodeUtf8Base64(JSON.stringify(remotePayload))
          })
        };
      }
      putCount += 1;
      if (putCount === 1) return { status: 409, ok: false };
      return { status: 200, ok: true, json: async () => ({ content: { sha: "sha-final" } }) };
    }
  });
  assert.equal(getCount, 2);
  assert.equal(putCount, 2);
  assert.equal(res409.synced, true);
  assert.equal(res409.pushed, true);
  assert.equal(res409.state.semanas.length, 2);
});

test("recalcularNumeracionSemanas ordena cronologicamente, asigna S1..SN por mes y renumera al insertar fecha anterior", () => {
  const iniciales = [
    { id: "2026-12-S1", anio: 2026, mes: 12, semanaNro: 1, fechaInicio: "2026-12-13", horas: 9, diasColectivo: 2 },
    { id: "2026-11-S1", anio: 2026, mes: 11, semanaNro: 1, fechaInicio: "2026-11-29", horas: 8, diasColectivo: 2 }
  ];
  // Insertamos una fecha anterior dentro de diciembre (2026-12-06) y una con anio/mes desactualizado
  const conInsercion = [
    ...iniciales,
    { id: "2026-11-S9", anio: 2026, mes: 11, semanaNro: 9, fechaInicio: "2026-12-06", horas: 6, diasColectivo: 1 }
  ];

  const recalc = recalcularNumeracionSemanas(conInsercion);
  assert.equal(recalc.length, 3);
  assert.equal(recalc[0].id, "2026-11-S1");
  assert.equal(recalc[0].fechaInicio, "2026-11-29");
  assert.equal(recalc[1].id, "2026-12-S1");
  assert.equal(recalc[1].anio, 2026);
  assert.equal(recalc[1].mes, 12);
  assert.equal(recalc[1].semanaNro, 1);
  assert.equal(recalc[1].fechaInicio, "2026-12-06");
  assert.equal(recalc[2].id, "2026-12-S2");
  assert.equal(recalc[2].semanaNro, 2);
  assert.equal(recalc[2].fechaInicio, "2026-12-13");
});

test("liquidarSemana y resumirAdicionales soportan adicionales[] multiples y fallback legado", () => {
  const config = { fechaIngreso: "2022-03-15", antiguedadAnualPct: 1 };
  const escalas = [{ fechaVigencia: "2026-01-01", basicoHora: 4500, colectivoUnitario: 1200 }];

  // Múltiples adicionales
  const liqMulti = liquidarSemana(
    {
      anio: 2026,
      mes: 12,
      semanaNro: 1,
      fechaInicio: "2026-12-06",
      horas: 10,
      diasColectivo: 2,
      adicionales: [
        { concepto: "Premio", monto: 5000 },
        { concepto: "Viático", monto: 2000 }
      ]
    },
    config,
    escalas
  );
  assert.equal(liqMulti.bono, 7000);
  assert.equal(liqMulti.bonoNota, "Premio ($ 5.000) + Viático ($ 2.000)");
  assert.equal(liqMulti.adicionales.length, 2);
  // 4680 * 10 + 1200 * 2 + 7000 = 56200
  assert.equal(liqMulti.totalSemana, 56200);

  // Fallback legado sin adicionales
  const liqLegacy = liquidarSemana(
    {
      anio: 2026,
      mes: 12,
      semanaNro: 2,
      fechaInicio: "2026-12-13",
      horas: 10,
      diasColectivo: 2,
      bono: 3000,
      bonoNota: "Bono legado"
    },
    config,
    escalas
  );
  assert.equal(liqLegacy.bono, 3000);
  assert.equal(liqLegacy.bonoNota, "Bono legado");
  assert.equal(liqLegacy.totalSemana, 52200);

  // resumirAdicionales directo con array vacío usa fallback
  const resumenEmpty = resumirAdicionales([], 1500, "Extra");
  assert.equal(resumenEmpty.bono, 1500);
  assert.equal(resumenEmpty.bonoNota, "Extra");
});

test("validateAndNormalizePayload soporta pagoId opcional y mantiene compatibilidad hacia atras", () => {
  const payload = {
    schemaVersion: 1,
    config: { etiqueta: "Test", fechaIngreso: "2022-03-15", antiguedadAnualPct: 1, diasColectivoDefault: 2 },
    escalas: [{ fechaVigencia: "2026-01-01", basicoHora: 4500, colectivoUnitario: 1200 }],
    semanas: [
      { id: "2026-11-S1", anio: 2026, mes: 11, semanaNro: 1, fechaInicio: "2026-11-01", horas: 10, diasColectivo: 2, pagada: true, fechaPago: "2026-11-10", pagoId: "pago-20261110-120000" },
      { id: "2026-11-S2", anio: 2026, mes: 11, semanaNro: 2, fechaInicio: "2026-11-08", horas: 10, diasColectivo: 2, pagada: true, fechaPago: "2026-11-10" }
    ]
  };
  const norm = validateAndNormalizePayload(payload);
  assert.equal(norm.semanas[0].pagoId, "pago-20261110-120000");
  assert.equal(norm.semanas[1].pagoId, "");
});

test("agruparPagosCerrados agrupa por pagoId, fallback a fechaPago y sin-fecha, ordenado reciente primero", () => {
  const semanas = [
    { id: "2026-09-S1", anio: 2026, mes: 9, semanaNro: 1, fechaInicio: "2026-09-06", pagada: true, fechaPago: "", pagoId: "" },
    { id: "2026-10-S1", anio: 2026, mes: 10, semanaNro: 1, fechaInicio: "2026-10-04", pagada: true, fechaPago: "2026-10-31", pagoId: "" },
    { id: "2026-10-S2", anio: 2026, mes: 10, semanaNro: 2, fechaInicio: "2026-10-11", pagada: true, fechaPago: "2026-10-31", pagoId: "" },
    { id: "2026-11-S1", anio: 2026, mes: 11, semanaNro: 1, fechaInicio: "2026-11-01", pagada: true, fechaPago: "2026-12-04", pagoId: "pago-20261204-090000" },
    { id: "2026-11-S2", anio: 2026, mes: 11, semanaNro: 2, fechaInicio: "2026-11-08", pagada: true, fechaPago: "2026-12-04", pagoId: "pago-20261204-150000" },
    { id: "2026-11-S3", anio: 2026, mes: 11, semanaNro: 3, fechaInicio: "2026-11-15", pagada: false, fechaPago: "", pagoId: "" }
  ];

  const grupos = agruparPagosCerrados(semanas);
  assert.equal(grupos.length, 4);
  assert.equal(grupos[0].key, "pago-20261204-150000");
  assert.equal(grupos[1].key, "pago-20261204-090000");
  assert.equal(grupos[2].key, "fecha:2026-10-31");
  assert.equal(grupos[2].semanas.length, 2);
  assert.equal(grupos[3].key, "sin-fecha");
});
