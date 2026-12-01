"""Puente bidireccional de sincronización entre Excel (SueldoValeria) y JSON.

Permite exportar datos desde `1.1-Archivo Personal.xlsx` (hoja `SueldoValeria`)
hacia `sueldo-valeria-sync.json` (schemaVersion 1) y sincronizar cambios de
forma idempotente (Last-Write-Wins por `updatedAt`) preservando intactas las
demás hojas del libro Excel y generando backup obligatorio previo.
"""

from __future__ import annotations

import argparse
from datetime import date, datetime, timezone
from decimal import Decimal, ROUND_CEILING, InvalidOperation
import json
import logging
from pathlib import Path
import re
import shutil
import sys
from typing import Any

import openpyxl
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.utils.exceptions import InvalidFileException

SCHEMA_VERSION = 1
TARGET_SHEET = "SueldoValeria"
DEFAULT_EXCEL = Path("1.1-Archivo Personal.xlsx")
DEFAULT_JSON = Path("sueldo-valeria-sync.json")
DEFAULT_BACKUP_DIR = Path("backups")

FORMULA_MULT_RE = re.compile(
    r"^\s*=\s*(\d+(?:\.\d+)?)\s*(?:/\s*(\d+(?:\.\d+)?))?\s*\*\s*(\d+)\s*$"
)
HEADER_COLECTIVO_DIAS_RE = re.compile(r"\((\d+)\)")

LOGGER = logging.getLogger("sync_excel")


def configure_logging(verbose: bool = False) -> None:
    """Configura logging estructurado en stdout/stderr."""
    level = logging.DEBUG if verbose else logging.INFO
    handler = logging.StreamHandler(sys.stdout)
    formatter = logging.Formatter(
        fmt="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
        datefmt="%Y-%m-%dT%H:%M:%S",
    )
    handler.setFormatter(formatter)
    LOGGER.handlers.clear()
    LOGGER.addHandler(handler)
    LOGGER.setLevel(level)


def to_decimal(value: Any, default: Decimal = Decimal("0")) -> Decimal:
    """Convierte un valor numérico a Decimal de forma segura."""
    if value is None or value == "":
        return default
    if isinstance(value, Decimal):
        return value
    try:
        return Decimal(str(value))
    except (InvalidOperation, ValueError, TypeError):
        return default


def decimal_to_number(value: Decimal) -> int | float:
    """Convierte Decimal a int si es entero exacto, o float si tiene decimales."""
    if value == value.to_integral_value():
        return int(value)
    return float(value)


def to_date(value: Any) -> date | None:
    """Normaliza datetime/date/str ISO a `datetime.date`."""
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        try:
            return date.fromisoformat(text[:10])
        except ValueError:
            return None
    return None


def now_utc_iso() -> str:
    """Retorna timestamp actual en UTC ISO-8601."""
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def calcular_antiguedad_anios(fecha_ingreso: date, fecha_referencia: date | None = None) -> int:
    """Calcula antigüedad en años completos por aniversario exacto (paridad 1:1 con js/calc.js)."""
    ref = fecha_referencia or date.today()
    anios = (ref.year - fecha_ingreso.year) - (
        1 if (ref.month, ref.day) < (fecha_ingreso.month, fecha_ingreso.day) else 0
    )
    return max(0, anios)


def calcular_basico_con_antiguedad(basico_hora: Decimal, antiguedad_anios: int) -> Decimal:
    """Replica `=ROUNDUP(E + E*(Antigüedad/100), 0)` con ROUND_CEILING."""
    total = basico_hora + (basico_hora * Decimal(antiguedad_anios) / Decimal(100))
    return total.to_integral_value(rounding=ROUND_CEILING)


def calcular_total_semana(
    basico_con_antiguedad: Decimal,
    horas: Decimal,
    colectivos_total: Decimal,
    bono: Decimal = Decimal("0"),
) -> Decimal:
    """Replica `=ROUNDUP((P + O + bono), 0)` con ROUND_CEILING."""
    pago_horas = basico_con_antiguedad * horas
    bono_val = bono if bono > 0 else Decimal("0")
    return (pago_horas + colectivos_total + bono_val).to_integral_value(rounding=ROUND_CEILING)


def calcular_total_mes(totales_semanales: list[Decimal]) -> Decimal:
    """Replica `=_xlfn.CEILING.MATH(SUM(Q2:Q...), 100)`."""
    suma = sum(totales_semanales, Decimal("0"))
    if suma <= 0:
        return Decimal("0")
    return (suma / Decimal(100)).to_integral_value(rounding=ROUND_CEILING) * Decimal(100)


