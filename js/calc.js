/**
 * js/calc.js
 * Motor puro de cálculo salarial con paridad 1:1 con Excel.
 * Sin efectos secundarios ni dependencias del DOM.
 */

/**
 * Parsea una fecha ISO "YYYY-MM-DD" en componentes numéricos sin desfase horario.
 * @param {string} fechaStr
 * @returns {{ anio: number, mes: number, dia: number } | null}
 */
export function parsearFechaISO(fechaStr) {
  if (typeof fechaStr !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fechaStr.trim());
  if (!match) return null;
  const anio = Number(match[1]);
  const mes = Number(match[2]);
  const dia = Number(match[3]);
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return null;
  const dt = new Date(Date.UTC(anio, mes - 1, dia));
  if (
    dt.getUTCFullYear() !== anio ||
    dt.getUTCMonth() + 1 !== mes ||
    dt.getUTCDate() !== dia
  ) {
    return null;
  }
  return { anio, mes, dia };
}

/**
 * Construye una fecha de referencia "YYYY-MM-DD" para una semana.
 * Si se provee fechaInicio válida, la utiliza; de lo contrario usa el último día del mes/año
 * o el día 1? Por consistencia determinista cuando no hay fechaInicio, usa el día 1 del mes.
 * @param {number} anio
 * @param {number} mes
 * @param {string} [fechaInicio]
 * @returns {string}
 */
export function resolverFechaReferencia(anio, mes, fechaInicio = "") {
  if (parsearFechaISO(fechaInicio)) {
    return fechaInicio.trim();
  }
  const mm = String(mes).padStart(2, "0");
  return `${anio}-${mm}-01`;
}

/**
 * Calcula años completos de antigüedad por aniversario exacto (mes, día).
 * @param {string} fechaIngreso - "YYYY-MM-DD"
 * @param {string} fechaReferencia - "YYYY-MM-DD"
 * @returns {number}
 */
export function calcularAniosAntiguedad(fechaIngreso, fechaReferencia) {
  const ing = parsearFechaISO(fechaIngreso);
  const ref = parsearFechaISO(fechaReferencia);
  if (!ing || !ref) return 0;

  let anios = ref.anio - ing.anio;
  if (ref.mes < ing.mes || (ref.mes === ing.mes && ref.dia < ing.dia)) {
    anios -= 1;
  }
  return Math.max(0, anios);
}

/**
 * Calcula el porcentaje total de antigüedad según años cumplidos y % anual configurado.
 * @param {string} fechaIngreso
 * @param {string} fechaReferencia
 * @param {number} antiguedadAnualPct
 * @returns {{ anios: number, porcentaje: number }}
 */
export function calcularAntiguedad(fechaIngreso, fechaReferencia, antiguedadAnualPct = 1) {
  const anios = calcularAniosAntiguedad(fechaIngreso, fechaReferencia);
  const pctAnual = Number(antiguedadAnualPct) || 0;
  const porcentaje = Number((anios * pctAnual).toFixed(6));
  return { anios, porcentaje };
}

/**
 * Obtiene la escala salarial vigente para una fecha de referencia.
 * Selecciona la escala cuya fechaVigencia <= fechaReferencia más reciente.
 * @param {Array<{ fechaVigencia: string, basicoHora: number, colectivoUnitario: number }>} escalas
 * @param {string} fechaReferencia
 * @returns {{ fechaVigencia: string, basicoHora: number, colectivoUnitario: number } | null}
 */
export function obtenerEscalaVigente(escalas, fechaReferencia) {
  if (!Array.isArray(escalas) || escalas.length === 0) return null;
  if (!parsearFechaISO(fechaReferencia)) return null;

  const ordenadas = [...escalas]
    .filter((e) => e && parsearFechaISO(e.fechaVigencia))
    .sort((a, b) => a.fechaVigencia.localeCompare(b.fechaVigencia));

  let vigente = null;
  for (const escala of ordenadas) {
    if (escala.fechaVigencia <= fechaReferencia) {
      vigente = escala;
    } else {
      break;
    }
  }
  return vigente;
}

