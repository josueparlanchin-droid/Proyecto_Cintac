/**
 * services/calculoService.js
 * -----------------------------------------------------------------
 * MOTOR DE CALCULO DEL COTIZADOR. Es la pieza central del proyecto.
 *
 * Reglas de negocio implementadas (todas configurables en constantes.js):
 *
 *   toneladas   = peso_kg / 1000
 *   contenedores= ceil(toneladas / capacidad_max_tn)      [minimo 1]
 *   flete       = contenedores x precio_usd_del_contenedor
 *   seguro      = valor_mercaderia_usd x 1%               [0 si no se informa]
 *   CIF         = valor_mercaderia_usd + flete + seguro
 *   impuesto    = CIF x 19%                               [informativo]
 *   costo_total = flete + valor_mercaderia_usd            [solo flete si no hay valor]
 *   transito    = dias_viaje_base + dias_contingencia
 *
 * El valor de la carga es OPCIONAL: si el usuario no lo conoce, el total es
 * el flete puro y el desglose de seguro, CIF e impuesto queda en cero. El
 * impuesto es informativo y NO se suma al total: el total que se cotiza es
 * flete + valor de la carga.
 *
 * TIPO DE OPERACION (importacion / exportacion): cambia el juego de tarifas
 * que aplica y la formula del total.
 *
 *   IMPORTACION:
 *     flete_local y gastos_puerto suman al total y al CIF
 *     costo_total = flete + valor_mercaderia + flete_local + gastos_puerto
 *     CIF         = mercaderia + flete + flete_local + gastos_puerto + seguro
 *
 *   EXPORTACION:
 *     el valor de la mercaderia es INFORMATIVO (es el valor de lo que se
 *     exporta, no un costo del exportador) y no hay seguro, CIF ni impuesto
 *     de importacion
 *     costo_total = flete + flete_local + gastos_puerto
 *
 * Flete local y gastos en puerto son OPCIONALES y valen 0 cuando no se
 * informan: a diferencia del valor de la mercaderia, aqui el cero es un dato
 * conocido (no hay costo local), no un dato faltante.
 *
 * La capacidad NO esta escrita aqui: se lee de la tarifa de la ruta
 * (columna capacidad_max_tn), con 23 tn para 20 pies y 25 tn para 40 pies
 * como valores de respaldo.
 *
 * Si el usuario no especifica `tipo_contenedor`, se evaluan todas las tarifas
 * de la ruta y se elige la de menor costo total de flete. El usuario puede
 * forzar un tipo desde las opciones avanzadas.
 */

import * as tarifaModel from '../models/tarifaModel.js';
import * as puertoModel from '../models/puertoModel.js';
import * as cotizacionModel from '../models/cotizacionModel.js';
import { ApiError } from '../utils/ApiError.js';
import {
  TASA_IMPUESTO_CIF,
  TASA_SEGURO,
  CAPACIDAD_POR_TIPO,
  CAPACIDAD_BUQUE_20_PIES,
  CAPACIDAD_BUQUE_40_PIES,
  MAX_TONELADAS_POR_CONTENEDOR,
  KG_POR_TONELADA,
  TIPO_OPERACION_DEFAULT,
  TIPOS_OPERACION,
  redondearMoneda,
  redondearPeso,
} from '../utils/constantes.js';

/**
 * Convierte kilogramos a toneladas con 3 decimales.
 *
 * @param {number} pesoKg
 * @returns {number} toneladas.
 */
export function convertirKgAToneladas(pesoKg) {
  return redondearPeso(pesoKg / KG_POR_TONELADA);
}

/**
 * Calcula cuantos contenedores requiere una carga.
 *
 * Se usa Math.ceil porque el limite es ESTRICTO: una carga de 25.001 tn
 * NO puede ir en un contenedor de 25 tn, necesita un segundo. Un
 * redondeo a la baja generaria una sobrecarga ilegal del contenedor.
 *
 * @param {number} toneladas
 * @param {number} capacidadMaxTn
 * @returns {number} cantidad de contenedores (siempre >= 1).
 */
export function calcularContenedores(toneladas, capacidadMaxTn) {
  return Math.max(Math.ceil(toneladas / capacidadMaxTn), 1);
}

/**
 * Evalua una tarifa concreta para una carga.
 *
 * La capacidad se toma de la tarifa y, si falta o viene en cero, del mapa de
 * respaldo por tipo. Los valores numericos se normalizan porque PostgreSQL
 * puede devolver las columnas NUMERIC como texto.
 *
 * @param {object} tarifa
 * @param {number} toneladas
 * @returns {{tarifa:object, capacidadMaxTn:number, precioContenedorUsd:number,
 *            cantidadContenedores:number, costoFleteUsd:number}}
 */
