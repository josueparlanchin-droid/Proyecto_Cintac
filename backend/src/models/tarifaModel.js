/**
 * models/tarifaModel.js
 * -----------------------------------------------------------------
 * Acceso a datos de las tarifas de flete por ruta.
 *
 * La tarifa es el insumo que convierte un peso en precio: sin ella el
 * calculador no podria cotizar. Por eso se puede importar masivamente
 * desde planillas .xlsx/.csv (endpoint /tarifas/upload).
 */

import { queryOne, queryAll, query } from '../config/db.js';
import { TIPO_OPERACION_DEFAULT } from '../utils/constantes.js';

/**
 * Busca la tarifa aplicable a una ruta.
 *
 * La consulta esta ORDENADA por preferencia de tipo de contenedor: si el
 * cliente pide un 40HC y la tarifa solo tiene un 40 generico registrado,
 * se usa el 40 antes que un 20. Asi una planilla incompleta sigue siendo
 * utilizable en vez de devolver "ruta sin tarifa".
 *
 * Se puede resolver en una sola consulta con ORDER BY sobre un CASE que
 * ordena primero la coincidencia exacta y luego el '40' generico:
 *   - tipo pedido y tipo guardado coinciden  -> prioridad 1
 *   - tipo pedido 40HC/40RF y guardado '40'  -> prioridad 2
 *   - cualquier otro caso                   -> no aparece
 *
 * El respaldo a '40' NO aplica a un pedido de 20 pies: usar la tarifa de
 * un contenedor de 40 para cotizar uno de 20 seria un precio incorrecto.
 *
 * La operacion (IMPORTACION / EXPORTACION) tambien es parte de la busqueda:
 * la misma ruta tiene precio propio para cada sentido comercial.
 *
 * @param {number} puertoOrigenId
 * @param {number} puertoDestinoId
 * @param {string} tipoContenedor
 * @param {string} [tipoOperacion]
 * @returns {Promise<object|null>}
 */
export async function buscarRuta(puertoOrigenId, puertoDestinoId, tipoContenedor, tipoOperacion = TIPO_OPERACION_DEFAULT) {
  return queryOne(
    `SELECT * FROM tarifas_flete
     WHERE puerto_origen_id = $1
       AND puerto_destino_id = $2
       AND tipo_operacion = $4
       AND (
         tipo_contenedor = $3
         OR ($3 IN ('40HC', '40RF') AND tipo_contenedor = '40')
       )
     ORDER BY CASE WHEN tipo_contenedor = $3 THEN 1 ELSE 2 END
     LIMIT 1`,
    [puertoOrigenId, puertoDestinoId, tipoContenedor, tipoOperacion],
  );
}

/**
 * Devuelve todas las tarifas registradas para una ruta.
 *
 * La usa la seleccion automatica: con la lista completa se puede comparar el
 * costo total de cada tipo de contenedor antes de elegir. `buscarRuta` sigue
 * siendo la via cuando el usuario fuerza un tipo puntual.
 *
 * @param {number} puertoOrigenId
 * @param {number} puertoDestinoId
 * @param {string} [tipoOperacion]
 * @returns {Promise<object[]>}
 */
export async function listarPorRuta(puertoOrigenId, puertoDestinoId, tipoOperacion = TIPO_OPERACION_DEFAULT) {
  return queryAll(
    `SELECT * FROM tarifas_flete
     WHERE puerto_origen_id = $1
       AND puerto_destino_id = $2
       AND tipo_operacion = $3
     ORDER BY tipo_contenedor`,
    [puertoOrigenId, puertoDestinoId, tipoOperacion],
  );
}

/**
 * @param {string} [tipoOperacion] - Si se informa, solo las tarifas de esa operacion.
 * @returns {Promise<object[]>} Todas las tarifas con los nombres de sus puertos.
 */
export async function listar(tipoOperacion = null) {
  return queryAll(
    `SELECT t.*,
           po.nombre AS origen_nombre,
           po.pais_origen AS origen_pais,
           po.region   AS origen_region,
           po.codigo   AS origen_codigo,
           pd.nombre AS destino_nombre,
           pd.pais_origen AS destino_pais,
           pd.region   AS destino_region,
           pd.codigo   AS destino_codigo
     FROM tarifas_flete t
     JOIN puertos po ON po.id = t.puerto_origen_id
     JOIN puertos pd ON pd.id = t.puerto_destino_id
     ${tipoOperacion ? 'WHERE t.tipo_operacion = $1' : ''}
     ORDER BY t.tipo_operacion, po.region, po.nombre, pd.nombre, t.tipo_contenedor`,
    tipoOperacion ? [tipoOperacion] : [],
  );
}

/**
 * @param {number} id
 * @returns {Promise<object|null>}
 */
export async function buscarPorId(id) {
  return queryOne('SELECT * FROM tarifas_flete WHERE id = $1', [id]);
}

/**
 * Upsert de una tarifa. Si la ruta y el tipo ya existen se actualizan
 * precio y dias; si no, se inserta.
 *
 * Se resuelve con un unico INSERT ... ON CONFLICT gracias al indice UNIQUE
 * (puerto_origen_id, puerto_destino_id, tipo_contenedor): en lugar del
 * SELECT previo, la base decide. Asi es atómico y no hay carrera entre dos
 * cargas de planillas simultaneas.
 *
 * `RETURNING (xmax = 0) AS es_insercion` permite distinguir el caso sin
 * consultar antes: en un INSERT, `xmax` vale 0; en un UPDATE por conflicto,
 * vale el id de la tupla que el motor acaba de crear para la nueva version,
 * por lo que es distinto de 0. Es la forma habitual de distinguir un INSERT
 * de un UPDATE cuando el upsert se resuelve en una sola sentencia.
 *
 * @param {{puerto_origen_id:number, puerto_destino_id:number, tipo_contenedor:string,
 *          precio_usd:number, dias_viaje_base:number, capacidad_max_tn:number}} tarifa
 * @returns {Promise<'insertada'|'actualizada'>}
 */
export async function guardar(tarifa) {
  const resultado = await query(
    `INSERT INTO tarifas_flete
       (puerto_origen_id, puerto_destino_id, tipo_contenedor, tipo_operacion,
        precio_usd, dias_viaje_base, capacidad_max_tn)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (puerto_origen_id, puerto_destino_id, tipo_contenedor, tipo_operacion) DO UPDATE SET
       precio_usd = excluded.precio_usd,
       dias_viaje_base = excluded.dias_viaje_base,
       capacidad_max_tn = excluded.capacidad_max_tn,
       actualizado_en = NOW()
     RETURNING (xmax = 0) AS es_insercion`,
    [
      tarifa.puerto_origen_id,
      tarifa.puerto_destino_id,
      tarifa.tipo_contenedor,
      tarifa.tipo_operacion ?? TIPO_OPERACION_DEFAULT,
      tarifa.precio_usd,
      tarifa.dias_viaje_base,
      tarifa.capacidad_max_tn,
    ],
  );

  return resultado.rows[0].es_insercion ? 'insertada' : 'actualizada';
}

/**
 * @param {number} id
 * @returns {Promise<boolean>}
 */
export async function eliminar(id) {
  const resultado = await query('DELETE FROM tarifas_flete WHERE id = $1', [id]);
  return resultado.rowCount > 0;
}

/** @returns {Promise<number>} total de rutas tarifadas. */
export async function contar() {
  const fila = await queryOne('SELECT COUNT(*) AS total FROM tarifas_flete');
  return fila.total;
}