/**
 * Calcula el valor hora total con antigüedad (paridad Excel ROUNDUP(..., 0)).
 * @param {number} basico
 * @param {number} antiguedadPct - Porcentaje acumulado (ej. 4 para 4%)
 * @returns {number}
 */
export function calcularValorHoraTotal(basico, antiguedadPct) {
  const b = Number(basico) || 0;
  const a = Number(antiguedadPct) || 0;
  if (b <= 0) return 0;
  return Math.ceil(Number((b * (1 + a / 100)).toFixed(6)));
}

/**
 * Calcula el total semanal redondeado hacia arriba al entero (paridad Excel ROUNDUP(..., 0)).
 * @param {number} valorHoraTotal
 * @param {number} horas
 * @param {number} colectivoUnitario
 * @param {number} diasColectivo
 * @param {number} [bono=0]
 * @returns {{ subtotalHoras: number, totalColectivos: number, bono: number, totalSemana: number }}
 */
export function calcularTotalSemana(valorHoraTotal, horas, colectivoUnitario, diasColectivo, bono = 0) {
  const vh = Number(valorHoraTotal) || 0;
  const h = Math.max(0, Number(horas) || 0);
  const cu = Math.max(0, Number(colectivoUnitario) || 0);
  const dc = Math.max(0, Number(diasColectivo) || 0);
  const b = Math.max(0, Number(bono) || 0);

  const subtotalHoras = Number((vh * h).toFixed(6));
  const totalColectivos = Number((cu * dc).toFixed(6));
  const bonoVal = Number(b.toFixed(6));
  const totalSemana = Math.ceil(Number((subtotalHoras + totalColectivos + bonoVal).toFixed(6)));

  return {
    subtotalHoras,
    totalColectivos,
    bono: bonoVal,
    totalSemana
  };
}

/**
 * Redondea un monto positivo hacia arriba al múltiplo de 100 más cercano (paridad Excel CEILING.MATH(valor, 100)).
 * @param {number} valor
 * @returns {number}
 */
export function redondearMultiplo100(valor) {
  const num = Number(valor) || 0;
  return num > 0 ? Math.ceil(Number((num / 100).toFixed(6))) * 100 : 0;
}

/**
 * Calcula el total mensual con redondeo a la centena superior (paridad Excel CEILING.MATH(suma, 100)).
 * @param {number} sumaSemanas
 * @returns {number}
 */
export function calcularTotalMensual(sumaSemanas) {
  return redondearMultiplo100(sumaSemanas);
}

/**
 * Formatea un monto de forma limpia para resúmenes de adicionales (es-AR).
 * @param {number} monto
 * @returns {string}
 */
function formatearMontoAdicional(monto) {
  const num = Number(monto) || 0;
  const esEntero = Math.abs(num - Math.round(num)) < 1e-6;
  return "$ " + num.toLocaleString("es-AR", {
    minimumFractionDigits: esEntero ? 0 : 2,
    maximumFractionDigits: 2
  });
}

/**
 * Normaliza un array de adicionales [{ concepto, monto }] y calcula bono + bonoNota resumido.
 * Si adicionales está vacío o no existe, mantiene el fallback legado (bono, bonoNota).
 * @param {Array<{ concepto?: string, monto?: number }> | undefined} adicionales
 * @param {number} [bonoFallback=0]
 * @param {string} [bonoNotaFallback=""]
 * @returns {{ adicionales: Array<{ concepto: string, monto: number }>, bono: number, bonoNota: string }}
 */
