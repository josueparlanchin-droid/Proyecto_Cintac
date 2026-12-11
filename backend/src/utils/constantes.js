/**
 * utils/constantes.js
 * -----------------------------------------------------------------
 * Todos los parametros de negocio del calculo viven aqui.
 *
 * Concentrarlos tiene dos ventajas practicas para el proyecto academico:
 *  1. Si el docente pide cambiar el impuesto de 19% a 18%, se edita UNA linea.
 *  2. El informe PDF puede imprimir estas constantes como "base de calculo",
 *    ya que el cliente ve exactamente que reglas se aplicaron.
 */

/** Tasa del impuesto ad valorem aplicado sobre el valor CIF. */
export const TASA_IMPUESTO_CIF = 0.19;

/** Prima del seguro opcional sobre el valor de la mercaderia (parte del CIF). */
export const TASA_SEGURO = 0.01;

/**
 * Capacidad maxima por tipo de contenedor, confirmada por el cliente:
 *   - 20 pies: 23 toneladas
 *   - 40 pies (incluye 40HC y 40RF): 25 toneladas
 *
 * El calculo real usa la columna `tarifas_flete.capacidad_max_tn`; este mapa
 * es el respaldo y la referencia que se muestra en la interfaz.
 */
export const CAPACIDAD_POR_TIPO = Object.freeze({
  '20': 23,
  '40': 25,
  '40HC': 25,
  '40RF': 25,
});

/** Tipos de contenedor admitidos por la API y por la importacion de planillas. */
export const TIPOS_CONTENEDOR = Object.freeze(['20', '40', '40HC', '40RF']);

/**
 * Limite de carga por contenedor de 40 pies. Es el valor por defecto de la
 * columna `tarifas_flete.capacidad_max_tn`, por lo que el dato real usado
 * siempre se lee de la base y este valor solo actua como respaldo.
 */
export const MAX_TONELADAS_POR_CONTENEDOR = 25;

/** Tipo de contenedor usado por defecto en las simulaciones. */
export const TIPO_CONTENEDOR_DEFAULT = '40HC';

/**
 * Tipos de operacion comercial que maneja el cotizador.
 *
 * IMPORTACION: la carga entra al pais (China/Europa/America -> Chile, o
 * Chile -> Peru). EXPORTACION: la carga sale del pais (Chile -> destino
 * exterior). No es solo una etiqueta: las tarifas, los puertos disponibles y
 * la formula del total son distintos para cada operacion.
 */
export const TIPOS_OPERACION = Object.freeze(['IMPORTACION', 'EXPORTACION']);

/** Operacion usada cuando el cliente no informa ninguna. */
export const TIPO_OPERACION_DEFAULT = 'IMPORTACION';

/**
 * Capacidad maxima de un buque portacontenedores, en contenedores.
 *
 * Es una cota de la flota, no del calculo: sirve para dejar registro de que
 * un embarque completo cabe en un Buque. Con el tope de peso actual
 * (30.000 tn) el maximo son 1.305 contenedores de 25 tn, muy por debajo de
 * esta capacidad, asi que la nota es informativa.
 */
export const CAPACIDAD_BUQUE_20_PIES = 24_000;
export const CAPACIDAD_BUQUE_40_PIES = 12_000;

/** Tope de los costos opcionales (flete local y gastos en puerto). */
export const MONTO_MAXIMO_COSTO_ADICIONAL = 500_000_000;

/**
 * Dominio de correo permitido para el auto-registro.
 *
 * La aplicacion es de uso interno exclusivo: solo las cuentas del dominio
 * corporativo pueden solicitar una cuenta.
 */
export const DOMINIO_CORREO = 'cintac.cl';

/** Etiquetas legibles de los roles (evita repetir el switch en el codigo). */
export const ROLES = Object.freeze({
  ADMIN_COMEX: 'Jefatura Comex',
  ANALISTA: 'Analista Comex',
});

/** Etiquetas legibles de las regiones del catalogo de puertos. */
export const REGIONES = Object.freeze({
  CHINA: 'Asia - China',
  EUROPA: 'Europa',
  AMERICA: 'America',
  CHILE: 'Chile (destino)',
});

/** Limite superior de peso admitido, en kg. Frena cargas absurdas o injection. */
export const PESO_MAXIMO_KG = 30_000_000; // 30.000 tn

/** Rango admitido de dias de contingencia. */
export const DIAS_CONTINGENCIA_MAX = 90;

/** Divisor de conversion de toneladas a kilogramos. */
export const KG_POR_TONELADA = 1000;

/**
 * Redondeo monetario a 2 decimales.
 * Se usa en cada paso del desglose para que el total sea siempre
 * reproducible: sumar los valores mostrados da exactamente el total.
 *
 * @param {number} valor
 * @returns {number}
 */
export function redondearMoneda(valor) {
  return Math.round((valor + Number.EPSILON) * 100) / 100;
}

/**
 * Redondeo de pesos a 3 decimales, para no perder terreno con fracciones
 * de tonelada al dividir por la capacidad del contenedor.
 *
 * @param {number} valor
 * @returns {number}
 */
export function redondearPeso(valor) {
  return Math.round((valor + Number.EPSILON) * 1000) / 1000;
}