#!/usr/bin/env bash
# Actualización del despliegue Linux (docs/despliegue-linux.md §7 y §8.8):
# pull + dependencias + rebuild del frontend + restart de los servicios.
#
# Uso (desde el clone, como root):
#   sudo deploy/actualizar.sh [--sin-web] [--base-actualizada]
#
# feature 044 — LA BASE PRIMERO (docs/despliegue-bd.md §4 y §6): si la versión nueva trae
# cambios en db/ o deploy/db/, el script se detiene ANTES de reiniciar los servicios, lista los
# archivos y deja la marca .rs956-base-pendiente. Aplicar migraciones + 02_actualizar_codigo.sql
# + verificar.sql en la base y volver a correrlo con --base-actualizada.
set -euo pipefail

USUARIO=rs956
SIN_WEB=0
BASE_ACTUALIZADA=0
for arg in "$@"; do
  case "$arg" in
    --sin-web) SIN_WEB=1 ;;
    --base-actualizada) BASE_ACTUALIZADA=1 ;;
    *) echo "[actualizar] opción desconocida: $arg (uso: [--sin-web] [--base-actualizada])" >&2; exit 2 ;;
  esac
done

DIR="$(cd "$(dirname "$0")/.." && pwd)"

log()  { echo "[actualizar] $*"; }
die()  { echo "[actualizar] ERROR: $*" >&2; exit 1; }
como_usuario() { sudo -u "$USUARIO" env "PATH=$PATH" "$@"; }

[[ $EUID -eq 0 ]] || die "ejecutar como root: sudo deploy/actualizar.sh"

MARCA_BASE="$DIR/.rs956-base-pendiente"
ANTES="$(como_usuario git -C "$DIR" rev-parse HEAD)"

log "actualizando código (git pull --ff-only)..."
como_usuario git -C "$DIR" pull --ff-only

# feature 044: ¿la versión nueva cambia la base? Se acumula en la marca hasta que se confirme.
CAMBIOS_BASE="$(como_usuario git -C "$DIR" diff --name-only "$ANTES" HEAD -- db deploy/db || true)"
if [[ -n "$CAMBIOS_BASE" ]]; then
  printf '%s\n' "$CAMBIOS_BASE" >> "$MARCA_BASE"
fi
if [[ -f "$MARCA_BASE" ]]; then
  if [[ $BASE_ACTUALIZADA -eq 1 ]]; then
    log "base confirmada como actualizada (--base-actualizada): se sigue con la aplicación"
    rm -f "$MARCA_BASE"
  else
    echo "[actualizar] ============================================================" >&2
    echo "[actualizar] LA BASE PRIMERO: esta versión cambia la base de datos:" >&2
    sort -u "$MARCA_BASE" | sed 's/^/[actualizar]   /' >&2
    echo "[actualizar] Antes de reiniciar la aplicación, en DB_EMPLEADOS (docs/despliegue-bd.md §4):" >&2
    echo "[actualizar]   1. migraciones nuevas de deploy/db/migraciones/ (en orden)" >&2
    echo "[actualizar]   2. deploy/db/02_actualizar_codigo.sql (corre verificar.sql)" >&2
    echo "[actualizar] y después: sudo deploy/actualizar.sh --base-actualizada" >&2
    echo "[actualizar] ============================================================" >&2
    die "detenido antes de reiniciar los servicios (el código nuevo ya está descargado)"
  fi
fi

log "dependencias del backend..."
como_usuario npm --prefix "$DIR" ci --omit=dev

if [[ $SIN_WEB -eq 0 ]]; then
  log "rebuild del frontend..."
  como_usuario npm --prefix "$DIR/frontend" ci
  (cd "$DIR/frontend" && como_usuario npm run build)
fi

# Si cambiaron los units versionados, systemd necesita la copia y el reload.
for u in "$DIR"/deploy/*.service "$DIR"/deploy/*.timer; do
  cp "$u" /etc/systemd/system/
done
systemctl daemon-reload

systemctl restart rs956-fichadas.service
[[ $SIN_WEB -eq 0 ]] && systemctl restart rs956-web.service

sleep 2
for s in rs956-fichadas.service $([[ $SIN_WEB -eq 0 ]] && echo rs956-web.service); do
  systemctl is-active --quiet "$s" && log "$s: active" || die "$s NO está activo — revisar: journalctl -u $s -n 50"
done
log "actualización completa"
