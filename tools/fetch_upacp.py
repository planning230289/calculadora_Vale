"""Extractor automático de la escala salarial oficial de UPACP.

Consulta https://upacp.org.ar/sueldos/ usando únicamente librería estándar
de Python, extrae el valor hora vigente para Quinta Categoría - Tareas
Generales (Con retiro) y genera `data/escala-oficial.json`.
"""

from __future__ import annotations

import argparse
from datetime import date, datetime, timezone
from html.parser import HTMLParser
import json
import logging
from pathlib import Path
import re
import sys
from typing import Any
import urllib.error
import urllib.request

UPACP_URL = "https://upacp.org.ar/sueldos/"
DEFAULT_OUT = Path("data/escala-oficial.json")
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

MESES_ES = {
    "enero": 1,
    "febrero": 2,
    "marzo": 3,
    "abril": 4,
    "mayo": 5,
    "junio": 6,
    "julio": 7,
    "agosto": 8,
    "septiembre": 9,
    "setiembre": 9,
    "octubre": 10,
    "noviembre": 11,
    "diciembre": 12,
}

HORA_RE = re.compile(r"Hora:?\s*\$([\d.,]+)", re.IGNORECASE)
FECHA_TEXTO_RE = re.compile(
    r"(\d{1,2})\s*[°º]?\s+DE\s+([A-ZÁÉÍÓÚÑ]+)\s+DE\s+(\d{4})",
    re.IGNORECASE,
)
RESOLUCION_RE = re.compile(
    r"(Resoluci[oó]n\s+CNTCP\s*(?:N[°º]?\s*\d+\s*/\s*\d{4}|[^\n<]{1,40}))",
    re.IGNORECASE,
)

LOGGER = logging.getLogger("fetch_upacp")


def configure_logging(verbose: bool = False) -> None:
    """Configura logging estructurado en stdout."""
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(
        logging.Formatter(
            fmt="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
            datefmt="%Y-%m-%dT%H:%M:%S",
        )
    )
    LOGGER.handlers.clear()
    LOGGER.addHandler(handler)
    LOGGER.setLevel(logging.DEBUG if verbose else logging.INFO)


class _UpacpSectionParser(HTMLParser):
    """Parser HTML minimalista para extraer h3 y tablas dentro de #upacp-escala-vigente."""

    def __init__(self) -> None:
        super().__init__()
        self.in_target = False
        self.div_depth = 0
        self.in_h3 = False
        self.in_table = False
        self.in_row = False
        self.in_cell = False
        self.h3_texts: list[str] = []
        self.tables: list[list[list[str]]] = []
        self._current_h3: list[str] = []
        self._current_table: list[list[str]] = []
        self._current_row: list[str] = []
        self._current_cell: list[str] = []
        self.all_text: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = dict(attrs)
        if tag == "div" and attr_map.get("id") == "upacp-escala-vigente":
            self.in_target = True
            self.div_depth = 1
            return
        if not self.in_target:
            return
        if tag == "div":
            self.div_depth += 1
        elif tag == "h3":
            self.in_h3 = True
            self._current_h3 = []
        elif tag == "table":
            self.in_table = True
            self._current_table = []
        elif tag == "tr" and self.in_table:
            self.in_row = True
            self._current_row = []
        elif tag in ("td", "th") and self.in_row:
            self.in_cell = True
            self._current_cell = []

    def handle_endtag(self, tag: str) -> None:
        if not self.in_target:
            return
        if tag == "div":
            self.div_depth -= 1
            if self.div_depth <= 0:
                self.in_target = False
        elif tag == "h3" and self.in_h3:
            self.in_h3 = False
            text = " ".join("".join(self._current_h3).split())
            if text:
                self.h3_texts.append(text)
        elif tag in ("td", "th") and self.in_cell:
            self.in_cell = False
            text = " ".join("".join(self._current_cell).split())
            self._current_row.append(text)
        elif tag == "tr" and self.in_row:
            self.in_row = False
            if self._current_row:
                self._current_table.append(self._current_row)
        elif tag == "table" and self.in_table:
            self.in_table = False
            if self._current_table:
                self.tables.append(self._current_table)

    def handle_data(self, data: str) -> None:
        if not self.in_target:
            return
        self.all_text.append(data)
        if self.in_h3:
            self._current_h3.append(data)
        if self.in_cell:
            self._current_cell.append(data)


