# Fixture de la migración de archivos (feature 044, US2, T081)

Réplica mínima de `data/` y `config/` para las pruebas de `src/db/migracion-archivos.js`:

- `P199901`: período abierto con historial (corrección reemplazada, pausa y justificación revertidas,
  fichada con `rawHex` repetido dentro del archivo y una sin `rawHex`), padrón con acentos.
- `P199902`: período cerrado con informe de cierre (`Q1`, `Q2`).
- `P199903`: `calendario.json` **corrupto** (el período no se importa) y un `.tmp` que se ignora.
- `vacaciones.json` (2 legajos, 1 asignación) + un `.bak-*` y un directorio viejo (`presentismo/`) ignorados.
- `config/*.json` y `env-de-prueba` (parámetros del servicio).

Períodos de 1999 y legajos 91000xx para no chocar con datos de desarrollo. Lo genera un script único; no editar a mano
sin actualizar los conteos esperados de `tests/unit/migracion-*.test.js`.
