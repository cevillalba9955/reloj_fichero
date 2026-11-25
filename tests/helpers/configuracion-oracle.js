import { readFileSync } from 'node:fs';

// feature 044 (US4) — En modo `oracle` la web lee categorías, motivos, vacaciones, roles y parámetros
// del servicio de TM_CONFIGURACION. Las pruebas de integración contra la base de desarrollo cargan
// ahí una configuración conocida (la de config/*.json del repo + roles permisivos) y, al terminar,
// restauran lo que había.

const leerJson = (ruta) => JSON.parse(readFileSync(ruta, 'utf8'));

export function configuracionDePrueba() {
  return {
    categorias: leerJson('./config/categorias.json'),
    'motivos-ausencia': leerJson('./config/motivos-ausencia.json'),
    vacaciones: leerJson('./config/vacaciones.json'),
    roles: { rolPorDefecto: 'configurador', mapeo: {} },
  };
}

/** Reemplaza TM_CONFIGURACION por `docs`; devuelve `restaurar()` que deja lo que había. */
export async function sembrarConfiguracionOracle(pool, docs = configuracionDePrueba()) {
  const previo = await pool.ejecutar(async (conn, driver) => (await conn.execute(
    'SELECT clave, valor, actualizado_por FROM tm_configuracion',
    [],
    { outFormat: driver.OUT_FORMAT_OBJECT, fetchInfo: { VALOR: { type: driver.STRING } } },
  )).rows);

  const reemplazar = (filas) => pool.ejecutar(async (conn) => {
    await conn.execute('DELETE FROM tm_configuracion');
    for (const f of filas) {
      // eslint-disable-next-line no-await-in-loop
      await conn.execute(
        'INSERT INTO tm_configuracion (clave, valor, actualizado_por) VALUES (:c, :v, :u)',
        { c: f.CLAVE, v: f.VALOR, u: f.ACTUALIZADO_POR ?? null },
      );
    }
  });

  await reemplazar(Object.entries(docs).map(([CLAVE, valor]) => ({ CLAVE, VALOR: JSON.stringify(valor), ACTUALIZADO_POR: 'PRUEBA' })));
  return () => reemplazar(previo);
}