def parse_colectivo_escala(formula_val: Any, cached_val: Any) -> tuple[Decimal, int, Decimal]:
    """Deduce `(colectivoUnitario, colectivoDias, colectivoTotal)` desde columna F.

    Si `formula_val` tiene forma `=1890*6` o `=2600/2*3`, extrae el valor
    unitario y los días. Si es valor directo, usa `colectivoDias = 6` por defecto.
    """
    cached_dec = to_decimal(cached_val, Decimal("0"))

    if isinstance(formula_val, str) and formula_val.startswith("="):
        match = FORMULA_MULT_RE.match(formula_val)
        if match:
            num = Decimal(match.group(1))
            den = Decimal(match.group(2)) if match.group(2) else Decimal("1")
            dias = int(match.group(3))
            unitario = (num / den).quantize(Decimal("0.01"))
            if unitario == unitario.to_integral_value():
                unitario = unitario.to_integral_value()
            total = (unitario * Decimal(dias)) if cached_dec == 0 else cached_dec
            return unitario, dias, total

    dias_default = 6
    total_val = cached_dec if cached_dec > 0 else to_decimal(formula_val, Decimal("0"))
    unitario_default = (total_val / Decimal(dias_default)).quantize(Decimal("0.01"))
    if unitario_default == unitario_default.to_integral_value():
        unitario_default = unitario_default.to_integral_value()
    return unitario_default, dias_default, total_val


class _RowGrid:
    """Acceso O(1) en memoria sobre filas leídas en una sola pasada con read_only=True."""

    def __init__(self, rows: list[tuple[Any, ...]]) -> None:
        self._rows = rows
        self.max_row = len(rows)

    def cell_value(self, row: int, col: int) -> Any:
        """Retorna el valor (1-indexed) o None si está fuera de rango."""
        if row < 1 or row > self.max_row or col < 1:
            return None
        row_tuple = self._rows[row - 1]
        if col > len(row_tuple):
            return None
        return row_tuple[col - 1]


def _load_sheet_grid(ws: Any) -> _RowGrid:
    """Carga todas las filas de una hoja read_only en una única pasada secuencial."""
    rows = list(ws.iter_rows(values_only=True))
    return _RowGrid(rows)


def _parse_escalas(
    ws_formula: _RowGrid,
    ws_val: _RowGrid,
    antiguedad_anios: int,
    timestamp_iso: str,
) -> list[dict[str, Any]]:
    """Extrae escalas salariales desde `D2:G...`."""
    escalas_por_fecha: dict[str, dict[str, Any]] = {}
    row = 2
    while row <= ws_formula.max_row:
        fecha = to_date(ws_val.cell_value(row, 4) or ws_formula.cell_value(row, 4))
        if fecha is None:
            break
        basico = to_decimal(ws_val.cell_value(row, 5) or ws_formula.cell_value(row, 5))
        f_formula = ws_formula.cell_value(row, 6)
        f_cached = ws_val.cell_value(row, 6)
        unitario, dias, col_total = parse_colectivo_escala(f_formula, f_cached)
        basico_ant = to_decimal(ws_val.cell_value(row, 7))
        if basico_ant <= 0:
            basico_ant = calcular_basico_con_antiguedad(basico, antiguedad_anios)

        fecha_iso = fecha.isoformat()
        escalas_por_fecha[fecha_iso] = {
            "fechaVigencia": fecha_iso,
            "basicoHora": decimal_to_number(basico),
            "colectivoUnitario": decimal_to_number(unitario),
            "colectivoDias": dias,
            "colectivoTotal": decimal_to_number(col_total),
            "basicoConAntiguedad": decimal_to_number(basico_ant),
            "updatedAt": timestamp_iso,
        }
        row += 1

    return sorted(escalas_por_fecha.values(), key=lambda x: x["fechaVigencia"])


def _parse_semanas_actuales(
    ws_val: _RowGrid,
    timestamp_iso: str,
) -> list[dict[str, Any]]:
    """Extrae semanas actuales desde `K2:Q...`."""
    header_p = str(ws_val.cell_value(1, 16) or "")
    match_dias = HEADER_COLECTIVO_DIAS_RE.search(header_p)
    dias_colectivo = int(match_dias.group(1)) if match_dias else 6

    semanas: list[dict[str, Any]] = []
    row = 2
    while row <= ws_val.max_row:
        fecha = to_date(ws_val.cell_value(row, 11))
        if fecha is None:
            break

        basico = to_decimal(ws_val.cell_value(row, 12))
        antiguedad = to_decimal(ws_val.cell_value(row, 13))
        horas = to_decimal(ws_val.cell_value(row, 14))
        pago = to_decimal(ws_val.cell_value(row, 15))
        colectivos = to_decimal(ws_val.cell_value(row, 16))
        total_semana = to_decimal(ws_val.cell_value(row, 17))

        if total_semana <= 0 and (pago > 0 or colectivos > 0):
            total_semana = (pago + colectivos).to_integral_value(rounding=ROUND_CEILING)

        semanas.append(
            {
                "anio": fecha.year,
                "mes": fecha.month,
                "fechaInicio": fecha.isoformat(),
                "basicoHora": decimal_to_number(basico),
                "antiguedadMonto": decimal_to_number(antiguedad),
                "horas": decimal_to_number(horas),
                "pago": decimal_to_number(pago),
                "diasColectivo": dias_colectivo,
                "colectivos": decimal_to_number(colectivos),
                "bono": 0,
                "bonoNota": "",
                "totalSemana": decimal_to_number(total_semana),
                "pagada": False,
                "origen": "actual",
                "updatedAt": timestamp_iso,
            }
        )
        row += 1

    return semanas