function evaluarTarifa(tarifa, toneladas) {
  const capacidadMaxTn =
    Number(tarifa.capacidad_max_tn) ||
    CAPACIDAD_POR_TIPO[tarifa.tipo_contenedor] ||
    MAX_TONELADAS_POR_CONTENEDOR;
  const precioContenedorUsd = Number(tarifa.precio_usd);
  const cantidadContenedores = calcularContenedores(toneladas, capacidadMaxTn);
  const costoFleteUsd = redondearMoneda(cantidadContenedores * precioContenedorUsd);

  return {
    tarifa,
    capacidadMaxTn,
    precioContenedorUsd,
    cantidadContenedores,
    costoFleteUsd,
  };
}

/**
 * Ordena las tarifas de una ruta por conveniencia para la carga.
 *
 * Criterio: menor flete total; si empatan, menos contenedores; luego mayor
 * capacidad (prefiere 40 pies); y finalmente el tipo como desempate estable.
 * La primera opcion es la que se usa en modo automatico.
 *
 * @param {object[]} tarifas
 * @param {number} toneladas
 * @returns {object[]}
 */
function ordenarTarifasPorCosto(tarifas, toneladas) {
  return tarifas
    .map((tarifa) => evaluarTarifa(tarifa, toneladas))
    .sort(
      (a, b) =>
        a.costoFleteUsd - b.costoFleteUsd ||
        a.cantidadContenedores - b.cantidadContenedores ||
        b.capacidadMaxTn - a.capacidadMaxTn ||
        a.tarifa.tipo_contenedor.localeCompare(b.tarifa.tipo_contenedor),
    );
}

/** Da forma a una opcion evaluada para exponerla en la API. */
function describirOpcion({ tarifa, capacidadMaxTn, precioContenedorUsd, cantidadContenedores, costoFleteUsd }) {
  return {
    tipo_contenedor: tarifa.tipo_contenedor,
    capacidad_max_tn: capacidadMaxTn,
    cantidad_contenedores: cantidadContenedores,
    precio_contenedor_usd: precioContenedorUsd,
    costo_flete_usd: costoFleteUsd,
  };
}

/**
 * Simula una cotizacion de importacion.
 *
 * @param {object} entrada - Ya validada por Zod en el middleware.
 * @param {number} entrada.peso_kg
 * @param {number} [entrada.valor_mercaderia_usd] - Opcional; si falta, el total es solo el flete.
 * @param {number} entrada.puerto_origen_id
 * @param {number} entrada.puerto_destino_id
 * @param {number} [entrada.dias_contingencia]
 * @param {string} [entrada.tipo_contenedor]
 * @param {number} [entrada.usuario_id] - Si se envia, ademas persiste la cotizacion.
 * @param {boolean} [entrada.guardar]
 * @returns {Promise<{simulacion:object, cotizacion:object|null}>}
 */
