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
  redondearMultiplo100
} from "../js/calc.js";
import { validateAndNormalizePayload } from "../js/storage.js";
import {
  formatEditableNumber,
  formatInputCurrency,
  parseFormattedNumber
} from "../js/format.js";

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
