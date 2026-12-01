# Dominio de Presentismo (feature 004)

Cálculo de horas trabajadas por período de liquidación a partir de las fichadas
(features 001/002) y el padrón de RRHH (feature 003). Diseño dominio puro +
puertos/adaptadores; ver [spec](../specs/004-dominio-presentismo/spec.md),
[plan](../specs/004-dominio-presentismo/plan.md) y
[data-model](../specs/004-dominio-presentismo/data-model.md).

## Conceptos

- **Calendario del mes** (`YYYYMM`): institucional y compartido. Cada día es
  `Laborable`, `No Laborable` o `Feriado`.
- **Período de liquidación**: recorte del calendario según la modalidad del
  empleado — mes completo (`Mensual`) o quincena `Q1` (1–15) / `Q2` (16–fin).
- **Categoría**: define la modalidad y sus parámetros de jornada. Se configura en
  este sistema; la asignación legajo→categoría se lee del padrón Oracle.
- **Jornada**: día × empleado. Entrada = primera fichada de la ventana de
  apertura; salida = última de la de cierre. Tolerancia lleva a la hora oficial
  sin generar horas extra. Feriado acredita la jornada esperada.
- **Corrección manual** y **Pausa intermedia**: ajustes auditables de un
  responsable (autor, motivo obligatorio, reversibles).

## Configuración y almacenamiento

Desde la feature 044 **todo el estado** (calendarios y reclasificaciones, correcciones, pausas,
justificaciones, informes de cierre, fichadas, padrón por período y vacaciones) y **toda la
configuración** (categorías y modalidades con el esquema semanal, motivos de ausencia,
vacaciones, roles y parámetros del servicio) viven en la base Oracle propia **`DB_EMPLEADOS`**.
Los archivos JSON de `data/` y `config/` ya no se leen ni se escriben.

- Las categorías y modalidades se editan en la página **Configuración**; la configuración
  inicial de una instalación nueva sale de `config/*.example.json` (`npm run db:sembrar`).
  Esquema: [contracts/categorias-config.schema.md](../specs/004-dominio-presentismo/contracts/categorias-config.schema.md).
- Instalación y actualización de la base: [despliegue-bd.md](despliegue-bd.md). Modelo de datos y
  diagramas: [modelo-del-sistema.md](modelo-del-sistema.md).

Variables de entorno (`.env`, ver `.env.example`): solo arranque y conexión.

| Variable | Descripción | Default |
|----------|-------------|---------|
| `DB_EMPLEADOS_USER` / `_PASSWORD` / `_CONNECT_STRING` | Base propia (lectura/escritura) | — |
| `PRESENTISMO_LOG_DIR` | Logs NDJSON | `./logs` |
| `RRHH_ORACLE_*` | Padrón de RRHH (solo lectura, otras credenciales) | — |

El acceso al padrón de RRHH reutiliza las variables `RRHH_ORACLE_*` de la feature 003
(solo lectura, credenciales solo por entorno — Constitución, Principio II).

## CLI

```bash
npm run presentismo -- <subcomando> [opciones]
```

- `generar-calendario --periodo YYYYMM`
- `reclasificar --periodo YYYYMM --fecha YYYY-MM-DD --clasificacion <Laborable|NoLaborable|Feriado> --autor <id>`
- `calcular --periodo YYYYMM [--legajo N] [--formato json|tabla] [--detalle]` — sin `--legajo` calcula toda la plantilla activa del padrón Oracle.
- `listar-padron [--formato tabla|json]` — legajos activos del padrón con su categoría y modalidad (marca las categorías no configuradas).
- `sincronizar-padron` — consulta el padrón de RRHH una vez y lo guarda como snapshot del mes en curso en la base (`TM_PADRON`).
- `importar-fichadas --periodo YYYYMM [--fichadas-dir ./output]` — lee los exports de sesión (`fichadas-*.json`) de `consultar-fichadas` y registra las del período en la base (`TM_FICHADAS`), deduplicadas por `rawHex`.

Fuente del padrón: `--padron archivo|oracle` (default `archivo`: el snapshot del período guardado en la base; `oracle`: consulta en vivo al padrón de RRHH).
- `correccion --periodo YYYYMM --legajo N --fecha YYYY-MM-DD (--horas HH:MM | --revertir) --autor <id> --motivo "<texto>"`
- `pausa --periodo YYYYMM --legajo N --fecha YYYY-MM-DD (--desde HH:MM --hasta HH:MM | --revertir <id>) --autor <id> --motivo "<texto>"`

Precedencia de configuración: argumento CLI > variable de entorno > default.

## Limitaciones conocidas

- **Fuente de fichadas**: `calcular` lee las fichadas de la base (`TM_FICHADAS`), que las
  guarda el servicio de fichadas en cada ciclo (o `importar-fichadas` desde exports de sesión).
  Las fichadas sin fecha no se imputan a un período (se informan y omiten en la importación).
- **Categoría por período**: se asume estable dentro del período (spec,
  Clarifications); un cambio intra-período se resuelve manualmente.

## Validación

`npm test` corre la suite completa (unitarios de dominio con fixtures de
calibración, contrato de puertos, integración por historia y rendimiento).
Guía end-to-end: [quickstart](../specs/004-dominio-presentismo/quickstart.md).

## Interfaz web (feature 007)

Pantalla principal (React) que muestra el calendario del último mes generado,
el período de liquidación activo y permite reclasificar días con confirmación
explícita. Ver [spec](../specs/007-ui-calendario-mensual/spec.md) y
[quickstart](../specs/007-ui-calendario-mensual/quickstart.md) para el detalle
funcional y los 7 escenarios de validación manual.

**Desarrollo** (recarga en caliente, dos procesos):