export async function simular(entrada) {
  const {
    peso_kg: pesoKg,
    valor_mercaderia_usd: valorMercaderiaEntrada = null,
    costo_flete_local: costoFleteLocalEntrada = 0,
    gastos_puerto: gastosPuertoEntrada = 0,
    puerto_origen_id: puertoOrigenId,
    puerto_destino_id: puertoDestinoId,
    dias_contingencia: diasContingencia = 0,
    tipo_contenedor: tipoContenedorSolicitado = null,
    tipo_operacion: tipoOperacionEntrada = null,
    usuario_id: usuarioId = null,
    guardar = false,
  } = entrada;

  // El valor de la carga es opcional: se normaliza a null cuando no viene.
  const valorMercaderiaUsd =
    valorMercaderiaEntrada === null || valorMercaderiaEntrada === undefined
      ? null
      : Number(valorMercaderiaEntrada);
  const hayValorCarga = valorMercaderiaUsd !== null && valorMercaderiaUsd > 0;

  // Los costos opcionales SI valen cero cuando no se informan: son un dato
  // conocido (no hay flete local, no hay gastos portuarios), no un dato
  // faltante como el valor de la mercaderia.
  const costoFleteLocalUsd = Math.max(Number(costoFleteLocalEntrada) || 0, 0);
  const gastosPuertoUsd = Math.max(Number(gastosPuertoEntrada) || 0, 0);

  // La operacion define el juego de tarifas que aplica y la formula del total.
  const tipoOperacion = TIPOS_OPERACION.includes(tipoOperacionEntrada)
    ? tipoOperacionEntrada
    : TIPO_OPERACION_DEFAULT;
  const esImportacion = tipoOperacion === 'IMPORTACION';

  // --- 1. Validar que los puertos existan ---
  const origen = await puertoModel.buscarPorId(puertoOrigenId);
  const destino = await puertoModel.buscarPorId(puertoDestinoId);

  if (!origen) throw ApiError.badRequest('El puerto de origen seleccionado no existe.', { codigo: 'PUERTO_ORIGEN_INVALIDO' });
  if (!destino) throw ApiError.badRequest('El puerto de destino seleccionado no existe.', { codigo: 'PUERTO_DESTINO_INVALIDO' });

  // La validez de la ruta la define la existencia de una tarifa, no la region
  // del puerto: hay rutas Chile -> Peru y China/Europa/America -> Chile.
  if (origen.id === destino.id) {
    throw ApiError.badRequest('El puerto de origen y destino no pueden ser iguales.', { codigo: 'RUTA_INVALIDA' });
  }

  // --- 2. Conversion de unidades ---
  const toneladas = convertirKgAToneladas(pesoKg);

  // --- 3. Obtener la tarifa: forzada o elegida por menor costo ---
  const tipoSolicitado = tipoContenedorSolicitado || null;
  const tipoContenedorAutomatico = !tipoSolicitado;

  let evaluacion;
  let opciones = [];

  if (tipoSolicitado) {
    const tarifa = await tarifaModel.buscarRuta(origen.id, destino.id, tipoSolicitado, tipoOperacion);

    if (!tarifa) {
      const etiquetaTipo = tipoSolicitado === '20' ? '20 pies' : '40 pies';
      throw ApiError.conflicto(
        `No existe tarifa vigente para ${etiquetaTipo} en la ruta ${origen.nombre} (${origen.pais_origen}) -> ` +
          `${destino.nombre} (${destino.pais_origen}) para ${tipoOperacion === 'EXPORTACION' ? 'exportacion' : 'importacion'}. ` +
          'Cargue la planilla de tarifas correspondiente.',
        { codigo: 'RUTA_SIN_TARIFA' },
      );
    }

    evaluacion = evaluarTarifa(tarifa, toneladas);
    opciones = [evaluacion];
  } else {
    const tarifas = await tarifaModel.listarPorRuta(origen.id, destino.id, tipoOperacion);
    opciones = ordenarTarifasPorCosto(tarifas, toneladas);
    evaluacion = opciones[0] ?? null;

    if (!evaluacion) {
      throw ApiError.conflicto(
        `No existe tarifa vigente para la ruta ${origen.nombre} (${origen.pais_origen}) -> ` +
          `${destino.nombre} (${destino.pais_origen}) para ${tipoOperacion === 'EXPORTACION' ? 'exportacion' : 'importacion'}. ` +
          'Cargue la planilla de tarifas correspondiente.',
        { codigo: 'RUTA_SIN_TARIFA' },
      );
    }
  }

  const {
    tarifa,
    capacidadMaxTn,
    precioContenedorUsd,
    cantidadContenedores,
    costoFleteUsd,
  } = evaluacion;
  const tipoContenedor = tarifa.tipo_contenedor;

  // --- 4. Desglose financiero ---
  //
  // IMPORTACION: el costo total es flete + valor de la carga + flete local +
  // gastos en puerto. El CIF (base imponible) incluye el flete maritimo, los
  // costos locales y portuarios y el seguro; el impuesto del 19 % es
  // informativo y NO se suma al total.
  //
  // EXPORTACION: el exportador paga el flete y los costos locales y
  // portuarios. El valor de la merchaderia es el valor de lo que se exporta
  // (informativo, no es un costo del exportador) y no hay CIF, seguro ni
  // impuesto de importacion.
  const valorAseguradoUsd = hayValorCarga ? valorMercaderiaUsd : 0;
  const seguroUsd = esImportacion && hayValorCarga ? redondearMoneda(valorAseguradoUsd * TASA_SEGURO) : 0;
  const valorCifUsd =
    esImportacion && hayValorCarga
      ? redondearMoneda(valorAseguradoUsd + costoFleteUsd + costoFleteLocalUsd + gastosPuertoUsd + seguroUsd)
      : 0;
  const impuesto19CifUsd =
    esImportacion && hayValorCarga ? redondearMoneda(valorCifUsd * TASA_IMPUESTO_CIF) : 0;

  // El total cotizado NO incluye el impuesto: se muestra en el desglose
  // como dato informative.
  const costoTotalUsd = esImportacion
    ? redondearMoneda(costoFleteUsd + valorAseguradoUsd + costoFleteLocalUsd + gastosPuertoUsd)
    : redondearMoneda(costoFleteUsd + costoFleteLocalUsd + gastosPuertoUsd);

  // --- 5. Dias de transito ---
  const diasTransito = tarifa.dias_viaje_base + diasContingencia;

  const simulacion = {
    // --- Datos de la carga ---
    peso_kg: pesoKg,
    toneladas,
    cantidad_contenedores: cantidadContenedores,
    tipo_contenedor: tipoContenedor,
    tipo_contenedor_automatico: tipoContenedorAutomatico,
    opciones_contenedor: opciones.map(describirOpcion),
    capacidad_max_tn: capacidadMaxTn,
    /** Tipo de operacion comercial: IMPORTACION o EXPORTACION. */
    tipo_operacion: tipoOperacion,
    /** Porcentaje de ocupacion del ultimo contenedor (util para la UI). */
    ocupacion_ultimo_contenedor_pct: redondearPeso(
      ((toneladas - (cantidadContenedores - 1) * capacidadMaxTn) / capacidadMaxTn) * 100,
    ),

    // --- Ruta ---
    puerto_origen: {
      id: origen.id,
      nombre: origen.nombre,
      pais: origen.pais_origen,
      region: origen.region,
      codigo: origen.codigo,
    },
    puerto_destino: {
      id: destino.id,
      nombre: destino.nombre,
      pais: destino.pais_origen,
      region: destino.region,
      codigo: destino.codigo,
    },
    ruta: `${origen.nombre}, ${origen.pais_origen} -> ${destino.nombre}, ${destino.pais_origen}`,

    // --- Desglose financiero ---
    valor_mercaderia_usd: hayValorCarga ? redondearMoneda(valorMercaderiaUsd) : null,
    tiene_valor_carga: hayValorCarga,
    precio_contenedor_usd: precioContenedorUsd,
    costo_flete_usd: costoFleteUsd,
    /** Costos opcionales informados por el usuario (0 si no se informan). */
    costo_flete_local: redondearMoneda(costoFleteLocalUsd),
    gastos_puerto: redondearMoneda(gastosPuertoUsd),
    seguro_usd: seguroUsd,
    valor_cif_usd: valorCifUsd,
    impuesto_19_cif_usd: impuesto19CifUsd,
    costo_total_usd: costoTotalUsd,

    // --- Tiempo ---
    dias_viaje_base: tarifa.dias_viaje_base,
    dias_contingencia: diasContingencia,
    dias_transito: diasTransito,

    /** Base de calculo: se imprime tal cual en el informe PDF. */
    parametros: {
      tasa_impuesto_cif: TASA_IMPUESTO_CIF,
      tasa_seguro: TASA_SEGURO,
      limite_toneladas_por_contenedor: capacidadMaxTn,
      tipo_contenedor: tipoContenedor,
      tipo_operacion: tipoOperacion,
      /** Capacidad maxima de buque, para la nota tecnica de la interfaz. */
      capacidad_buque_20_pies: CAPACIDAD_BUQUE_20_PIES,
      capacidad_buque_40_pies: CAPACIDAD_BUQUE_40_PIES,
    },
  };

  // --- 6. Persistencia opcional ---
  let cotizacion = null;
  if (guardar && usuarioId !== null) {
    const id = await cotizacionModel.crear({
      usuario_id: usuarioId,
      peso_kg: pesoKg,
      toneladas,
      cantidad_contenedores: cantidadContenedores,
      puerto_origen_id: origen.id,
      puerto_destino_id: destino.id,
      tipo_contenedor: tipoContenedor,
      dias_viaje_base: tarifa.dias_viaje_base,
      valor_mercaderia_usd: hayValorCarga ? redondearMoneda(valorMercaderiaUsd) : null,
      capacidad_max_tn: capacidadMaxTn,
      precio_contenedor_usd: precioContenedorUsd,
      dias_contingencia: diasContingencia,
      costo_flete_usd: costoFleteUsd,
      seguro_usd: seguroUsd,
      valor_cif_usd: valorCifUsd,
      impuesto_19_cif_usd: impuesto19CifUsd,
      costo_total_usd: costoTotalUsd,
      dias_transito: diasTransito,
      // Las columnas nuevas van al final de la lista: los marcadores
      // posicionales del INSERT son fragiles y no se renumeran.
      tipo_operacion: tipoOperacion,
      costo_flete_local: redondearMoneda(costoFleteLocalUsd),
      gastos_puerto: redondearMoneda(gastosPuertoUsd),
    });

    cotizacion = await cotizacionModel.buscarPorId(id);
  }

  return { simulacion, cotizacion };
}