"""Pruebas unitarias para el puente tools/sync_excel.py con Excel sintético."""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
import json
from pathlib import Path
import sys
from unittest.mock import patch

import openpyxl
import pytest

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from tools.fetch_upacp import (  # noqa: E402
    normalize_ar_amount,
    parse_fecha_vigencia,
    parse_upacp_html,
)
from tools.sync_excel import (  # noqa: E402
    calcular_antiguedad_anios,
    calcular_basico_con_antiguedad,
    calcular_total_mes,
    calcular_total_semana,
    export_excel_to_dict,
    main,
    merge_sync_payloads,
    parse_colectivo_escala,
)


def _crear_excel_sintetico(path: Path) -> None:
    """Crea un libro Excel sintético con SueldoValeria y hojas adicionales."""
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "SueldoValeria"

    # Config B10 / B12
    ws["A10"] = "Ingreso"
    ws["B10"] = datetime(2022, 1, 1)
    ws["A12"] = "Antigüedad"
    ws["B12"] = 4

    # Escalas D1:G4
    ws["D1"], ws["E1"], ws["F1"], ws["G1"] = "Fecha", "Basico", "Colectivo", "Basico+Antigüedad"
    ws["D2"], ws["E2"], ws["F2"], ws["G2"] = datetime(2024, 3, 1), 2000, 1800, 2080
    ws["D3"], ws["E3"], ws["F3"], ws["G3"] = datetime(2025, 9, 1), 3000, "=2600/2*3", 3120
    ws["D4"], ws["E4"], ws["F4"], ws["G4"] = datetime(2026, 10, 1), 4000, "=1500*6", 4160

    # Semanas actuales K1:Q4
    ws["K1"], ws["L1"], ws["M1"], ws["N1"], ws["O1"], ws["P1"], ws["Q1"] = (
        "Semana del",
        "Básico",
        "Antigüedad",
        "Horas",
        "Total",
        "Colectivos (6)",
        "Totales",
    )
    ws["K2"], ws["L2"], ws["M2"], ws["N2"], ws["O2"], ws["P2"], ws["Q2"] = (
        datetime(2026, 10, 11),
        4000,
        160,
        8,
        33280,
        9000,
        42280,
    )
    ws["K3"], ws["L3"], ws["M3"], ws["N3"], ws["O3"], ws["P3"], ws["Q3"] = (
        datetime(2026, 10, 18),
        4000,
        160,
        10,
        41600,
        9000,
        50600,
    )
    ws["P5"], ws["Q5"] = "TOTAL", 92900

    # Histórico 2025 en T..X (incluye encabezado repetido y subtotal)
    ws["T1"], ws["U1"], ws["V1"], ws["W1"], ws["X1"] = "Dia", "Horas", "Pago", "Colectivos", "Totales"
    ws["T2"], ws["U2"], ws["V2"], ws["W2"], ws["X2"] = datetime(2025, 2, 4), 2, 5000, 2000, 7000
    ws["T3"], ws["U3"], ws["V3"], ws["W3"], ws["X3"] = datetime(2025, 2, 11), 2, 5000, 2000, 7000
    ws["X4"] = 14000  # subtotal a ignorar
    ws["T5"], ws["U5"], ws["V5"], ws["W5"], ws["X5"] = "Dia", "Horas", "Pago", "Colectivos", "Totales"
    ws["T6"], ws["U6"], ws["V6"], ws["W6"], ws["X6"] = datetime(2025, 3, 4), 3, 7500, 2000, 9500

    # Histórico 2024 en AA..AE
    ws["AA1"], ws["AB1"], ws["AC1"], ws["AD1"], ws["AE1"] = (
        "Dia",
        "Horas",
        "Pago",
        "Colectivos",
        "Totales",
    )
    ws["AA2"], ws["AB2"], ws["AC2"], ws["AD2"], ws["AE2"] = datetime(2024, 2, 6), 2, 4500, 1200, 5700
    ws["AE3"] = 5700  # subtotal a ignorar

    # Hojas adicionales que deben quedar intactas
    ws_extra1 = wb.create_sheet("Cuentas")
    ws_extra1["A1"] = "Saldo"
    ws_extra1["B1"] = 12345

    ws_extra2 = wb.create_sheet("ProyectoReparacion")
    ws_extra2["A1"] = "Estado"
    ws_extra2["B1"] = "En curso"

    wb.save(path)
    wb.close()