def _parse_bloque_historico(
    ws_val: _RowGrid,
    start_col: int,
    timestamp_iso: str,
) -> list[dict[str, Any]]:
    """Extrae registros históricos de un bloque de columnas (`T..Z` o `AA..AE`).

    Soporta encabezados de 5 columnas (`Dia/Semana del, Horas, Pago, Colectivos, Totales`)
    y de 7 columnas (`Semana del, Básico, Antigüedad, Horas, Total, Colectivos (6), Totales`).
    Ignora filas de subtotales y filas sin fecha válida.
    """
    registros: list[dict[str, Any]] = []
    mode_7_cols = False
    dias_colectivo = 6

    for row in range(1, ws_val.max_row + 1):
        first_cell = ws_val.cell_value(row, start_col)
        if isinstance(first_cell, str):
            text = first_cell.strip().lower()
            if text in ("dia", "semana del"):
                col2_header = str(ws_val.cell_value(row, start_col + 1) or "").strip().lower()
                mode_7_cols = col2_header in ("basico", "básico")
                col_colectivo_hdr = str(
                    ws_val.cell_value(row, start_col + (5 if mode_7_cols else 3)) or ""
                )
                m = HEADER_COLECTIVO_DIAS_RE.search(col_colectivo_hdr)
                dias_colectivo = int(m.group(1)) if m else 6
            continue

        fecha = to_date(first_cell)
        if fecha is None:
            continue

        if mode_7_cols:
            basico = to_decimal(ws_val.cell_value(row, start_col + 1))
            antiguedad = to_decimal(ws_val.cell_value(row, start_col + 2))
            horas = to_decimal(ws_val.cell_value(row, start_col + 3))
            pago = to_decimal(ws_val.cell_value(row, start_col + 4))
            colectivos = to_decimal(ws_val.cell_value(row, start_col + 5))
            total_semana = to_decimal(ws_val.cell_value(row, start_col + 6))
        else:
            basico = Decimal("0")
            antiguedad = Decimal("0")
            horas = to_decimal(ws_val.cell_value(row, start_col + 1))
            pago = to_decimal(ws_val.cell_value(row, start_col + 2))
            colectivos = to_decimal(ws_val.cell_value(row, start_col + 3))
            total_semana = to_decimal(ws_val.cell_value(row, start_col + 4))

        if total_semana <= 0 and (pago > 0 or colectivos > 0):
            total_semana = (pago + colectivos).to_integral_value(rounding=ROUND_CEILING)

        item: dict[str, Any] = {
            "anio": fecha.year,
            "mes": fecha.month,
            "fechaInicio": fecha.isoformat(),
            "horas": decimal_to_number(horas),
            "pago": decimal_to_number(pago),
            "diasColectivo": dias_colectivo,
            "colectivos": decimal_to_number(colectivos),
            "bono": 0,
            "bonoNota": "",
            "totalSemana": decimal_to_number(total_semana),
            "pagada": True,
            "origen": "historico",
            "updatedAt": timestamp_iso,
        }
        if mode_7_cols:
            item["basicoHora"] = decimal_to_number(basico)
            item["antiguedadMonto"] = decimal_to_number(antiguedad)

        registros.append(item)

    return registros


