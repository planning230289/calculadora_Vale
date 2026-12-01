/**
 * js/format.js
 * Utilidades puras de parseo y formateo numérico en formato es-AR
 * (separador de miles ".", separador decimal ",").
 * Sin dependencias del DOM.
 */

/**
 * Parsea una cadena en formato es-AR o numérico estándar a número finito >= 0.
 * Ejemplos válidos: "126.650,50", "126.650", "126650.5", "$ 126.650,00", "".
 * Valores negativos o inválidos devuelven 0.
 * @param {string | number | null | undefined} value
 * @returns {number}
 */
export function parseFormattedNumber(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? value : 0;
  }
  if (typeof value !== "string") return 0;

  let str = value.replace(/[$\s\u00A0]/g, "");
  if (!str || str.startsWith("-")) return 0;

  if (str.includes(",")) {
    // Formato es-AR: "." son miles y "," es decimal
    str = str.replace(/\./g, "").replace(",", ".");
  } else if (str.includes(".")) {
    // Sin coma: distinguir separador de miles (ej. "126.650" o "1.234.567") de decimal ("126650.5")
    const dotCount = (str.match(/\./g) || []).length;
    if (/^[1-9]\d{0,2}(\.\d{3})+$/.test(str) || dotCount > 1) {
      str = str.replace(/\./g, "");
    }
  }

  const num = Number(str);
  return Number.isFinite(num) && num >= 0 ? num : 0;
}

/**
 * Formatea un número o cadena numérica para mostrar en un input en formato es-AR ("126.650,00").
 * Si allowEmptyZero es true y el valor es 0 o vacío, devuelve "".
 * @param {string | number | null | undefined} value
 * @param {boolean} [allowEmptyZero=false]
 * @returns {string}
 */
export function formatInputCurrency(value, allowEmptyZero = false) {
  if (allowEmptyZero && (value === "" || value === null || value === undefined)) {
    return "";
  }
  const num = parseFormattedNumber(value);
  if (allowEmptyZero && num === 0) {
    return "";
  }
  return num.toLocaleString("es-AR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

/**
 * Formatea un número para edición limpia al enfocar un input (ej. 126650,5 o 126650).
 * @param {string | number | null | undefined} value
 * @param {boolean} [allowEmptyZero=false]
 * @returns {string}
 */
export function formatEditableNumber(value, allowEmptyZero = false) {
  if (value === "" || value === null || value === undefined) {
    return "";
  }
  const num = parseFormattedNumber(value);
  if (allowEmptyZero && num === 0) {
    return "";
  }
  return String(num).replace(".", ",");
}
