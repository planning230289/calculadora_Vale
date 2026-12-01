# Liquidación Laboral Semanal (PWA Mobile-First)

Aplicación web progresiva (*PWA*) offline-first diseñada para celulares y navegadores modernos, con paridad matemática 1:1 respecto a la planilla Excel de liquidación semanal y mensual.

## Características principales

- **Cero datos personales en el repositorio**: Al abrir la aplicación por primera vez (*Zero-Data First*), elegís entre importar tu archivo de sincronización, configurar desde cero o probar con datos ficticios (**Modo Demo**).
- **Cálculo exacto (Paridad Excel)**:
  - Antigüedad por aniversario exacto `(mes, día)`.
  - Valor hora total: `ROUNDUP(basico * (1 + antiguedad/100), 0)`.
  - Total semanal: `ROUNDUP(valorHoraTotal * horas + colectivoUnitario * diasColectivo, 0)`.
  - Total mensual: `CEILING.MATH(sumaSemanal, 100)`.
- **4 pestañas móviles**:
  1. **Liquidar**: carga rápida semanal, desglose en vivo y total mensual del período.
  2. **WhatsApp**: vista previa lista del comprobante semanal o mensual con copia en 1 toque.
  3. **Historial**: semanas filtrables por año/mes (editar/eliminar) y evolución de escalas salariales.
  4. **Ajustes / Puente**: configuración general, escalas salariales, exportación/importación JSON v1 y reinicio local.
- **Offline real**: Service Worker (`sw.js`) con rutas relativas (`./`) compatible con subrutas de GitHub Pages (`https://<usuario>.github.io/<repo>/`).

## Uso diario

1. Abrí la app desde el ícono instalado en tu celular (o desde el navegador).
2. En **Liquidar**, seleccioná Mes, Año y N° de semana, ingresá las horas trabajadas, días de colectivo y una nota opcional.
3. Tocá **Guardar semana** o **Marcar pagada**.
4. Pasá a **WhatsApp**, elegí *Semanal* o *Mensual* y tocá **Copiar para WhatsApp** para pegarlo en el chat.

## Publicación en GitHub Pages

1. Subí los archivos estáticos del proyecto (`index.html`, `manifest.json`, `sw.js`, `css/`, `js/`, `assets/`) a tu repositorio en GitHub.
   > **Importante**: Nunca subas `1.1-Archivo Personal.xlsx` ni archivos `sueldo-valeria-sync.json` con datos reales a un repositorio público.
2. En GitHub, abrí **Settings > Pages**.
3. En **Build and deployment**, elegí **Deploy from a branch**, seleccioná la rama `main` y la carpeta `/ (root)`.
4. Guardá y esperá 1–2 minutos. Tu PWA quedará publicada en `https://<tu-usuario>.github.io/<nombre-repo>/`.
5. En Android (Chrome) o iOS (Safari), abrí la URL y elegí **Agregar a la pantalla de inicio** / **Instalar aplicación**.

## Sincronización con `tools/sync_excel.py`

1. **Desde Excel hacia la PWA**:
   - Ejecutá `python tools/sync_excel.py export` para generar `sueldo-valeria-sync.json`.
   - En la PWA (**Bienvenida** o **Ajustes > Importar JSON**), seleccioná ese archivo. El modo *Combinar* realiza un merge idempotente por `fechaVigencia` (escalas) e `id` (`YYYY-MM-SN` en semanas) conservando siempre la versión con `updatedAt` más reciente.
2. **Desde la PWA hacia Excel**:
   - En **Ajustes > Puente con Excel**, tocá **Exportar sueldo-valeria-sync.json**.
   - Guardá el archivo en tu PC y ejecutá `python tools/sync_excel.py import sueldo-valeria-sync.json` para actualizar la planilla sin perder fórmulas ni formatos.

## Verificación de cálculo (Tests unitarios)

Si tenés Node.js instalado, podés verificar la paridad matemática ejecutando:

```bash
node --test tests/test_calc.mjs
```