export function resumirAdicionales(adicionales, bonoFallback = 0, bonoNotaFallback = "") {
  if (Array.isArray(adicionales)) {
    const limpios = [];
    for (const item of adicionales) {
      if (!item || typeof item !== "object") continue;
      const monto = Number(item.monto);
      if (!Number.isFinite(monto) || monto <= 0) continue;
      const concepto = typeof item.concepto === "string" ? item.concepto.trim().slice(0, 80) : "";
      limpios.push({
        concepto,
        monto: Number(monto.toFixed(6))
      });
    }

    if (limpios.length > 0) {
      const totalBono = Number(limpios.reduce((acc, it) => acc + it.monto, 0).toFixed(6));
      const bonoNota = limpios
        .map((it) => {
          const nombre = it.concepto || "Adicional";
          return `${nombre} (${formatearMontoAdicional(it.monto)})`;
        })
        .join(" + ")
        .slice(0, 120);

      return {
        adicionales: limpios,
        bono: totalBono,
        bonoNota
      };
    }
  }

  const bonoNum = Number(bonoFallback);
  const bono = Number.isFinite(bonoNum) && bonoNum > 0 ? Number(bonoNum.toFixed(6)) : 0;
  const bonoNota = typeof bonoNotaFallback === "string" ? bonoNotaFallback.trim().slice(0, 120) : "";
  return {
    adicionales: [],
    bono,
    bonoNota
  };
}

/**
 * Liquida una semana completa integrando configuración, escala vigente y parámetros de la semana.
 * @param {object} semana
 * @param {object} config
 * @param {Array} escalas
 * @returns {object}
 */
export function liquidarSemana(semana, config, escalas) {
  const anio = Number(semana.anio);
  const mes = Number(semana.mes);
  const fechaRef = resolverFechaReferencia(anio, mes, semana.fechaInicio || "");
  const escala = obtenerEscalaVigente(escalas, fechaRef);

  const { anios, porcentaje } = calcularAntiguedad(
    config?.fechaIngreso || "",
    fechaRef,
    config?.antiguedadAnualPct ?? 1
  );

  const basicoHora = escala ? Number(escala.basicoHora) || 0 : 0;
  const colectivoUnitario = escala ? Number(escala.colectivoUnitario) || 0 : 0;
  const valorHoraTotal = calcularValorHoraTotal(basicoHora, porcentaje);
  const horas = Math.max(0, Number(semana.horas) || 0);
  const diasColectivo = Math.max(0, Number(semana.diasColectivo) || 0);
  const resumenAdic = resumirAdicionales(semana.adicionales, semana.bono, semana.bonoNota);

  const { subtotalHoras, totalColectivos, bono, totalSemana } = calcularTotalSemana(
    valorHoraTotal,
    horas,
    colectivoUnitario,
    diasColectivo,
    resumenAdic.bono
  );

  return {
    fechaReferencia: fechaRef,
    escalaVigente: escala,
    aniosAntiguedad: anios,
    antiguedadPct: porcentaje,
    basicoHora,
    valorHoraTotal,
    colectivoUnitario,
    horas,
    diasColectivo,
    subtotalHoras,
    totalColectivos,
    bono,
    bonoNota: resumenAdic.bonoNota,
    adicionales: resumenAdic.adicionales,
    totalSemana
  };
}

/**
 * Calcula el Aguinaldo (SAC) para un año y semestre (1: Ene-Jun, 2: Jul-Dic).
 * Toma la mayor remuneración mensual incluyendo colectivos (totalConColectivos) del semestre
 * y calcula el 50% redondeado hacia arriba al múltiplo de 100.
 * @param {Array} semanas
 * @param {object} config
 * @param {Array} escalas
 * @param {number} anio
 * @param {1 | 2} semestre
 * @returns {object}
 */