def parse_fecha_vigencia(texto: str) -> str:
    """Convierte texto español como '1° DE NOVIEMBRE DE 2026' a ISO '2026-11-01'."""
    match = FECHA_TEXTO_RE.search(texto)
    if not match:
        raise ValueError(f"No se pudo interpretar fecha de vigencia en: '{texto}'")
    dia = int(match.group(1))
    mes_nombre = match.group(2).strip().lower()
    anio = int(match.group(3))
    mes = MESES_ES.get(mes_nombre)
    if mes is None:
        raise ValueError(f"Mes desconocido '{mes_nombre}' en vigencia: '{texto}'")
    return date(anio, mes, dia).isoformat()


def normalize_ar_amount(raw: str) -> float:
    """Convierte monto argentino ('4170,52' o '4.170,52') a float."""
    cleaned = raw.strip().replace(".", "").replace(",", ".")
    return float(cleaned)


def parse_upacp_html(html: str, timestamp_iso: str | None = None) -> dict[str, Any]:
    """Parsea el HTML de UPACP y retorna el diccionario estructurado."""
    parser = _UpacpSectionParser()
    parser.feed(html)
    parser.close()

    if not parser.tables:
        raise ValueError("No se encontraron tablas dentro de #upacp-escala-vigente.")

    vigencia_texto = parser.h3_texts[0] if parser.h3_texts else ""
    fecha_vigencia = parse_fecha_vigencia(vigencia_texto)

    full_text = " ".join("".join(parser.all_text).split())
    res_match = RESOLUCION_RE.search(html) or RESOLUCION_RE.search(full_text)
    resolucion = " ".join(res_match.group(1).split()) if res_match else ""

    basico_hora: float | None = None
    for table in parser.tables:
        flat_table = " ".join(" ".join(row) for row in table).upper()
        if "QUINTA CATEGORIA" not in flat_table and "TAREAS GENERALES" not in flat_table:
            continue
        for row in table:
            if len(row) >= 2 and "TAREAS GENERALES" in row[0].upper():
                con_retiro_cell = row[1]
                m_hora = HORA_RE.search(con_retiro_cell)
                if m_hora:
                    basico_hora = normalize_ar_amount(m_hora.group(1))
                    break
        if basico_hora is not None:
            break

    if basico_hora is None:
        raise ValueError(
            "No se encontró el valor Hora para Quinta Categoría (Con retiro)."
        )

    ts = timestamp_iso or (
        datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    )

    return {
        "fuente": UPACP_URL,
        "categoria": "Quinta Categoría - Tareas Generales (Con retiro)",
        "resolucion": resolucion,
        "vigenciaTexto": vigencia_texto,
        "fechaVigencia": fecha_vigencia,
        "basicoHora": basico_hora,
        "updatedAt": ts,
    }


def fetch_upacp_html(url: str = UPACP_URL, timeout: int = 20) -> str:
    """Descarga el HTML oficial de UPACP enviando User-Agent de navegador."""
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def run_fetch(url: str, out_path: Path) -> int:
    """Descarga, parsea y guarda `data/escala-oficial.json`."""
    try:
        html = fetch_upacp_html(url)
        data = parse_upacp_html(html)
    except (urllib.error.URLError, TimeoutError, ValueError) as exc:
        LOGGER.error("Error obteniendo escala oficial de UPACP: %s", exc)
        return 1

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open("w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)

    LOGGER.info(
        "Escala oficial actualizada en %s: $%.2f/hora (vigencia %s)",
        out_path,
        data["basicoHora"],
        data["fechaVigencia"],
    )
    return 0


def build_parser() -> argparse.ArgumentParser:
    """Construye el parser CLI."""
    parser = argparse.ArgumentParser(
        description="Extrae la escala salarial vigente de UPACP (5ta Categoría)."
    )
    parser.add_argument("--url", default=UPACP_URL, help="URL oficial de UPACP.")
    parser.add_argument(
        "--out", type=Path, default=DEFAULT_OUT, help="Archivo JSON de salida."
    )
    parser.add_argument("-v", "--verbose", action="store_true", help="Logs DEBUG.")
    return parser


def main(argv: list[str] | None = None) -> int:
    """Punto de entrada CLI."""
    args = build_parser().parse_args(argv)
    configure_logging(verbose=args.verbose)
    return run_fetch(url=args.url, out_path=args.out)


if __name__ == "__main__":
    sys.exit(main())