```bash
node src/web/server.js          # backend: sirve /api en :4173
cd frontend && npm install && npm run dev   # frontend: Vite proxya /api al backend
```

**Producción** (un solo proceso Node sirve API + estáticos):

```bash
cd frontend && npm install && npm run build   # genera frontend/dist
cd .. && npm run web                          # sirve /api y frontend/dist en :4173
```

Variable de entorno adicional: `PRESENTISMO_WEB_PORT` (puerto del servidor
web, default `4173`). Reutiliza `PRESENTISMO_REPO_DIR`, `PRESENTISMO_LOG_DIR`
y `PRESENTISMO_CATEGORIAS_CONFIG` de la tabla anterior. Requiere al menos un
calendario generado (`npm run presentismo -- generar-calendario --periodo
YYYYMM`) para mostrar la grilla; sin ninguno, la pantalla muestra el estado
vacío global.

Tests: `node --test tests/contract/web-api-calendario.test.js
tests/integration/reclasificar-desde-api.test.js
tests/unit/file-presentismo-repository-listar.test.js` (backend) y
`cd frontend && npm run test` (componentes).

## Informe al cierre del período (feature 018)

Al **cerrar** un período de liquidación (`POST /api/calendarios/:periodo/cerrar`)
el sistema emite y guarda dos informes por tramo:

- **Resumen de horas computadas**: una fila por empleado del padrón del período
  (legajo, nombre, modalidad, total de horas computadas y contadores), más el
  total general y la lista de pendientes.
- **Detalle de asistencia**: por empleado, la asistencia día por día del tramo,
  con marcas de corrección/justificación y el subtotal de horas.

En modo `MENSUAL` (Configuración › Reloj y servicio › granularidad del resumen) se emite el tramo `Mes`; en
`QUINCENAL`, `Q1`, `Q2` y además `Mes` — el **informe de asistencia mensual
unificado** (feature 021), que consolida las dos quincenas en el mes calendario
completo. La copia se guarda en la base (`TM_INFORMES_CIERRE`, una fila por tramo). El
registro corporativo de liquidación (sistemas de la empresa) es trabajo aparte.

- **Re-emisión a demanda**: `POST /api/calendarios/:periodo/informe-cierre`
  (`?tramo=Q1|Q2|Mes` en modo quincenal; `?tramo=Mes` u omitido en mensual) —
  rol **editor** o superior; el período debe estar cerrado (si no,
  `409 PERIODO_ABIERTO`). Reemplaza la copia guardada del tramo.
- **Lectura**: `GET /api/calendarios/:periodo/informe-cierre`
  (`?tramo=Q1|Q2|Mes`) — devuelve la copia guardada, con `obsoleto: true` si el
  período se reabrió después de emitir (`404 INFORME_NO_EMITIDO` si nunca se
  emitió).
- **Reabrir** el período (`POST .../reabrir`) marca **todas** las copias del
  período (incluida `Mes`) como desactualizadas; volver a cerrar (o re-emitir)
  las regenera.

En la página **Resumen del Período** la acción *"Emitir informe de cierre"*
aparece habilitada sólo cuando el período está cerrado y el rol alcanza; abre
una vista imprimible (imprimir / guardar como PDF desde el navegador). En la
página **Calendario**, con el período del mes cerrado, aparece además la acción
*"Ver informe"* / *"Descargar PDF"* del informe mensual (tramo `Mes`): mismo
formato que los informes de cierre, referido al mes calendario completo
(feature 021).

### Informe de la primera quincena antes del cierre (feature 022)

En modo `QUINCENAL`, el informe de la **primera quincena** (`Q1`, días 1–15) se
puede emitir **manualmente** sobre un mes todavía **abierto**, una vez que la
primera quincena terminó (fecha del servidor posterior al día 15), sin esperar
al cierre del mes:

- `POST /api/calendarios/:periodo/informe-cierre?tramo=Q1` sobre un período
  abierto — rol **editor** o superior. Se acepta sólo si la instalación es
  `QUINCENAL` y la primera quincena ya terminó; si aún está en curso,
  `409 QUINCENA_EN_CURSO`. Para cualquier otro tramo sobre un período abierto
  sigue siendo `409 PERIODO_ABIERTO`.
- La copia guardada lleva `sello.anticipado: true` (y `modo: 'manual'`). Se
  puede **re-emitir** a demanda mientras el mes siga abierto; emitirla **no**
  bloquea correcciones/pausas/justificaciones sobre los días 1–15.
- Al **cerrar** el mes, la emisión automática de cierre reescribe `Q1` con
  `sello.anticipado: false` (`modo: 'automatico'`): a partir de ahí el informe
  de Q1 es el de cierre.
- `GET /api/resumen-periodo?periodo=<YYYYMM>-Q1` expone
  `emisionAnticipadaQ1Disponible` (`true` sólo con modo `QUINCENAL`, tramo `Q1`,
  período abierto y primera quincena terminada). En la página **Resumen del
  Período** ese flag habilita el botón *"Emitir informe de la primera
  quincena"* / *"Re-emitir"*, y la copia se muestra con un aviso persistente de
  emisión anticipada.
- `PRESENTISMO_HOY` (`YYYY-MM-DD`) sobreescribe la fecha del servidor usada para
  decidir la ventana anticipada — sólo para tests; en producción es el reloj
  real.

Tests: `node --test tests/unit/presentismo-informe-cierre.test.js
tests/unit/file-presentismo-repository-informe.test.js
tests/contract/web-api-informe-cierre.test.js
tests/integration/informe-cierre.integration.test.js` (backend) y
`cd frontend && npx vitest run src/components/AccionInformeCierre.test.jsx
src/components/InformeCierrePrintable.test.jsx
src/components/PaginaCalendario.test.jsx` (componentes).
