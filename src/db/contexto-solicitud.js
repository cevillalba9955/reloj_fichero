import { AsyncLocalStorage } from 'node:async_hooks';
import {
  BaseNoDisponibleError,
  ConflictoConcurrenciaError,
  TokenRequeridoError,
  IntegridadError,
} from './errores.js';

// feature 044 (US3, research.md R5) — Contexto de una solicitud (request web u operación) para dos
// cosas que no deben viajar por el dominio:
//
// 1. TOKEN DE CONCURRENCIA OPTIMISTA. Al CARGAR una entidad con token (calendario, vacaciones
//    por legajo) el adaptador anota su `updated_at`; al GUARDARLA, lo envía como "token esperado".
//    Si otro proceso la modificó entre medio, el package responde conflicto y no se pisa nada.
//    Se transporta por contexto y no como campo del objeto porque el dominio reconstruye los
//    objetos (`{...calendario}`, `generarCalendario(periodo, esquema, previo)`): un campo se
//    perdería, y el puerto no admite pasar el token explícito sin tocar el dominio (FR-013).
//    Cada request tiene su propio mapa (AsyncLocalStorage): dos usuarios no se mezclan.
//    Fuera de un contexto (CLI, pruebas) rige un respaldo de proceso con el último token visto,
//    válido para flujos secuenciales de un solo hilo.
//
// 2. ERROR DE BASE DEL REQUEST. Los handlers envuelven los errores del servicio en errores HTTP
//    propios (p. ej. 400 CORRECCION_INVALIDA). Si la base falló, el router debe responder
//    503/409/412 igual: el pool registra acá el primer error de base y el router lo prioriza
//    cuando el request termina fallando.

const almacen = new AsyncLocalStorage();
const respaldo = new Map();

const ES_ERROR_DE_BASE = (err) =>
  err instanceof BaseNoDisponibleError
  || err instanceof ConflictoConcurrenciaError
  || err instanceof TokenRequeridoError
  || err instanceof IntegridadError;

/** Corre `fn` en un contexto nuevo (mapa de tokens y error de base propios). */
export function ejecutarEnContexto(fn) {
  return almacen.run({ tokens: new Map(), errorDeBase: null }, fn);
}

/** Token anotado para `clave` (p. ej. `calendario:202607`) en este contexto; `null` si no hay. */
export function tokenDe(clave) {
  const contexto = almacen.getStore();
  return (contexto ? contexto.tokens : respaldo).get(clave) ?? null;
}

/** Anota (o con `null`, borra) el token vigente de `clave`. */
export function guardarToken(clave, token) {
  const mapa = almacen.getStore()?.tokens ?? respaldo;
  if (token == null) mapa.delete(clave);
  else mapa.set(clave, token);
}

/** Recuerda el primer error de base (503/409/412/integridad) ocurrido en este contexto. */
export function registrarErrorDeBase(err) {
  const contexto = almacen.getStore();
  if (contexto && contexto.errorDeBase === null && ES_ERROR_DE_BASE(err)) contexto.errorDeBase = err;
}

/** El error de base registrado en este contexto, o `null`. */
export function errorDeBase() {
  return almacen.getStore()?.errorDeBase ?? null;
}