def asignar_ids_semanas(semanas: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Ordena cronológicamente y asigna `numeroSemana` e `id = YYYY-MM-SN` determinístico."""
    ordenadas = sorted(
        semanas,
        key=lambda s: (
            str(s.get("fechaInicio") or "").strip()
            or f"{int(s.get('anio') or 0):04d}-{int(s.get('mes') or 0):02d}-"
            f"{int(s.get('numeroSemana') or s.get('semanaNro') or 0):02d}",
            int(s.get("anio") or 0),
            int(s.get("mes") or 0),
            int(s.get("numeroSemana") or s.get("semanaNro") or 0),
            0 if s.get("origen") == "historico" else 1,
        ),
    )
    conteo_por_mes: dict[tuple[int, int], int] = {}
    resultado: list[dict[str, Any]] = []
    for item in ordenadas:
        anio = int(item["anio"])
        mes = int(item["mes"])
        key = (anio, mes)
        num_explicit = int(item.get("numeroSemana") or item.get("semanaNro") or 0)
        num_sem = conteo_por_mes.get(key, 0) + 1
        if not str(item.get("fechaInicio") or "").strip() and num_explicit > num_sem:
            num_sem = num_explicit
        conteo_por_mes[key] = num_sem
        nuevo = dict(item)
        nuevo["numeroSemana"] = num_sem
        nuevo["id"] = f"{anio:04d}-{mes:02d}-S{num_sem}"
        nuevo.setdefault("fechaInicio", "")
        bono_dec = to_decimal(nuevo.get("bono"), Decimal("0"))
        if bono_dec < 0:
            bono_dec = Decimal("0")
        nuevo["bono"] = decimal_to_number(bono_dec)
        nuevo["bonoNota"] = str(nuevo.get("bonoNota") or "")
        if "pagada" in nuevo:
            nuevo["pagada"] = bool(nuevo["pagada"])
        elif "pagado" in nuevo:
            nuevo["pagada"] = bool(nuevo["pagado"])
        else:
            nuevo["pagada"] = nuevo.get("origen") == "historico"
        resultado.append(nuevo)
    return resultado


def export_excel_to_dict(excel_path: Path, timestamp_iso: str | None = None) -> dict[str, Any]:
    """Lee la hoja `SueldoValeria` en solo lectura y construye el diccionario schema v1."""
    if not excel_path.exists():
        raise FileNotFoundError(f"No se encontró el archivo Excel: {excel_path}")

    ts = timestamp_iso or now_utc_iso()

    wb_formula = openpyxl.load_workbook(excel_path, read_only=True, data_only=False)
    wb_val = openpyxl.load_workbook(excel_path, read_only=True, data_only=True)
    try:
        if TARGET_SHEET not in wb_formula.sheetnames:
            raise KeyError(f"La hoja '{TARGET_SHEET}' no existe en {excel_path}")

        ws_formula_raw = wb_formula[TARGET_SHEET]
        ws_val_raw = wb_val[TARGET_SHEET]

        ws_formula = _load_sheet_grid(ws_formula_raw)
        ws_val = _load_sheet_grid(ws_val_raw)

        fecha_ingreso = to_date(ws_val.cell_value(10, 2) or ws_formula.cell_value(10, 2))
        if fecha_ingreso is None:
            raise ValueError("No se pudo leer fechaIngreso válida en la celda B10.")

        antiguedad_cached = ws_val.cell_value(12, 2)
        if isinstance(antiguedad_cached, (int, float)):
            antiguedad_anios = int(antiguedad_cached)
        else:
            antiguedad_anios = calcular_antiguedad_anios(fecha_ingreso)

        escalas = _parse_escalas(ws_formula, ws_val, antiguedad_anios, ts)
        semanas_actuales = _parse_semanas_actuales(ws_val, ts)
        hist_2025 = _parse_bloque_historico(ws_val, start_col=20, timestamp_iso=ts)  # T..Z
        hist_2024 = _parse_bloque_historico(ws_val, start_col=27, timestamp_iso=ts)  # AA..AE

        todas_semanas = asignar_ids_semanas(hist_2024 + hist_2025 + semanas_actuales)

        return {
            "schemaVersion": SCHEMA_VERSION,
            "exportedAt": ts,
            "sourceFile": excel_path.name,
            "sheetName": TARGET_SHEET,
            "config": {
                "fechaIngreso": fecha_ingreso.isoformat(),
                "antiguedadAnios": antiguedad_anios,
                "updatedAt": ts,
            },
            "escalas": escalas,
            "semanas": todas_semanas,
        }
    finally:
        wb_formula.close()
        wb_val.close()


def _lww_merge_list(
    existing: list[dict[str, Any]],
    incoming: list[dict[str, Any]],
    key_field: str,
) -> list[dict[str, Any]]:
    """Merge idempotente Last-Write-Wins usando `updatedAt`."""
    merged: dict[str, dict[str, Any]] = {}
    for item in existing:
        k = str(item[key_field])
        merged[k] = dict(item)

    for item in incoming:
        k = str(item[key_field])
        if k not in merged:
            merged[k] = dict(item)
        else:
            prev_ts = str(merged[k].get("updatedAt") or "")
            new_ts = str(item.get("updatedAt") or "")
            if new_ts >= prev_ts:
                merged[k] = dict(item)

    return list(merged.values())


def merge_sync_payloads(excel_data: dict[str, Any], json_data: dict[str, Any]) -> dict[str, Any]:
    """Combina los datos del Excel y del JSON mediante LWW idempotente."""
    excel_cfg = excel_data.get("config", {})
    json_cfg = json_data.get("config", {})
    cfg_winner = (
        json_cfg
        if str(json_cfg.get("updatedAt") or "") >= str(excel_cfg.get("updatedAt") or "")
        else excel_cfg
    )

    escalas_merged = _lww_merge_list(
        excel_data.get("escalas", []),
        json_data.get("escalas", []),
        key_field="fechaVigencia",
    )
    escalas_merged.sort(key=lambda x: x["fechaVigencia"])

    semanas_merged = _lww_merge_list(
        excel_data.get("semanas", []),
        json_data.get("semanas", []),
        key_field="id",
    )
    semanas_merged = asignar_ids_semanas(semanas_merged)

    fecha_ing = to_date(cfg_winner.get("fechaIngreso")) or date.today()
    antiguedad = calcular_antiguedad_anios(fecha_ing)

    return {
        "schemaVersion": SCHEMA_VERSION,
        "exportedAt": now_utc_iso(),
        "sourceFile": excel_data.get("sourceFile", DEFAULT_EXCEL.name),
        "sheetName": TARGET_SHEET,
        "config": {
            "fechaIngreso": fecha_ing.isoformat(),
            "antiguedadAnios": antiguedad,
            "updatedAt": cfg_winner.get("updatedAt", now_utc_iso()),
        },
        "escalas": escalas_merged,
        "semanas": semanas_merged,
    }


def create_backup(excel_path: Path, backup_dir: Path) -> Path:
    """Crea backup obligatorio en `backups/<stem>_YYYYMMDD_HHMMSS<suffix>`."""
    backup_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    backup_path = backup_dir / f"{excel_path.stem}_{stamp}{excel_path.suffix}"
    shutil.copy2(excel_path, backup_path)
    LOGGER.info("Backup creado en %s", backup_path)
    return backup_path


def write_consolidated_to_excel(excel_path: Path, consolidated: dict[str, Any]) -> None:
    """Actualiza SOLO la hoja `SueldoValeria` preservando el resto del libro."""
    wb = openpyxl.load_workbook(excel_path)
    try:
        if TARGET_SHEET not in wb.sheetnames:
            raise KeyError(f"La hoja '{TARGET_SHEET}' no existe en {excel_path}")

        ws = wb[TARGET_SHEET]

        # 1. Config B10 (fechaIngreso)
        fecha_ing = to_date(consolidated["config"]["fechaIngreso"])
        if fecha_ing is not None:
            ws["B10"].value = datetime(fecha_ing.year, fecha_ing.month, fecha_ing.day)

        # 2. Escalas D2:G...
        old_d_row = 2
        while old_d_row <= ws.max_row and ws.cell(old_d_row, 4).value is not None:
            for col in range(4, 8):
                ws.cell(old_d_row, col).value = None
            old_d_row += 1

        escalas = consolidated.get("escalas", [])
        for idx, esc in enumerate(escalas, start=2):
            f_vig = to_date(esc["fechaVigencia"])
            if f_vig is None:
                continue
            ws.cell(idx, 4).value = datetime(f_vig.year, f_vig.month, f_vig.day)
            ws.cell(idx, 5).value = esc["basicoHora"]
            unitario = esc.get("colectivoUnitario")
            dias = esc.get("colectivoDias", 6)
            if unitario is not None and dias:
                ws.cell(idx, 6).value = f"={unitario}*{dias}"
            else:
                ws.cell(idx, 6).value = esc.get("colectivoTotal", 0)
            ws.cell(idx, 7).value = f"=ROUNDUP(E{idx}+E{idx}*(Antigüedad/100),0)"

        # 3. Semanas actuales K2:Q...
        old_k_row = 2
        while old_k_row <= ws.max_row and (
            ws.cell(old_k_row, 11).value is not None
            or ws.cell(old_k_row, 16).value == "TOTAL"
        ):
            for col in range(11, 18):
                ws.cell(old_k_row, col).value = None
            old_k_row += 1

        semanas_actuales = [
            s for s in consolidated.get("semanas", []) if s.get("origen") == "actual"
        ]
        for idx, sem in enumerate(semanas_actuales, start=2):
            f_sem = to_date(sem["fechaInicio"])
            if f_sem is None:
                continue
            ws.cell(idx, 11).value = datetime(f_sem.year, f_sem.month, f_sem.day)
            ws.cell(idx, 12).value = "=Basico"
            ws.cell(idx, 13).value = "=Basico*Antigüedad/100"
            ws.cell(idx, 14).value = sem["horas"]
            ws.cell(idx, 15).value = f"=BasicoYantiguedad*N{idx}"
            ws.cell(idx, 16).value = "=colectivos"
            bono_val = to_decimal(sem.get("bono"), Decimal("0"))
            if bono_val > 0:
                ws.cell(idx, 17).value = (
                    f"=ROUNDUP((P{idx}+O{idx}+{decimal_to_number(bono_val)}),0)"
                )
            else:
                ws.cell(idx, 17).value = f"=ROUNDUP((P{idx}+O{idx}),0)"

        if semanas_actuales:
            last_sem_row = 1 + len(semanas_actuales)
            total_row = last_sem_row + 2
            ws.cell(total_row, 16).value = "TOTAL"
            ws.cell(total_row, 17).value = (
                f"=_xlfn.CEILING.MATH(SUM(Q2:Q{last_sem_row}),100)"
            )

        wb.save(excel_path)
    finally:
        wb.close()


def run_export(excel_path: Path, out_path: Path) -> int:
    """Ejecuta el subcomando `export`."""
    try:
        payload = export_excel_to_dict(excel_path)
    except PermissionError:
        LOGGER.error(
            "El archivo '%s' está bloqueado o abierto en Excel. "
            "Por favor cerrá Microsoft Excel e intentá nuevamente.",
            excel_path,
        )
        return 1
    except (FileNotFoundError, KeyError, ValueError, InvalidFileException) as exc:
        LOGGER.error("Error exportando '%s': %s", excel_path, exc)
        return 1

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open("w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=2)

    LOGGER.info(
        "Exportación completada: %s (%d escalas, %d semanas)",
        out_path,
        len(payload["escalas"]),
        len(payload["semanas"]),
    )
    return 0


def run_sync(json_path: Path, excel_path: Path, backup_dir: Path) -> int:
    """Ejecuta el subcomando `sync`."""
    if not json_path.exists():
        LOGGER.error("No existe el archivo JSON de entrada: %s", json_path)
        return 1
    if not excel_path.exists():
        LOGGER.error("No existe el archivo Excel destino: %s", excel_path)
        return 1

    try:
        with json_path.open("r", encoding="utf-8") as fh:
            json_data = json.load(fh)

        create_backup(excel_path, backup_dir)
        excel_data = export_excel_to_dict(excel_path, timestamp_iso="1970-01-01T00:00:00Z")
        consolidated = merge_sync_payloads(excel_data, json_data)
        write_consolidated_to_excel(excel_path, consolidated)

        with json_path.open("w", encoding="utf-8") as fh:
            json.dump(consolidated, fh, ensure_ascii=False, indent=2)
    except PermissionError:
        LOGGER.error(
            "El archivo '%s' está bloqueado (probablemente abierto en Microsoft Excel). "
            "Cerrá Excel manualmente y volvé a ejecutar sync.",
            excel_path,
        )
        return 1
    except (KeyError, ValueError, json.JSONDecodeError, InvalidFileException) as exc:
        LOGGER.error("Error durante la sincronización: %s", exc)
        return 1

    LOGGER.info(
        "Sincronización completada: %d escalas, %d semanas consolidadas.",
        len(consolidated["escalas"]),
        len(consolidated["semanas"]),
    )
    return 0


def _auto_fit_columns(ws: Any, min_width: int = 12, max_width: int = 34) -> None:
    """Ajusta el ancho de cada columna según su contenido visible."""
    for col_cells in ws.columns:
        col_idx = col_cells[0].column
        max_len = 0
        for cell in col_cells:
            val = cell.value
            if val is None:
                continue
            text = str(val)
            if text.startswith("="):
                text = "$ 999,999"
            elif isinstance(val, datetime):
                text = "DD/MM/YYYY"
            max_len = max(max_len, len(text))
        width = max(min_width, min(max_width, max_len + 4))
        ws.column_dimensions[get_column_letter(col_idx)].width = width


def export_clean_excel(json_data: dict[str, Any], out_path: Path) -> None:
    """Genera un Excel limpio y estilizado (Liquidacion_Actual, Escalas, Historico)."""
    wb = openpyxl.Workbook()

    font_title = Font(name="Calibri", size=14, bold=True, color="1E3A5F")
    font_header = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    font_bold = Font(name="Calibri", size=11, bold=True, color="111827")
    font_regular = Font(name="Calibri", size=11, color="111827")
    fill_header = PatternFill(start_color="1E3A5F", end_color="1E3A5F", fill_type="solid")
    fill_param = PatternFill(start_color="F1F5F9", end_color="F1F5F9", fill_type="solid")
    fill_total = PatternFill(start_color="DBEAFE", end_color="DBEAFE", fill_type="solid")
    fill_pending = PatternFill(start_color="FEF3C7", end_color="FEF3C7", fill_type="solid")
    fill_paid = PatternFill(start_color="DCFCE7", end_color="DCFCE7", fill_type="solid")
    thin_side = Side(style="thin", color="CBD5E1")
    border_cell = Border(left=thin_side, right=thin_side, top=thin_side, bottom=thin_side)

    currency_fmt = "$ #,##0"
    date_fmt = "DD/MM/YYYY"

    escalas = sorted(
        json_data.get("escalas", []),
        key=lambda e: str(e.get("fechaVigencia") or ""),
    )
    semanas = asignar_ids_semanas(json_data.get("semanas", []))
    fecha_ing = to_date(json_data.get("config", {}).get("fechaIngreso")) or date(2022, 1, 1)

    # 1. Hoja Liquidacion_Actual
    ws_act = wb.active
    ws_act.title = "Liquidacion_Actual"
    ws_act["A1"] = "Liquidación Sueldo Valeria — Resumen Actual"
    ws_act["A1"].font = font_title

    params = [
        ("Fecha de Ingreso", datetime(fecha_ing.year, fecha_ing.month, fecha_ing.day), date_fmt),
        ("Antigüedad (años)", '=DATEDIF(B3,TODAY(),"Y")', "0"),
        ("Básico Hora Vigente", "=INDEX(Escalas!B:B,COUNTA(Escalas!A:A))", currency_fmt),
        ("Colectivo Semanal Vigente", "=INDEX(Escalas!E:E,COUNTA(Escalas!A:A))", currency_fmt),
        ("Valor Hora + Antigüedad", "=ROUNDUP(B5*(1+B4/100),0)", currency_fmt),
    ]
    for offset, (label, val, num_fmt) in enumerate(params, start=3):
        c_lbl = ws_act.cell(offset, 1, label)
        c_lbl.font = font_bold
        c_lbl.fill = fill_param
        c_lbl.border = border_cell

        c_val = ws_act.cell(offset, 2, val)
        c_val.font = font_bold if offset == 7 else font_regular
        c_val.number_format = num_fmt
        c_val.border = border_cell
        c_val.alignment = Alignment(horizontal="right")

    headers_act = [
        "Fecha",
        "Semana",
        "Horas",
        "Valor Hora + Ant",
        "Colectivos",
        "Bono",
        "Total Semana",
        "Estado",
    ]
    for col_idx, h_text in enumerate(headers_act, start=1):
        cell = ws_act.cell(9, col_idx, h_text)
        cell.font = font_header
        cell.fill = fill_header
        cell.border = border_cell
        cell.alignment = Alignment(horizontal="center")

    pendientes = [s for s in semanas if not bool(s.get("pagada", s.get("pagado", False)))]
    if not pendientes:
        pendientes = [s for s in semanas if s.get("origen") == "actual"]

    start_row = 10
    for idx, sem in enumerate(pendientes, start=start_row):
        f_sem = to_date(sem.get("fechaInicio"))
        c_fecha = ws_act.cell(
            idx, 1, datetime(f_sem.year, f_sem.month, f_sem.day) if f_sem else ""
        )
        if f_sem:
            c_fecha.number_format = date_fmt
        ws_act.cell(idx, 2, sem["id"]).alignment = Alignment(horizontal="center")
        ws_act.cell(idx, 3, sem.get("horas", 0)).number_format = "0.##"

        c_vh = ws_act.cell(idx, 4, "=$B$7")
        c_vh.number_format = currency_fmt

        c_col = ws_act.cell(idx, 5, "=$B$6")
        c_col.number_format = currency_fmt

        c_bono = ws_act.cell(idx, 6, sem.get("bono", 0))
        c_bono.number_format = currency_fmt

        c_tot = ws_act.cell(idx, 7, f"=ROUNDUP((C{idx}*D{idx})+E{idx}+F{idx},0)")
        c_tot.number_format = currency_fmt
        c_tot.font = font_bold

        estado_txt = "Pagada" if bool(sem.get("pagada", sem.get("pagado", False))) else "Pendiente"
        c_est = ws_act.cell(idx, 8, estado_txt)
        c_est.alignment = Alignment(horizontal="center")
        c_est.fill = fill_paid if estado_txt == "Pagada" else fill_pending

        for c_i in range(1, 9):
            ws_act.cell(idx, c_i).border = border_cell

    last_sem_row = start_row + len(pendientes) - 1 if pendientes else start_row
    total_row = last_sem_row + 1
    c_tot_lbl = ws_act.cell(total_row, 6, "TOTAL A PAGAR")
    c_tot_lbl.font = font_bold
    c_tot_lbl.fill = fill_total
    c_tot_lbl.border = border_cell
    c_tot_lbl.alignment = Alignment(horizontal="right")

    sum_formula = (
        f"=_xlfn.CEILING.MATH(SUM(G{start_row}:G{last_sem_row}),100)"
        if pendientes
        else 0
    )
    c_tot_val = ws_act.cell(total_row, 7, sum_formula)
    c_tot_val.font = font_bold
    c_tot_val.fill = fill_total
    c_tot_val.border = border_cell
    c_tot_val.number_format = currency_fmt

    _auto_fit_columns(ws_act)

    # 2. Hoja Escalas
    ws_esc = wb.create_sheet("Escalas")
    headers_esc = [
        "Fecha Vigencia",
        "Básico Hora",
        "Colectivo Unitario",
        "Días Colectivo",
        "Colectivo Semanal",
        "Básico + Antigüedad",
    ]
    for col_idx, h_text in enumerate(headers_esc, start=1):
        cell = ws_esc.cell(1, col_idx, h_text)
        cell.font = font_header
        cell.fill = fill_header
        cell.border = border_cell
        cell.alignment = Alignment(horizontal="center")

    for idx, esc in enumerate(escalas, start=2):
        f_vig = to_date(esc.get("fechaVigencia"))
        c_f = ws_esc.cell(idx, 1, datetime(f_vig.year, f_vig.month, f_vig.day) if f_vig else "")
        if f_vig:
            c_f.number_format = date_fmt
        c_b = ws_esc.cell(idx, 2, esc.get("basicoHora", 0))
        c_b.number_format = currency_fmt
        c_u = ws_esc.cell(idx, 3, esc.get("colectivoUnitario", 0))
        c_u.number_format = currency_fmt
        c_d = ws_esc.cell(idx, 4, esc.get("colectivoDias", 6))
        c_d.number_format = "0"
        c_cs = ws_esc.cell(idx, 5, f"=ROUND(C{idx}*D{idx},0)")
        c_cs.number_format = currency_fmt
        c_ba = ws_esc.cell(
            idx, 6, f"=ROUNDUP(B{idx}*(1+Liquidacion_Actual!$B$4/100),0)"
        )
        c_ba.number_format = currency_fmt
        c_ba.font = font_bold
        for c_i in range(1, 7):
            ws_esc.cell(idx, c_i).border = border_cell

    ws_esc.freeze_panes = "A2"
    _auto_fit_columns(ws_esc)

    # 3. Hoja Historico
    ws_hist = wb.create_sheet("Historico")
    headers_hist = [
        "ID",
        "Fecha",
        "Año",
        "Mes",
        "Semana",
        "Horas",
        "Colectivos",
        "Bono",
        "Total Semana",
        "Estado",
    ]
    for col_idx, h_text in enumerate(headers_hist, start=1):
        cell = ws_hist.cell(1, col_idx, h_text)
        cell.font = font_header
        cell.fill = fill_header
        cell.border = border_cell
        cell.alignment = Alignment(horizontal="center")

    for idx, sem in enumerate(semanas, start=2):
        f_sem = to_date(sem.get("fechaInicio"))
        ws_hist.cell(idx, 1, sem["id"]).alignment = Alignment(horizontal="center")
        c_f = ws_hist.cell(idx, 2, datetime(f_sem.year, f_sem.month, f_sem.day) if f_sem else "")
        if f_sem:
            c_f.number_format = date_fmt
        ws_hist.cell(idx, 3, sem.get("anio", 0)).number_format = "0"
        ws_hist.cell(idx, 4, sem.get("mes", 0)).number_format = "0"
        ws_hist.cell(idx, 5, sem.get("numeroSemana", 0)).number_format = "0"
        ws_hist.cell(idx, 6, sem.get("horas", 0)).number_format = "0.##"
        ws_hist.cell(idx, 7, sem.get("colectivos", 0)).number_format = currency_fmt
        ws_hist.cell(idx, 8, sem.get("bono", 0)).number_format = currency_fmt
        c_tot = ws_hist.cell(idx, 9, sem.get("totalSemana", 0))
        c_tot.number_format = currency_fmt
        c_tot.font = font_bold
        estado_txt = "Pagada" if bool(sem.get("pagada", sem.get("pagado", False))) else "Pendiente"
        c_est = ws_hist.cell(idx, 10, estado_txt)
        c_est.alignment = Alignment(horizontal="center")
        c_est.fill = fill_paid if estado_txt == "Pagada" else fill_pending
        for c_i in range(1, 11):
            ws_hist.cell(idx, c_i).border = border_cell

    last_hist_row = max(2, 1 + len(semanas))
    ws_hist.auto_filter.ref = f"A1:J{last_hist_row}"
    ws_hist.freeze_panes = "A2"
    _auto_fit_columns(ws_hist)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    wb.save(out_path)
    wb.close()


def run_export_excel(json_path: Path, out_path: Path) -> int:
    """Ejecuta el subcomando `export-excel`."""
    if not json_path.exists():
        LOGGER.error("No existe el archivo JSON de entrada: %s", json_path)
        return 1
    try:
        with json_path.open("r", encoding="utf-8") as fh:
            json_data = json.load(fh)
        export_clean_excel(json_data, out_path)
    except PermissionError:
        LOGGER.error(
            "El archivo '%s' está bloqueado o abierto en Excel. "
            "Cerrá Excel e intentá nuevamente.",
            out_path,
        )
        return 1
    except (ValueError, json.JSONDecodeError, KeyError) as exc:
        LOGGER.error("Error generando Excel limpio '%s': %s", out_path, exc)
        return 1

    LOGGER.info("Excel limpio generado en %s", out_path)
    return 0


def build_parser() -> argparse.ArgumentParser:
    """Construye el parser CLI con subcomandos `export`, `sync` y `export-excel`."""
    parser = argparse.ArgumentParser(
        description="Puente de sincronización Excel (SueldoValeria) <-> JSON."
    )
    parser.add_argument("-v", "--verbose", action="store_true", help="Habilita logs DEBUG.")
    subparsers = parser.add_subparsers(dest="command", required=True)

    p_export = subparsers.add_parser(
        "export", help="Exporta SueldoValeria a JSON en modo solo lectura."
    )
    p_export.add_argument(
        "--excel", type=Path, default=DEFAULT_EXCEL, help="Ruta del archivo Excel."
    )
    p_export.add_argument(
        "--out", type=Path, default=DEFAULT_JSON, help="Ruta del JSON de salida."
    )

    p_sync = subparsers.add_parser(
        "sync", help="Sincroniza JSON y Excel con backup obligatorio."
    )
    p_sync.add_argument(
        "--json", type=Path, default=DEFAULT_JSON, help="Ruta del JSON de sincronización."
    )
    p_sync.add_argument(
        "--excel", type=Path, default=DEFAULT_EXCEL, help="Ruta del archivo Excel."
    )
    p_sync.add_argument(
        "--backup-dir",
        type=Path,
        default=DEFAULT_BACKUP_DIR,
        help="Directorio para backups previos.",
    )

    p_export_excel = subparsers.add_parser(
        "export-excel", help="Genera un Excel limpio y estilizado desde JSON."
    )
    p_export_excel.add_argument(
        "--json", type=Path, default=DEFAULT_JSON, help="Ruta del JSON de entrada."
    )
    p_export_excel.add_argument(
        "--out",
        type=Path,
        default=Path("SueldoValeria_Limpio.xlsx"),
        help="Ruta del Excel limpio de salida.",
    )

    return parser


def main(argv: list[str] | None = None) -> int:
    """Punto de entrada CLI."""
    parser = build_parser()
    args = parser.parse_args(argv)
    configure_logging(verbose=args.verbose)

    if args.command == "export":
        return run_export(excel_path=args.excel, out_path=args.out)
    if args.command == "sync":
        return run_sync(
            json_path=args.json,
            excel_path=args.excel,
            backup_dir=args.backup_dir,
        )
    if args.command == "export-excel":
        return run_export_excel(json_path=args.json, out_path=args.out)
    return 1


if __name__ == "__main__":
    sys.exit(main())