export function calcularAguinaldoSAC(semanas, config, escalas, anio, semestre) {
  const mesInicio = semestre === 1 ? 1 : 7;
  const mesFin = semestre === 1 ? 6 : 12;
  const porMes = new Map();

  for (const s of semanas || []) {
    if (s.anio !== anio || s.mes < mesInicio || s.mes > mesFin) continue;
    const calc = liquidarSemana(s, config, escalas);
    const prev = porMes.get(s.mes) || { mes: s.mes, remunerativo: 0, totalConColectivos: 0 };
    prev.remunerativo = Number((prev.remunerativo + calc.subtotalHoras + calc.bono).toFixed(6));
    prev.totalConColectivos = Number((prev.totalConColectivos + calc.totalSemana).toFixed(6));
    porMes.set(s.mes, prev);
  }

  let mejorMes = null;
  for (const info of porMes.values()) {
    if (
      !mejorMes ||
      info.totalConColectivos > mejorMes.totalConColectivos ||
      (info.totalConColectivos === mejorMes.totalConColectivos && info.mes > mejorMes.mes)
    ) {
      mejorMes = info;
    }
  }

  const remuneracionMaxima = mejorMes ? Math.ceil(mejorMes.remunerativo) : 0;
  const referenciaConColectivos = mejorMes ? Math.ceil(mejorMes.totalConColectivos) : 0;
  const aguinaldoExacto = mejorMes ? Number((referenciaConColectivos / 2).toFixed(2)) : 0;
  const aguinaldoRedondeado = redondearMultiplo100(aguinaldoExacto);

  return {
    anio,
    semestre,
    mejorMes: mejorMes ? mejorMes.mes : null,
    remuneracionMaxima,
    referenciaConColectivos,
    aguinaldoExacto,
    aguinaldoRedondeado
  };
}

/**
 * Genera el ID canónico de una semana: "YYYY-MM-SN".
 * @param {number} anio
 * @param {number} mes
 * @param {number} semanaNro
 * @returns {string}
 */
export function generarIdSemana(anio, mes, semanaNro) {
  const mm = String(Number(mes)).padStart(2, "0");
  return `${Number(anio)}-${mm}-S${Number(semanaNro)}`;
}

/**
 * Recalcula cronológicamente anio, mes, semanaNro e id para todas las semanas.
 * - Si una semana tiene fechaInicio válida, deriva anio y mes desde esa fecha.
 * - Si por legado no tiene fechaInicio, mantiene sus anio y mes existentes.
 * - Ordena cronológicamente por fechaInicio (o fallback anio-mes-semanaNro).
 * - Asigna semanaNro secuencial dentro de cada (anio, mes) (1, 2, 3...) y recalcula id.
 * @param {Array} semanas
 * @returns {Array}
 */
export function recalcularNumeracionSemanas(semanas) {
  if (!Array.isArray(semanas)) return [];

  const preparadas = semanas
    .filter((s) => s && typeof s === "object")
    .map((s) => {
      const fechaTrim = typeof s.fechaInicio === "string" ? s.fechaInicio.trim() : "";
      const parsed = parsearFechaISO(fechaTrim);
      const anio = parsed ? parsed.anio : Math.trunc(Number(s.anio)) || 0;
      const mes = parsed ? parsed.mes : Math.trunc(Number(s.mes)) || 0;
      const semanaNroOrig = Math.trunc(Number(s.semanaNro ?? s.numeroSemana)) || 1;
      return {
        ...s,
        anio,
        mes,
        fechaInicio: parsed ? fechaTrim : "",
        _sortFecha: parsed ? fechaTrim : resolverFechaReferencia(anio, mes, ""),
        _origSem: semanaNroOrig
      };
    });

  preparadas.sort((a, b) => {
    const cmpFecha = a._sortFecha.localeCompare(b._sortFecha);
    if (cmpFecha !== 0) return cmpFecha;
    if (a.anio !== b.anio) return a.anio - b.anio;
    if (a.mes !== b.mes) return a.mes - b.mes;
    if (a._origSem !== b._origSem) return a._origSem - b._origSem;
    return String(a.id || "").localeCompare(String(b.id || ""));
  });

  const contadores = new Map();
  return preparadas.map((item) => {
    const key = `${item.anio}-${String(item.mes).padStart(2, "0")}`;
    const nro = (contadores.get(key) || 0) + 1;
    contadores.set(key, nro);

    const { _sortFecha, _origSem, ...clean } = item;
    const updated = {
      ...clean,
      anio: item.anio,
      mes: item.mes,
      semanaNro: nro,
      id: generarIdSemana(item.anio, item.mes, nro)
    };
    if ("numeroSemana" in clean) {
      updated.numeroSemana = nro;
    }
    return updated;
  });
}
