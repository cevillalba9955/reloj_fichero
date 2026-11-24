# Data Model: esquema `DB_EMPLEADOS`

**Feature**: 044-repositorio-oracle · Convenciones de vickyart: tablas `TM_*`, `updated_at TIMESTAMP(6)` en UTC mantenido por
trigger, JSON como `CLOB CHECK (… IS JSON)`, `ON DELETE CASCADE` hacia el período, nombres de restricciones
`pk_/fk_/ck_/ux_/ix_`. Los `NUMBER` concatenados a un CLOB llevan `TO_CHAR()` (bug ORA-06502, ver `db/README.md` de vickyart).

Los objetos de dominio se guardan completos en `datos` (R3 del research); las columnas de clave son las que se filtran/ordenan.

## Diagrama de relaciones

```text
TM_PERIODOS (periodo PK)                                      calendario; token `updated_at`
TM_CORRECCIONES      (periodo, legajo, fecha)                 una vigente por clave   ┐ sin FK a TM_PERIODOS:
TM_PAUSAS            (periodo, id)                                                    │ el estado del período
TM_JUSTIFICACIONES   (periodo, legajo, fecha)                 una vigente por clave   │ existe aunque no haya
TM_INFORMES_CIERRE   (periodo, tramo)                                                 ┘ calendario generado
TM_PADRON_PERIODO (periodo PK) ─< TM_PADRON (periodo, legajo)
TM_FICHADAS (raw_hex único; periodo sin FK)                 puede existir sin calendario
TM_VACACIONES_LEGAJO (legajo PK)
TM_VACACIONES_ASIGNACIONES (id PK; legajo)
TM_CONFIGURACION (clave PK)
```

`TM_FICHADAS.periodo` **no** tiene FK a `TM_PERIODOS`: hoy las fichadas de un mes se guardan aunque el calendario no
esté generado (el archivo de fichadas es independiente del de calendario).

## Tablas

### TM_PERIODOS — calendario del período (estado operativo)
| Columna | Tipo | Notas |
|---|---|---|
| `periodo` | `VARCHAR2(6)` PK | `YYYYMM`; `ck_periodos_formato` (`REGEXP_LIKE '^\d{4}(0[1-9]|1[0-2])$'`) |
| `datos` | `CLOB` `IS JSON` | el `calendario` completo (días, clasificaciones, `cerrado`, …) |
| `cerrado` | `NUMBER(1)` virtual | `JSON_VALUE(datos,'$.cerrado' RETURNING NUMBER)`; indexado; solo lectura (no regla) |
| `creado_en` | `TIMESTAMP(6)` | UTC |
| `updated_at` | `TIMESTAMP(6)` | UTC, trigger `trg_periodos_touch`; **token de concurrencia** |

Un `calendario` ausente (fila inexistente) ≡ `cargarCalendario → null`. `listarPeriodos` = períodos con fila.

> **Implementado (US3)**: el token es `updated_at` con microsegundos (`FF6`). Las tablas hijas **no tienen FK** a `TM_PERIODOS` (ver `db/ddl/01_periodos.sql`: hoy el estado de un período existe aunque el calendario no esté generado). `clave_vigente` es `VARCHAR2(80)` (`TO_CHAR(legajo)` infiere hasta 40 caracteres). `TM_PAUSAS` agrega `orden` (identidad) para ordenar por alta.

### TM_CORRECCIONES
| Columna | Tipo | Notas |
|---|---|---|
| `id` | `NUMBER` identidad PK | |
| `periodo` | `VARCHAR2(6)` FK → `TM_PERIODOS` `ON DELETE CASCADE` | |
| `legajo` | `NUMBER(10)` | |
| `fecha` | `VARCHAR2(10)` | `YYYY-MM-DD` (se conserva texto como en el dominio) |
| `vigente` | `NUMBER(1)` | `ck_correcciones_vigente IN (0,1)` |
| `datos` | `CLOB` `IS JSON` | objeto completo (entrada, salida, totalHoras, autor, motivo, …) |
| `clave_vigente` | `VARCHAR2(40)` virtual | `CASE WHEN vigente = 1 THEN periodo\|\|'\|'\|\|legajo\|\|'\|'\|\|fecha END`; **`ux_correcciones_vigente`** único |
| `creada_en` | `TIMESTAMP(6)` | UTC |

Orden de lectura: `id` (orden de alta, igual al array del archivo). `revertirCorreccion` = `vigente := 0` (conserva historia).

### TM_PAUSAS
`id VARCHAR2(80)` PK (`pausa-<legajo>-<fecha>-<n>`; para altas nuevas `<n>` sale de una secuencia, las migradas conservan su id),
`periodo` FK cascade, `legajo`, `fecha`, `vigente`, `datos`, `creada_en`. Índice `ix_pausas_periodo_legajo`.

### TM_JUSTIFICACIONES
Igual que correcciones: `id` identidad, `periodo`, `legajo`, `fecha`, `vigente`, `datos` (incluye `reversion {autor, fechaHora}` al
revertir), `clave_vigente` virtual + `ux_justificaciones_vigente`.