def test_calculos_decimal_round_ceiling() -> None:
    """Valida paridad exacta con fórmulas ROUNDUP/CEILING.MATH y aniversario exacto."""
    assert calcular_antiguedad_anios(date(2022, 1, 1), date(2026, 10, 31)) == 4
    # Año bisiesto y aniversario exacto (paridad con js/calc.js)
    assert calcular_antiguedad_anios(date(2022, 1, 1), date(2025, 12, 31)) == 3
    assert calcular_antiguedad_anios(date(2022, 1, 1), date(2026, 1, 1)) == 4
    assert calcular_antiguedad_anios(date(2020, 2, 29), date(2024, 2, 28)) == 3
    assert calcular_antiguedad_anios(date(2020, 2, 29), date(2024, 3, 1)) == 4
    # 4065 * 1.04 = 4227.6 -> ROUNDUP -> 4228
    assert calcular_basico_con_antiguedad(Decimal("4065"), 4) == Decimal("4228")
    # 3053 * 1.04 = 3175.12 -> ROUNDUP -> 3176
    assert calcular_basico_con_antiguedad(Decimal("3053"), 4) == Decimal("3176")

    total_sem = calcular_total_semana(Decimal("4228"), Decimal("9"), Decimal("11340"))
    assert total_sem == Decimal("49392")

    total_mes = calcular_total_mes([Decimal("49392")] * 4)
    assert total_mes == Decimal("197600")


def test_parse_colectivo_escala() -> None:
    """Valida deducción de unitario y días desde fórmula o valor directo."""
    u1, d1, t1 = parse_colectivo_escala("=1890*6", 11340)
    assert (u1, d1, t1) == (Decimal("1890"), 6, Decimal("11340"))

    u2, d2, t2 = parse_colectivo_escala("=2600/2*3", 3900)
    assert (u2, d2, t2) == (Decimal("1300"), 3, Decimal("3900"))

    u3, d3, t3 = parse_colectivo_escala(1800, 1800)
    assert (u3, d3, t3) == (Decimal("300"), 6, Decimal("1800"))


def test_export_sintetico(tmp_path: Path) -> None:
    """Valida export desde Excel sintético a estructura JSON schema v1."""
    excel_path = tmp_path / "sintetico.xlsx"
    _crear_excel_sintetico(excel_path)

    data = export_excel_to_dict(excel_path, timestamp_iso="2026-11-01T10:00:00Z")
    assert data["schemaVersion"] == 1
    assert data["config"]["fechaIngreso"] == "2022-01-01"
    assert len(data["escalas"]) == 3
    assert data["escalas"][1]["colectivoDias"] == 3
    assert data["escalas"][2]["colectivoUnitario"] == 1500

    ids = [s["id"] for s in data["semanas"]]
    assert ids == [
        "2024-02-S1",
        "2025-02-S1",
        "2025-02-S2",
        "2025-03-S1",
        "2026-10-S1",
        "2026-10-S2",
    ]
    assert len(ids) == len(set(ids))


def test_merge_idempotente_lww() -> None:
    """Valida que el merge LWW respete updatedAt y sea idempotente."""
    base = {
        "config": {"fechaIngreso": "2022-01-01", "updatedAt": "2026-11-01T10:00:00Z"},
        "escalas": [
            {
                "fechaVigencia": "2026-10-01",
                "basicoHora": 4000,
                "colectivoUnitario": 1500,
                "colectivoDias": 6,
                "updatedAt": "2026-11-01T10:00:00Z",
            }
        ],
        "semanas": [
            {
                "id": "2026-10-S1",
                "anio": 2026,
                "mes": 10,
                "numeroSemana": 1,
                "fechaInicio": "2026-10-11",
                "horas": 8,
                "origen": "actual",
                "updatedAt": "2026-11-01T10:00:00Z",
            }
        ],
    }
    incoming = {
        "config": {"fechaIngreso": "2022-01-01", "updatedAt": "2026-11-01T09:00:00Z"},
        "escalas": [
            {
                "fechaVigencia": "2026-10-01",
                "basicoHora": 4500,
                "colectivoUnitario": 1500,
                "colectivoDias": 6,
                "updatedAt": "2026-11-02T10:00:00Z",
            }
        ],
        "semanas": [
            {
                "id": "2026-10-S1",
                "anio": 2026,
                "mes": 10,
                "numeroSemana": 1,
                "fechaInicio": "2026-10-11",
                "horas": 12,
                "origen": "actual",
                "updatedAt": "2026-11-02T10:00:00Z",
            }
        ],
    }
    m1 = merge_sync_payloads(base, incoming)
    m2 = merge_sync_payloads(m1, incoming)

    assert m1["escalas"][0]["basicoHora"] == 4500
    assert m1["semanas"][0]["horas"] == 12
    assert m1["escalas"] == m2["escalas"]
    assert m1["semanas"] == m2["semanas"]


