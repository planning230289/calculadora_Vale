/**
 * js/demo.js
 * Datos 100% ficticios para probar la aplicación en Modo Demo.
 * No contiene datos personales reales.
 */

export function crearDatosDemo() {
  const ahora = new Date().toISOString();
  const anioActual = new Date().getFullYear();
  const mesActual = new Date().getMonth() + 1;
  const mesAnterior = mesActual === 1 ? 12 : mesActual - 1;
  const anioAnterior = mesActual === 1 ? anioActual - 1 : anioActual;

  const pad = (n) => String(n).padStart(2, "0");
  const idAnt = (s) => `${anioAnterior}-${pad(mesAnterior)}-S${s}`;
  const idAct = (s) => `${anioActual}-${pad(mesActual)}-S${s}`;

  return {
    schemaVersion: 1,
    isDemo: true,
    config: {
      etiqueta: "Ejemplo Ficticio S.A.",
      fechaIngreso: `${anioActual - 3}-04-10`,
      antiguedadAnualPct: 1,
      diasColectivoDefault: 2,
      updatedAt: ahora
    },
    escalas: [
      {
        fechaVigencia: `${anioActual - 1}-09-01`,
        basicoHora: 4200,
        colectivoUnitario: 1100,
        updatedAt: ahora
      },
      {
        fechaVigencia: `${anioActual}-01-01`,
        basicoHora: 4850,
        colectivoUnitario: 1350,
        updatedAt: ahora
      }
    ],
    semanas: [
      {
        id: idAnt(1),
        anio: anioAnterior,
        mes: mesAnterior,
        semanaNro: 1,
        fechaInicio: `${anioAnterior}-${pad(mesAnterior)}-03`,
        horas: 14,
        diasColectivo: 2,
        nota: "Semana regular de prueba",
        pagada: true,
        updatedAt: ahora
      },
      {
        id: idAnt(2),
        anio: anioAnterior,
        mes: mesAnterior,
        semanaNro: 2,
        fechaInicio: `${anioAnterior}-${pad(mesAnterior)}-10`,
        horas: 16,
        diasColectivo: 2,
        nota: "Incluye 2 hs extra de ejemplo",
        pagada: true,
        updatedAt: ahora
      },
      {
        id: idAct(1),
        anio: anioActual,
        mes: mesActual,
        semanaNro: 1,
        fechaInicio: `${anioActual}-${pad(mesActual)}-02`,
        horas: 15,
        diasColectivo: 2,
        nota: "Primera semana del mes",
        pagada: true,
        updatedAt: ahora
      },
      {
        id: idAct(2),
        anio: anioActual,
        mes: mesActual,
        semanaNro: 2,
        fechaInicio: `${anioActual}-${pad(mesActual)}-09`,
        horas: 12.5,
        diasColectivo: 2,
        nota: "Media jornada el viernes",
        pagada: false,
        updatedAt: ahora
      }
    ]
  };
}
