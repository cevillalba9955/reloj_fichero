# Contrato: cambios en la API web (`/api`)

Las rutas, métodos y cuerpos existentes **no cambian** salvo lo listado acá. Roles (`lector` / `editor` / `configurador`) sin cambios (FR-016).

## Errores nuevos (formato uniforme `{ error: { codigo, mensaje } }`)

| HTTP | `codigo` | Cuándo |
|---|---|---|
| 503 | `BASE_NO_DISPONIBLE` | cualquier endpoint, si la base no responde (nunca se sirven datos viejos, FR-008) |
| 409 | `CONFLICTO_CONCURRENCIA` | el registro cambió desde que se cargó (token vencido) |
| 412 | `TOKEN_REQUERIDO` | falta el token en un `PUT` de configuración cuando la fila ya existe |

El mensaje de 503 es siempre "No se puede conectar con la base de datos. Reintentá en unos minutos." y no revela usuario, contraseña ni cadena de conexión.

**Implementado (US3)**: el router (`src/web/api/router.js`) corre cada request en un contexto (`src/db/contexto-solicitud.js`); el pool registra el primer error de base y el router lo informa como 503/409/412 **aunque un handler lo haya envuelto** en su propio 400 (los handlers convierten todo error en un código de su endpoint). Si el handler traga el error y termina bien (p. ej. nombres de empleados, mejor esfuerzo), la respuesta no cambia. **El frontend no necesita cambios para el 503**: todos los clientes ya muestran `error.mensaje`.

## Página Configuración (todo requiere `configurador`, sin cambios)

Los `GET` de documentos de configuración devuelven además `token` (el `updatedAt` de la fila), y los `PUT`/`POST`/`DELETE` que
modifican ese documento lo reciben en `?token=` (igual que vickyart). Afecta a:

| Endpoint | `GET` agrega | Escritura exige |
|---|---|---|
| `/api/configuracion/reloj` (`servicio`) | `token` | `PUT ?token=` |
| `/api/configuracion/motivos-ausencia` (+ `POST`, `PUT :id`) | `token` | `?token=` |
| `/api/configuracion/categorias` (+ esquema semanal, modalidades, categorías) | `token` | `?token=` |
| configuración de vacaciones y roles (si se exponen) | `token` | `?token=` |

Tras cada escritura exitosa la respuesta trae el `token` nuevo. Un conflicto (`409`) mantiene lo guardado por el otro usuario; el frontend
muestra "Otro usuario modificó esta configuración" y recarga.

### Campo que sale de la página

`controlPort` deja de ser editable desde Configuración (es un puerto de proceso: permanece en el entorno, FR-004). `GET /api/configuracion/reloj`
ya no lo devuelve y `PUT` lo rechaza con `400 CONFIGURACION_INVALIDA` ("campo desconocido").

El aviso "requiere reiniciar el servicio de fichadas" se conserva para host/puerto/timeout del reloj y parámetros del servicio.

## Endpoints sin cambios de contrato (solo de almacenamiento)

`/api/calendarios/*`, `/api/fichadas-hoy/*` (incl. `consultar-reloj`), `/api/justificaciones/*`, `/api/resumen-periodo/*`,
`/api/vacaciones/*`, `/api/padron/sincronizar`, `/api/acl/*`, `/api/configuracion/reloj/memoria` y `/limpiar-memoria` (feature 043).

- `POST /api/padron/sincronizar`: igual respuesta; ahora escribe el snapshot en `TM_PADRON*`.
- Informe de cierre: la copia emitida se guarda en `TM_INFORMES_CIERRE` (la respuesta y `obsoleto` no cambian).

## Frontend

- `configuracion-client.js`: guarda el `token` recibido por documento y lo envía en `?token=` en las escrituras; ante `409`/`412`
  muestra el aviso y recarga el documento. Los formularios de Configuración (reloj, motivos, categorías, vacaciones) y sus tests se ajustan.
- Mensaje de error global para `503 BASE_NO_DISPONIBLE` ("No se puede conectar con la base de datos. Reintentá en unos minutos.").