def test_sync_preserva_otras_hojas_y_crea_backup(tmp_path: Path) -> None:
    """Valida backup obligatorio, actualización de SueldoValeria y preservación de otras hojas."""
    excel_path = tmp_path / "sintetico.xlsx"
    json_path = tmp_path / "sync.json"
    backup_dir = tmp_path / "backups"
    _crear_excel_sintetico(excel_path)

    assert main(["export", "--excel", str(excel_path), "--out", str(json_path)]) == 0

    payload = json.loads(json_path.read_text(encoding="utf-8"))
    for s in payload["semanas"]:
        if s["id"] == "2026-10-S1":
            s["horas"] = 14
            s["updatedAt"] = "2099-01-01T00:00:00Z"
    json_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    assert (
        main(
            [
                "sync",
                "--json",
                str(json_path),
                "--excel",
                str(excel_path),
                "--backup-dir",
                str(backup_dir),
            ]
        )
        == 0
    )

    backups = list(backup_dir.glob("sintetico_*.xlsx"))
    assert len(backups) == 1

    wb_after = openpyxl.load_workbook(excel_path, data_only=False)
    try:
        assert wb_after.sheetnames == ["SueldoValeria", "Cuentas", "ProyectoReparacion"]
        assert wb_after["Cuentas"]["B1"].value == 12345
        assert wb_after["ProyectoReparacion"]["B1"].value == "En curso"
        assert wb_after["SueldoValeria"]["N2"].value == 14
        assert wb_after["SueldoValeria"]["Q5"].value == "=_xlfn.CEILING.MATH(SUM(Q2:Q3),100)"
    finally:
        wb_after.close()


def test_sync_permission_error_retorna_codigo_1(tmp_path: Path) -> None:
    """Valida manejo limpio de archivo bloqueado por Excel sin matar procesos."""
    excel_path = tmp_path / "sintetico.xlsx"
    json_path = tmp_path / "sync.json"
    _crear_excel_sintetico(excel_path)
    json_path.write_text("{}", encoding="utf-8")

    with patch("tools.sync_excel.create_backup", side_effect=PermissionError("Locked")):
        code = main(
            [
                "sync",
                "--json",
                str(json_path),
                "--excel",
                str(excel_path),
                "--backup-dir",
                str(tmp_path / "backups"),
            ]
        )
    assert code == 1


def test_bono_y_bono_nota_en_calculo_y_sync(tmp_path: Path) -> None:
    """Valida cálculo semanal con bono, defaults en export y preservación en sync."""
    total_con_bono = calcular_total_semana(
        Decimal("4228"), Decimal("9"), Decimal("11340"), Decimal("5000")
    )
    assert total_con_bono == Decimal("54392")

    excel_path = tmp_path / "sintetico.xlsx"
    json_path = tmp_path / "sync.json"
    backup_dir = tmp_path / "backups"
    _crear_excel_sintetico(excel_path)

    assert main(["export", "--excel", str(excel_path), "--out", str(json_path)]) == 0
    payload = json.loads(json_path.read_text(encoding="utf-8"))

    for sem in payload["semanas"]:
        assert sem["bono"] == 0
        assert sem["bonoNota"] == ""
        if sem["id"] == "2026-10-S1":
            sem["bono"] = 5000
            sem["bonoNota"] = "Bono feriado"
            sem["updatedAt"] = "2099-01-01T00:00:00Z"

    json_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    assert (
        main(
            [
                "sync",
                "--json",
                str(json_path),
                "--excel",
                str(excel_path),
                "--backup-dir",
                str(backup_dir),
            ]
        )
        == 0
    )

    consolidated = json.loads(json_path.read_text(encoding="utf-8"))
    s1 = next(s for s in consolidated["semanas"] if s["id"] == "2026-10-S1")
    assert s1["bono"] == 5000
    assert s1["bonoNota"] == "Bono feriado"

    wb_after = openpyxl.load_workbook(excel_path, data_only=False)
    try:
        assert wb_after["SueldoValeria"]["Q2"].value == "=ROUNDUP((P2+O2+5000),0)"
        assert wb_after["SueldoValeria"]["Q3"].value == "=ROUNDUP((P3+O3),0)"
    finally:
        wb_after.close()


