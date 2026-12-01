/**
 * js/receipt-image.js
 * Generador de comprobante visual en PNG usando <canvas> 100% offline.
 * Sin dependencias externas.
 */

function formatARSImage(valor) {
  const num = Number(valor) || 0;
  return "$ " + num.toLocaleString("es-AR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/**
 * Genera una imagen PNG (Blob) con la tabla desagregada de liquidación.
 * @param {object} receiptData
 * @returns {Promise<Blob>}
 */
export async function generateReceiptPngBlob(receiptData) {
  const width = 960;
  const padX = 28;
  const contentW = width - padX * 2;
  const headerH = 92;
  const tableHeaderH = 40;
  const rowH = 38;
  const bonoHeaderH = 34;
  const bonoRowH = 34;

  const filas = Array.isArray(receiptData?.filas) ? receiptData.filas : [];
  const bonos = Array.isArray(receiptData?.bonos) ? receiptData.bonos : [];
  const resumen = receiptData?.resumen || {};

  const hasBonos = bonos.length > 0;
  const bonosBlockH = hasBonos ? 16 + bonoHeaderH + bonos.length * bonoRowH : 0;

  const summaryRowsCount = 5 + (Number(resumen.totalBonos) > 0 ? 1 : 0);
  const summaryH = 24 + summaryRowsCount * 30 + 18;

  const height = 20 + headerH + 16 + tableHeaderH + Math.max(1, filas.length) * rowH + bonosBlockH + 16 + summaryH + 24;

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("No se pudo inicializar el contexto 2D del canvas.");
  }

  const fontBase = 'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

  // Fondo general
  ctx.fillStyle = "#f4f6f9";
  ctx.fillRect(0, 0, width, height);

  // Tarjeta contenedora
  drawRoundedRect(ctx, 12, 12, width - 24, height - 24, 16);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "#cbd5e1";
  ctx.stroke();

  // Encabezado
  let y = 24;
  drawRoundedRect(ctx, padX, y, contentW, headerH, 12);
  const grad = ctx.createLinearGradient(padX, y, padX + contentW, y + headerH);
  grad.addColorStop(0, "#0f766e");
  grad.addColorStop(1, "#1e3a8a");
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.fillStyle = "#ffffff";
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.font = `700 24px ${fontBase}`;
  ctx.fillText(String(receiptData?.titulo || "Liquidación Laboral"), padX + 20, y + 32, contentW - 40);

  ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
  ctx.font = `500 16px ${fontBase}`;
  ctx.fillText(String(receiptData?.subtitulo || "Detalle de pago"), padX + 20, y + 64, contentW - 40);

  y += headerH + 16;

  // Columnas de la tabla: Fecha | Básico+Ant | Hs | Subt. Hs | Col. | Subt. Col. | Total
  const cols = [
    { label: "Fecha", width: 100, align: "left" },
    { label: "Básico+Ant", width: 150, align: "right" },
    { label: "Hs", width: 70, align: "right" },
    { label: "Subt. Hs", width: 155, align: "right" },
    { label: "Col.", width: 65, align: "right" },
    { label: "Subt. Col.", width: 155, align: "right" },
    { label: "Total", width: contentW - (100 + 150 + 70 + 155 + 65 + 155), align: "right" }
  ];

  // Cabecera de tabla
  ctx.fillStyle = "#eef2f6";
  ctx.fillRect(padX, y, contentW, tableHeaderH);
  ctx.strokeStyle = "#cbd5e1";
  ctx.beginPath();
  ctx.moveTo(padX, y + tableHeaderH);
  ctx.lineTo(padX + contentW, y + tableHeaderH);
  ctx.stroke();

  ctx.fillStyle = "#334155";
  ctx.font = `700 14px ${fontBase}`;
  let colX = padX;
  for (const col of cols) {
    ctx.textAlign = col.align;
    const textX = col.align === "left" ? colX + 10 : colX + col.width - 10;
    ctx.fillText(col.label, textX, y + tableHeaderH / 2);
    colX += col.width;
  }

  y += tableHeaderH;

  // Filas de semanas
  if (filas.length === 0) {
    ctx.fillStyle = "#64748b";
    ctx.font = `500 14px ${fontBase}`;
    ctx.textAlign = "left";
    ctx.fillText("Sin semanas para mostrar.", padX + 10, y + rowH / 2);
    y += rowH;
  } else {
    filas.forEach((f, idx) => {
      if (idx % 2 === 1) {
        ctx.fillStyle = "#f8fafc";
        ctx.fillRect(padX, y, contentW, rowH);
      }

      const values = [
        String(f.fecha),
        formatARSImage(f.valorHora),
        String(f.horas),
        formatARSImage(f.subtotalHoras),
        String(f.colectivos),
        formatARSImage(f.subtotalCol),
        formatARSImage(f.totalSinBono)
      ];

      let cx = padX;
      cols.forEach((col, cIdx) => {
        ctx.textAlign = col.align;
        const tx = col.align === "left" ? cx + 10 : cx + col.width - 10;
        const isTotal = cIdx === cols.length - 1;
        ctx.fillStyle = isTotal ? "#0f766e" : "#0f172a";
        ctx.font = isTotal ? `700 14px ${fontBase}` : `500 14px ${fontBase}`;
        ctx.fillText(values[cIdx], tx, y + rowH / 2, col.width - 16);
        cx += col.width;
      });

      ctx.strokeStyle = "#e2e8f0";
      ctx.beginPath();
      ctx.moveTo(padX, y + rowH);
      ctx.lineTo(padX + contentW, y + rowH);
      ctx.stroke();

      y += rowH;
    });
  }

  // Bloque aparte de Bonos / Aguinaldos
  if (hasBonos) {
    y += 16;
    ctx.fillStyle = "#b45309";
    ctx.font = `700 15px ${fontBase}`;
    ctx.textAlign = "left";
    ctx.fillText("Bonos / Aguinaldos incluidos", padX + 4, y + bonoHeaderH / 2);
    y += bonoHeaderH;

    for (const b of bonos) {
      drawRoundedRect(ctx, padX, y + 2, contentW, bonoRowH - 4, 8);
      ctx.fillStyle = "#fef3c7";
      ctx.fill();
      ctx.strokeStyle = "#f59e0b";
      ctx.stroke();

      ctx.fillStyle = "#78350f";
      ctx.font = `600 14px ${fontBase}`;
      ctx.textAlign = "left";
      ctx.fillText(`${b.fecha} · ${b.motivo}`, padX + 12, y + bonoRowH / 2, contentW - 210);

      ctx.fillStyle = "#b45309";
      ctx.font = `700 14px ${fontBase}`;
      ctx.textAlign = "right";
      ctx.fillText(formatARSImage(b.monto), padX + contentW - 12, y + bonoRowH / 2);

      y += bonoRowH;
    }
  }

  // Pie de resumen
  y += 16;
  drawRoundedRect(ctx, padX, y, contentW, summaryH, 12);
  ctx.fillStyle = "#eef2f6";
  ctx.fill();
  ctx.strokeStyle = "#cbd5e1";
  ctx.stroke();

  const summaryItems = [
    [`Total Horas (${resumen.totalHoras ?? 0} hs)`, formatARSImage(resumen.subtotalHoras), false],
    [`Total Colectivos (${resumen.totalColectivos ?? 0} col.)`, formatARSImage(resumen.subtotalColectivos), false],
    ["Subtotal Semanas (sin bonos)", formatARSImage(resumen.subtotalSemanas), false]
  ];
  if (Number(resumen.totalBonos) > 0) {
    summaryItems.push(["Bonos / Aguinaldos", formatARSImage(resumen.totalBonos), false]);
  }
  summaryItems.push(["Suma exacta", formatARSImage(resumen.sumaExacta), false]);
  summaryItems.push(["Total redondeado (a $ 100)", formatARSImage(resumen.totalRedondeado), true]);

  let sy = y + 22;
  for (const [label, val, highlight] of summaryItems) {
    ctx.textAlign = "left";
    ctx.fillStyle = highlight ? "#0f172a" : "#334155";
    ctx.font = highlight ? `800 17px ${fontBase}` : `500 14px ${fontBase}`;
    ctx.fillText(label, padX + 16, sy);

    ctx.textAlign = "right";
    ctx.fillStyle = highlight ? "#0f766e" : "#0f172a";
    ctx.font = highlight ? `800 18px ${fontBase}` : `700 14px ${fontBase}`;
    ctx.fillText(val, padX + contentW - 16, sy);

    sy += 30;
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error("No se pudo generar la imagen PNG."));
      }
    }, "image/png");
  });
}
