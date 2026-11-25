# Contrato: packages PL/SQL de `DB_EMPLEADOS`

Solo **persistencia y lectura** (Principio VI): DML sobre `TM_*`, (de)serialización JSON y *shape guard*. **Sin reglas de negocio ni
cálculo**: el dominio JS ya validó. Convenciones de vickyart: parámetros `CLOB` de entrada/salida (JSON plano: fechas `YYYY-MM-DD`,
enums string, sin `Date`), flags `OUT BOOLEAN` (`p_encontrado`, `p_conflicto`), token `updated_at` como `VARCHAR2`
en formato `YYYY-MM-DD"T"HH24:MI:SS.FF3"Z"`, todo `NUMBER` concatenado a CLOB con `TO_CHAR()`, operaciones de varias filas con
`SAVEPOINT` (la sesión Node hace el `COMMIT`/`ROLLBACK`).

## Códigos de error (`RAISE_APPLICATION_ERROR`, el `SQLERRM` lleva un JSON `{error, campo?, mensaje}`)

| Package | Forma → 400 | Conflicto de token → 409 | Falta token → 412 | Integridad → 409 |
|---|---|---|---|---|
| `PKG_PRESENTISMO` | -20101 | -20102 | -20103 | -20104 (índice único vigente, FK período) |
| `PKG_FICHADAS` | -20111 | — | — | -20114 |
| `PKG_PADRON` | -20121 | — | — | -20124 |
| `PKG_VACACIONES` | -20131 | -20132 | -20133 | -20134 |
| `PKG_CONFIGURACION` | -20141 | -20142 | -20143 | — |
| `PKG_MIGRACION` | -20151 | — | — | ORA-00001 (el período vuelve atrás entero) |

**Implementado así (US3)**: el conflicto de token NO es excepción: el package devuelve `p_conflicto = TRUE` (como `actualizar` de `PKG_TINTAS`) y el adaptador lanza `ConflictoConcurrenciaError`. Los códigos -20x02/-20x04 quedan reservados (la unicidad llega como ORA-00001, que `errores.js` traduce a `IntegridadError`). La validación de forma va ANTES del bloque con `SAVEPOINT` (si no, el `ROLLBACK TO` de un savepoint inexistente tapa el error con ORA-01086).
`p_conflicto = TRUE` equivale a -20x02 sin excepción cuando el package devuelve el estado vigente (como `actualizar` de `PKG_TINTAS`);
se documenta por procedimiento cuál de las dos formas usa. Resultado `NULL`/`p_encontrado = FALSE` = no existe (el adaptador JS lo traduce a `null`).

## PKG_PRESENTISMO

```text
cargar_calendario     (p_periodo IN VARCHAR2, p_resultado OUT CLOB, p_encontrado OUT BOOLEAN)
                       -> { "calendario": {…}, "token": "…" }
guardar_calendario    (p_periodo IN VARCHAR2, p_calendario IN CLOB, p_esperado_token IN VARCHAR2,
                       p_resultado OUT CLOB, p_conflicto OUT BOOLEAN)
                       upsert; el token es OBLIGATORIO si la fila existe (-20103); distinto del vigente -> p_conflicto=TRUE
listar_periodos       (p_resultado OUT CLOB)                  -> ["202512", …] ascendente
listar_correcciones   (p_periodo, p_legajo IN NUMBER DEFAULT NULL, p_resultado OUT CLOB)  -> [ {…datos…} ] por id
guardar_correccion    (p_correccion IN CLOB)                  marca vigente=0 la previa de (periodo,legajo,fecha) e inserta, con SAVEPOINT
revertir_correccion   (p_periodo, p_legajo, p_fecha, p_encontrada OUT BOOLEAN)
listar_pausas         (p_periodo, p_legajo DEFAULT NULL, p_resultado OUT CLOB)
guardar_pausa         (p_pausa IN CLOB, p_id OUT VARCHAR2)    id = el recibido o 'pausa-<legajo>-<fecha>-<seq>'
revertir_pausa        (p_periodo, p_id, p_encontrada OUT BOOLEAN)
listar_justificaciones(p_periodo, p_legajo DEFAULT NULL, p_resultado OUT CLOB)
guardar_justificacion (p_justificacion IN CLOB)               igual que corrección
revertir_justificacion(p_periodo, p_legajo, p_fecha, p_reversion IN CLOB, p_encontrada OUT BOOLEAN)
guardar_informe_cierre(p_periodo, p_tramo, p_entrada IN CLOB) upsert de un tramo
cargar_informe_cierre (p_periodo, p_resultado OUT CLOB, p_encontrado OUT BOOLEAN)  -> { "Mes": {…}, "Q1": {…} }
```
Los `p_*` de entrada JSON incluyen `periodo`, `legajo`, `fecha` (el package los extrae con `JSON_VALUE` para las columnas de clave).

## PKG_FICHADAS