def test_fetch_upacp_parseo_html_mockeado() -> None:
    """Valida parseo HTML estático de UPACP (sin red) para 5ta Categoría Con Retiro."""
    assert parse_fecha_vigencia("VALORES VIGENTES A PARTIR DEL 1° DE NOVIEMBRE DE 2026") == "2026-11-01"
    assert normalize_ar_amount("4170,52") == 4170.52
    assert normalize_ar_amount("511.639,37") == 511639.37

    html_mock = """
    <html><body>
    <div id="upacp-escala-vigente">
      <h3>VALORES VIGENTES DE SUELDO MINIMOS A PARTIR DEL 1° DE NOVIEMBRE DE 2026</h3>
      <p>Acuerdo salarial - Resolución CNTCP N°7/2026</p>
      <table>
        <thead><tr><th>PRIMERA CATEGORIA</th><th>CON RETIRO</th><th>SIN RETIRO</th></tr></thead>
        <tbody><tr><td>SUPERVISOR/A</td><td>Hora: $4923,44</td><td>Hora: $5339,08</td></tr></tbody>
      </table>
      <table>
        <thead><tr><th>QUINTA CATEGORIA</th><th>CON RETIRO</th><th>SIN RETIRO</th></tr></thead>
        <tbody>
          <tr>
            <td>PERSONAL PARA TAREAS GENERALES Prestación de tareas de limpieza.</td>
            <td>Hora $4170,52<br>Mensual: $511.639,37</td>
            <td>Hora: $4447,11<br>Mensual: $562.284,09</td>
          </tr>
        </tbody>
      </table>
    </div>
    </body></html>
    """
    parsed = parse_upacp_html(html_mock, timestamp_iso="2026-12-01T12:00:00Z")
    assert parsed["fechaVigencia"] == "2026-11-01"
    assert parsed["basicoHora"] == 4170.52
    assert parsed["resolucion"] == "Resolución CNTCP N°7/2026"
    assert parsed["updatedAt"] == "2026-12-01T12:00:00Z"


def test_compatibilidad_semana_nro_sin_fecha_inicio() -> None:
    """Valida aceptación de semanaNro y ordenamiento cuando fechaInicio está vacío."""
    base = {
        "config": {"fechaIngreso": "2022-01-01", "updatedAt": "2026-11-01T10:00:00Z"},
        "escalas": [],
        "semanas": [],
    }
    pwa_json = {
        "config": {"fechaIngreso": "2022-01-01", "updatedAt": "2026-11-01T10:00:00Z"},
        "escalas": [],
        "semanas": [
            {
                "id": "2026-11-S2",
                "anio": 2026,
                "mes": 11,
                "semanaNro": 2,
                "fechaInicio": "",
                "horas": 9,
                "origen": "actual",
                "updatedAt": "2026-11-15T10:00:00Z",
            },
            {
                "id": "2026-11-S1",
                "anio": 2026,
                "mes": 11,
                "semanaNro": 1,
                "fechaInicio": "",
                "horas": 8,
                "origen": "actual",
                "updatedAt": "2026-11-08T10:00:00Z",
            },
        ],
    }
    merged = merge_sync_payloads(base, pwa_json)
    assert [s["id"] for s in merged["semanas"]] == ["2026-11-S1", "2026-11-S2"]
    assert [s["numeroSemana"] for s in merged["semanas"]] == [1, 2]
    assert merged["semanas"][0]["horas"] == 8
    assert merged["semanas"][1]["horas"] == 9


def test_export_excel_limpio(tmp_path: Path) -> None:
    """Valida generación de SueldoValeria_Limpio.xlsx con 3 hojas y fórmulas vivas."""
    json_path = tmp_path / "sync.json"
    out_xlsx = tmp_path / "limpio.xlsx"
    payload = {
        "schemaVersion": 1,
        "config": {"fechaIngreso": "2022-01-01"},
        "escalas": [
            {
                "fechaVigencia": "2026-10-31",
                "basicoHora": 4065,
                "colectivoUnitario": 1890,
                "colectivoDias": 6,
            }
        ],
        "semanas": [
            {
                "id": "2026-10-S1",
                "anio": 2026,
                "mes": 10,
                "numeroSemana": 1,
                "fechaInicio": "2026-10-11",
                "horas": 9,
                "colectivos": 11340,
                "bono": 0,
                "totalSemana": 49392,
                "pagada": True,
                "origen": "actual",
            },
            {
                "id": "2026-11-S1",
                "anio": 2026,
                "mes": 11,
                "numeroSemana": 1,
                "fechaInicio": "2026-11-08",
                "horas": 9,
                "colectivos": 11340,
                "bono": 0,
                "totalSemana": 49392,
                "pagada": False,
                "origen": "actual",
            },
        ],
    }
    json_path.write_text(json.dumps(payload), encoding="utf-8")

    assert main(["export-excel", "--json", str(json_path), "--out", str(out_xlsx)]) == 0
    assert out_xlsx.exists()

    wb = openpyxl.load_workbook(out_xlsx, data_only=False)
    try:
        assert wb.sheetnames == ["Liquidacion_Actual", "Escalas", "Historico"]
        ws_act = wb["Liquidacion_Actual"]
        assert ws_act["B4"].value == '=DATEDIF(B3,TODAY(),"Y")'
        assert ws_act["B7"].value == "=ROUNDUP(B5*(1+B4/100),0)"
        assert ws_act["B10"].value == "2026-11-S1"
        assert ws_act["G11"].value == "=_xlfn.CEILING.MATH(SUM(G10:G10),100)"
        assert wb["Historico"].auto_filter.ref == "A1:J3"
    finally:
        wb.close()