### TM_INFORMES_CIERRE
PK `(periodo, tramo)` con `tramo IN ('Mes','Q1','Q2')` (`ck_informes_tramo`), `datos` JSON (la entrada emitida), `updated_at`.
`guardarInformeCierre` hace *upsert* de un tramo; `cargarInformeCierre` devuelve el mapa por tramo o `null`.

### TM_FICHADAS
| Columna | Tipo | Notas |
|---|---|---|
| `id` | `NUMBER` identidad PK | |
| `periodo` | `VARCHAR2(6)` | del sink (por `fecha`, o el mes de recolección si no hay fecha); `ix_fichadas_periodo_legajo` |
| `legajo` | `NUMBER(10)` | puede ser `NULL` (registro inválido conservado) |
| `fecha` | `VARCHAR2(10)` | `NULL` si no imputable |
| `hora` | `VARCHAR2(8)` | `HH:MM[:SS]` o `NULL` |
| `metodo` | `VARCHAR2(20)` | |
| `raw_hex` | `VARCHAR2(80)` | frame de 20 bytes (40 hex); **`ux_fichadas_raw`** único (varios `NULL` permitidos) |
| `recibida_en` | `TIMESTAMP(6)` | UTC |

Sin datos biométricos (Principio V): `raw_hex` es el frame del protocolo (legajo, fecha, hora, método). Nunca se loguea.

### TM_PADRON_PERIODO / TM_PADRON
- `TM_PADRON_PERIODO(periodo VARCHAR2(6) PK)`: `generado_en TIMESTAMP(6)`, `vista VARCHAR2(200)` (traza de origen).
  **Sin FK a `TM_PERIODOS`**: hoy el padrón se sincroniza para el mes en curso aunque no haya calendario.
- `TM_PADRON(periodo, legajo)` PK compuesta, FK → `TM_PADRON_PERIODO` `ON DELETE CASCADE`; `categoria VARCHAR2(40)`,
  `nombre VARCHAR2(200)`, `fecha_ingreso VARCHAR2(10)` (`YYYY-MM-DD` o `NULL`).
  El nombre es dato personal: solo para mostrar; nunca va a logs.

### TM_VACACIONES_LEGAJO
`legajo NUMBER(10)` PK, `saldo NUMBER`, `ultimo_incremento_aplicado VARCHAR2(10)`, `movimientos CLOB IS JSON` (array),
`updated_at` (**token**). Sin fila ≡ `{ saldo: 0, ultimoIncrementoAplicado: null, movimientos: [] }`.

### TM_VACACIONES_ASIGNACIONES
`id VARCHAR2(80)` PK, `legajo NUMBER(10)`, `vigente NUMBER(1)`, `datos CLOB IS JSON`, `creada_en`, `updated_at`; `ix_vacasig_legajo`.
`revertirAsignacion` = `vigente := 0` + `reversion` en `datos`, solo si estaba vigente.

### TM_CONFIGURACION
| Columna | Tipo | Notas |
|---|---|---|
| `clave` | `VARCHAR2(40)` PK | `categorias`, `motivos-ausencia`, `vacaciones`, `roles`, `servicio` (`ck_config_clave IN (…)`) |
| `valor` | `CLOB` `IS JSON` | el documento (misma forma que el JSON de `config/*.json`; `servicio` = parámetros editables en camelCase) |
| `actualizado_por` | `VARCHAR2(100)` | usuario de la sesión web (rol de origen); `NULL` para la migración |
| `updated_at` | `TIMESTAMP(6)` | **token** |

Los validadores (`parseCategoriasConfig`, `parseMotivosAusenciaConfig`, `parseVacacionesConfig`, `parseRolesConfig`, validación de
`env-file.js`) siguen siendo los de hoy y se ejecutan **antes** de llamar al package (shape guard mínimo en PL/SQL).

### TM_MIGRACION_ARCHIVOS (auditoría de la migración)
`id` identidad, `ejecutada_en`, `modo` (`ensayo`/`aplicar`), `origen VARCHAR2(500)`, `informe CLOB IS JSON` (conteos por tipo).
Sin lógica; permite saber cuándo y con qué resultado se migró (útil para la bitácora de `deploy/db/migraciones/README.md`).

## Transiciones de estado

- **Período**: `abierto` → `cerrado` (campo `cerrado` dentro de `datos`; lo decide el dominio, la base solo lo guarda).
  Un período cerrado no admite correcciones/pausas/justificaciones nuevas (guarda en el servicio, sin cambios) ni fichadas
  nuevas (guarda en el sink; ver R10 del research).
- **Corrección / Justificación / Pausa / Asignación**: `vigente=1` → `vigente=0` (reversión o reemplazo por una nueva). Nunca se borran.
- **Fichada**: se inserta una vez; no se modifica ni se borra desde la aplicación.

## Reglas de integridad (en la base, no de negocio)

- Una corrección y una justificación **vigente** por `(periodo, legajo, fecha)` (índices únicos sobre columna virtual).
- Una fichada por `raw_hex`.
- `periodo`, `tramo`, `vigente` y `clave` con `CHECK`; JSON válido (`IS JSON`) en todas las columnas `datos`/`valor`.
- Borrar un período en cascada borra su estado asociado (uso solo en pruebas y desinstalación; la aplicación no borra períodos).

## Volumen esperado

~1,2 MB hoy (48 archivos). Sin particionado ni tuning especial; índices solo por las claves de consulta listadas.