```text
registrar     (p_fichadas IN CLOB, p_periodo IN VARCHAR2, p_resultado OUT CLOB)   [ {periodo, legajo, fecha, hora, metodo, rawHex} ]
                       -> { "agregadas": n, "duplicadas": n, "total": n }; los repetidos DENTRO del lote se descartan con
                       ROW_NUMBER y los ya guardados con IGNORE_ROW_ON_DUPKEY_INDEX; los sin rawHex se insertan siempre, en una
                       sentencia aparte (corrección US2: en una sola sentencia con el hint, Oracle descartaba también la fila
                       sin rawHex si el lote traía un repetido). `total` cuenta el período de p_periodo (todos si es NULL).
listar_periodo(p_periodo IN VARCHAR2, p_legajo IN NUMBER, p_resultado OUT CLOB)   (p_legajo NULL = todos)
                       -> [ {legajo, fecha, hora, metodo, rawHex} ] ordenadas por fecha, hora, legajo
contar        (p_periodo IN VARCHAR2, p_total OUT NUMBER)   (p_periodo NULL = todos)    (verificación de migración y diagnóstico)
```

## PKG_PADRON

```text
reemplazar_snapshot(p_periodo IN VARCHAR2, p_vista IN VARCHAR2, p_empleados IN CLOB, p_resultado OUT CLOB)
                       [ {legajo, categoria, nombre, fechaIngreso} ] -> { "generadoEn": "…", "cantidad": n }; todo o nada
obtener_snapshot   (p_periodo IN VARCHAR2, p_resultado OUT CLOB, p_encontrado OUT BOOLEAN)
                       -> { "generadoEn", "vista", "empleados": […] }
```
El rechazo de un padrón vacío (no sobrescribir) es decisión del llamador JS, como hoy (`padron-sync.js`).

## PKG_VACACIONES

```text
cargar_legajo       (p_legajo IN NUMBER, p_resultado OUT CLOB, p_encontrado OUT BOOLEAN)   -> {saldo, ultimoIncrementoAplicado, movimientos, token}
guardar_legajo      (p_legajo, p_datos IN CLOB, p_esperado_token IN VARCHAR2, p_resultado OUT CLOB, p_conflicto OUT BOOLEAN)  token obligatorio si existe
guardar_asignacion  (p_asignacion IN CLOB)             upsert por id
cargar_asignacion   (p_id IN VARCHAR2, p_resultado OUT CLOB, p_encontrado OUT BOOLEAN)
listar_asignaciones (p_legajo IN NUMBER DEFAULT NULL, p_resultado OUT CLOB)
revertir_asignacion (p_id, p_reversion IN CLOB, p_resultado OUT CLOB)   NULL si no existe o ya no estaba vigente
```

## PKG_CONFIGURACION

```text
obtener  (p_clave IN VARCHAR2, p_resultado OUT CLOB, p_encontrado OUT BOOLEAN)  -> { "valor": {…}, "token": "…" }
guardar  (p_clave, p_valor IN CLOB, p_esperado_token IN VARCHAR2, p_usuario IN VARCHAR2,
          p_resultado OUT CLOB, p_conflicto OUT BOOLEAN)       crea si no existe (sin token); si existe, token obligatorio (-20143)
tokens   (p_resultado OUT CLOB)                                 -> { "categorias": "…", "motivos-ausencia": "…", … }   (refresco del ConfigStore, R6)
```
`p_clave` restringida por `ck_config_clave` (`categorias`, `motivos-ausencia`, `vacaciones`, `roles`, `servicio`).

## PKG_MIGRACION (US2 — agregado en la implementación)

```text
importar_periodo (p_periodo IN VARCHAR2, p_estado IN CLOB, p_resultado OUT CLOB)
                       p_estado = { calendario?, correcciones[], pausas[], justificaciones[], informe?, padron?, fichadas[] }
                       SOLO si el período no existe (TM_PERIODOS; sin calendario, TM_PADRON_PERIODO): copia las filas TAL
                       CUAL (vigente, datos, generadoEn del padrón) en un SAVEPOINT; cualquier error → el período entero vuelve atrás.
                       -> { "existia": true } | { "existia": false, "calendario", "correcciones", "pausas", "justificaciones",
                            "informes", "padron", "fichadas" }
registrar_corrida(p_modo IN VARCHAR2, p_origen IN VARCHAR2, p_informe IN CLOB)   modo ensayo | aplicar → TM_MIGRACION_ARCHIVOS
contar           (p_resultado OUT CLOB)   -> filas por tipo (informe archivos vs. base y verificar-migracion)
```
**Desviación**: el plan preveía reproducir los archivos con los procedimientos de cada package. No alcanza: `guardar_*`
fuerza `vigente = 1` y `revertir_*` no recrea los datos que el archivo guarda al revertir (p. ej. `reversion` de una
justificación), así que la historia no quedaría idéntica. Un procedimiento de copia exacta, de un solo uso y sin reglas,
mantiene la regla "solo persistencia" y da el todo-o-nada por período que pide R12.

## Revisión de PR (Flujo de Desarrollo y Revisión)

Verificaciones que replican las de vickyart (las automatiza `tests/unit/arquitectura-db.test.js`):
```bash
grep -nEi 'esquemaSemanal|resolverModalidad|aperturaOficial|cierreOficial|margenAperturaMin|margenCierreMin|tipoPago' db/plsql/*.pkb   # -> vacío: sin reglas de dominio
grep -nE '\bCOMMIT\b|\bROLLBACK\b( +[^T]|$)' db/plsql/*.pkb   # -> vacío: la transacción es del llamador (solo se admite ROLLBACK TO SAVEPOINT)
```
