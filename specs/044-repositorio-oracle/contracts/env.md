# Contrato: variables de entorno (después de la feature 044)

El entorno queda solo con lo **necesario para arrancar y conectarse** (FR-004, FR-018). Todo lo demás vive en la base.

## Nuevas (obligatorias en los procesos que usan la base: web, servicio de fichadas, CLI, scripts de base)

| Variable | Default | Notas |
|---|---|---|
| `DB_EMPLEADOS_USER` | — | usuario/esquema propietario (`DB_EMPLEADOS`). **Credenciales de escritura**, distintas de las de RRHH |
| `DB_EMPLEADOS_PASSWORD` | — | nunca se loguea ni aparece en mensajes de error |
| `DB_EMPLEADOS_CONNECT_STRING` | — | EZCONNECT `host:puerto/servicio` |
| `DB_EMPLEADOS_POOL_MIN` | `1` | entero ≥ 0 |
| `DB_EMPLEADOS_POOL_MAX` | `4` | entero ≥ `POOL_MIN` |
| `DB_EMPLEADOS_CALL_TIMEOUT_MS` | `10000` | tope por llamada (entero > 0) |

Validación fail-fast con error que enumera **por nombre** las faltantes/inválidas, sin exponer valores (mismo criterio que `readOracleRosterConfig`).

Solo para desarrollo, pruebas y despliegue de la base (`scripts/`, no las lee la aplicación):

| Variable | Uso |
|---|---|
| `DB_ADMIN_USER`, `DB_ADMIN_PASSWORD` | usuario con `CREATE USER` (el DBA, o `DEVADMIN` del Docker de desarrollo); solo para `npm run db:crear-esquema` |
| `RS956_CONFIRMAR_BASE` | nombre del servicio Oracle para confirmar que un script destructivo (`db:desplegar`, `db:probar`, `db:sembrar`, migración con `--aplicar`) puede correr contra una base **no local** (equivale a `--confirmar-base`) |
| `DB_EMPLEADOS_PRUEBAS=1` | habilita las pruebas que **borran** datos de prueba (contrato de puertos con el adaptador Oracle); nunca activarla contra una base con datos reales |
| `DB_PORT`, `ORACLE_PWD`, `DEV_ADMIN_USER`, `DEV_ADMIN_PWD` | de `docker/.env` (Docker de desarrollo; el puerto del host es 1522 por defecto) |

## Se mantienen (arranque / otra base)

| Variable | Motivo |
|---|---|
| `RRHH_ORACLE_*` | padrón de RRHH, **solo lectura**, credenciales distintas (FR-017) |
| `FICHADAS_CONTROL_PORT`, `FICHADAS_CONTROL_URL` | puertos/URL del control local entre procesos (excepción de arranque) |
| `PRESENTISMO_LOG_DIR`, `FICHADAS_LOG_DIR`, `FICHADAS_OUTPUT_DIR` | logs y exportes (no son estado) |
| `ACL_HEADER_ROL` | nombre del header del que se lee el rol de origen |
| `PRESENTISMO_HOY` | solo tests |
| ~~`PRESENTISMO_PERSISTENCIA`~~ | **retirada en la US6** (era transitoria `archivo` \| `oracle`); el sistema usa siempre la base |

## Se retiran de `.env.example` al final (US6)

`PRESENTISMO_REPO_DIR`, `PRESENTISMO_CATEGORIAS_CONFIG`, `PRESENTISMO_MOTIVOS_AUSENCIA_CONFIG`, `PRESENTISMO_VACACIONES_CONFIG`,
`ACL_ROLES_CONFIG`, `FICHADAS_ROSTER_CONFIG`, `PRESENTISMO_PADRON` (valor `archivo`), `FICHADAS_PADRON=archivo`, `CONFIGURACION_ENV_PATH`, y los
parámetros editables que pasan a la base (`FICHADAS_HOST`, `FICHADAS_PORT`, `FICHADAS_TIMEOUT_MS`, `FICHADAS_TICK_INTERVAL_MS`,
`FICHADAS_STATUS_INTERVAL_MS`, `FICHADAS_ENTRADA_HORA`, `FICHADAS_ENTRADA_DURACION`, `FICHADAS_FULL_HANDSHAKE`, `PRESENTISMO_RESUMEN_PERIODO`).

Si alguna de estas variables sigue definida después del corte y su valor difiere del guardado en la base, el servicio **lo avisa al arrancar** y usa el de la base (R7).
