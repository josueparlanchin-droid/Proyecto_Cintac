/**
 * pages/Cotizador.jsx
 * -----------------------------------------------------------------
 * Formulario de cotizacion de importacion y panel de resultados.
 *
 * El calculo NO se hace en el navegador: el frontend convierte kg a tn
 * solo para dar feedback inmediato mientras se escribe, y el resultado
 * oficial (contenedores, flete, impuesto, transito) siempre lo calcula y
 * devuelve el backend. Es la regla clave del proyecto: la interfaz Anticipa,
 * el servidor decide.
 */

import { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { Alerta, Campo, Cargador, Stat } from '../components/Comunes';
import PanelResultados from '../components/PanelResultados';
import {
  formatearPeso,
  formatearReferencia,
  formatearToneladas,
  REGIONES,
  claseRegion,
} from '../utils/formato';
import { generarInformePDF } from '../utils/pdf';

/**
 * Capacidad por tipo de contenedor. Solo para feedback visual; el backend
 * usa el valor real de la tarifa (`capacidad_max_tn`).
 */
const CAPACIDAD_POR_TIPO = { '20': 23, '40': 25, '40HC': 25, '40RF': 25 };

/**
 * Convierte a numero admitiendo coma o punto como separador decimal.
 *
 * El usuario escribe "18000", "1.250,75" o "1250.75"; se eliminan los
 * separadores de miles antes de interpretar el decimal, para no rechazar
 * la escritura natural en un formulario chileno.
 *
 * @param {string|number} texto
 * @returns {number} NaN si no es convertible.
 */
function aNumero(texto) {
  if (typeof texto === 'number') return texto;
  if (typeof texto !== 'string' || texto.trim() === '') return Number.NaN;

  return Number(texto.replace(/\./g, '').replace(',', '.').trim());
}

export default function Cotizador() {
  const { usuario } = useAuth();

  // --- Catalogo de puertos ---
  const [puertos, setPuertos] = useState(null);
  const [cargandoPuertos, setCargandoPuertos] = useState(true);
  const [errorPuertos, setErrorPuertos] = useState(null);

  // --- Formulario ---
  const [pesoKg, setPesoKg] = useState('18000');
  const [valorMercaderia, setValorMercaderia] = useState('');
  const [costoFleteLocal, setCostoFleteLocal] = useState('');
  const [gastosPuerto, setGastosPuerto] = useState('');
  const [origenId, setOrigenId] = useState('');
  const [destinoId, setDestinoId] = useState('');
  const [tipoContenedor, setTipoContenedor] = useState('auto');
  const [tipoOperacion, setTipoOperacion] = useState('IMPORTACION');
  const [contingencia, setContingencia] = useState(0);
  const [guardar, setGuardar] = useState(true);

  // --- Resultado / errores ---
  const [resultado, setResultado] = useState(null);
  const [error, setError] = useState(null);
  const [calculando, setCalculando] = useState(false);
  const [exito, setExito] = useState(null);

  // ==================================================================
  // Carga del catalogo de puertos
  //
  // El catalogo depende del tipo de operacion: en una importacion se ofrecen
  // los puertos de entrada (China/Europa/America) y los de destino nacional;
  // en una exportacion, los puertos de salida Effective y los destinos
  // exteriores. El backend ya devuelve solo los que tienen tarifa de esa
  // operacion, asi que la lista nunca ofrece una ruta sin precio.
  // ==================================================================
  useEffect(() => {
    let vigente = true;

    async function cargar() {
      try {
        const { datos } = await api.puertos(tipoOperacion);
        if (!vigente) return;

        setPuertos(datos);

        // Se preselecciona la primera ruta disponible del caso de uso mas
        // frecuente: importacion -> China a Chile; exportacion -> Chile al
        // primer destino exterior. El destino tambien puede ser Callao
        // (Peru), por eso en importacion se busca Chile.
        const esImportacion = tipoOperacion === 'IMPORTACION';
        const primerOrigen = esImportacion
          ? datos.origenPorRegion?.CHINA?.[0] ?? datos.origen[0]
          : datos.origen.find((p) => p.region === 'CHILE') ?? datos.origen[0];
        const primerDestino = esImportacion
          ? datos.destino.find((p) => p.region === 'CHILE') ?? datos.destino[0]
          : datos.destino.find((p) => p.region !== 'CHILE') ?? datos.destino[0];

        if (primerOrigen) setOrigenId(String(primerOrigen.id));
        if (primerDestino) setDestinoId(String(primerDestino.id));
      } catch (fallo) {
        if (vigente) setErrorPuertos(fallo.message);
      } finally {
        if (vigente) setCargandoPuertos(false);
      }
    }

    cargar();
    return () => {
      vigente = false;
    };
  }, [tipoOperacion]);

  // ==================================================================
  // Conversion en vivo kg -> tn (feedback inmediato, no es el resultado final)
  // ==================================================================
  const esAutomatico = tipoContenedor === 'auto';
  // En modo automatico se usa 25 tn solo para la estimacion en vivo; el tipo
  // definitivo lo elige el backend comparando las tarifas de la ruta.
  const capacidadTn = esAutomatico ? 25 : CAPACIDAD_POR_TIPO[tipoContenedor] ?? 25;

  const conversiones = useMemo(() => {
    const kg = aNumero(pesoKg);

    if (!Number.isFinite(kg) || kg <= 0) {
      return { valido: false, toneladas: 0, contenedorEstimado: 0, ocupacion: 0 };
    }

    const toneladas = kg / 1000;
    const contenedorEstimado = Math.max(Math.ceil(toneladas / capacidadTn), 1);

    // Porcentaje de ocupacion del ULTIMO contenedor: lo que ocupa
    // la carga mas alla de los contenedores completos.
    const tonsEnUltimo = toneladas - (contenedorEstimado - 1) * capacidadTn;

    return {
      valido: true,
      toneladas,
      contenedorEstimado,
      ocupacion: Math.min(Math.max((tonsEnUltimo / capacidadTn) * 100, 0), 100),
    };
  }, [pesoKg, capacidadTn]);

  // El valor de la carga es opcional: vacio = no informado.
  const valorMercaderiaNumero = aNumero(valorMercaderia);
  const valorInformado = Number.isFinite(valorMercaderiaNumero) && valorMercaderiaNumero > 0;
  const valorInvalido = valorMercaderia.trim() !== '' && !valorInformado;

  // Flete local y gastos en puerto son opcionales: si se dejan vacios valen
  // cero. A diferencia del valor de la mercaderia, el cero es un dato
  // conocido (no hay costo local), no un dato faltante.
  const fleteLocalNumero = aNumero(costoFleteLocal);
  const fleteLocalInformado = Number.isFinite(fleteLocalNumero) && fleteLocalNumero >= 0;
  const fleteLocalInvalido = costoFleteLocal.trim() !== '' && !fleteLocalInformado;

  const gastosPuertoNumero = aNumero(gastosPuerto);
  const gastosPuertoInformado = Number.isFinite(gastosPuertoNumero) && gastosPuertoNumero >= 0;
  const gastosPuertoInvalido = gastosPuerto.trim() !== '' && !gastosPuertoInformado;

  const esImportacion = tipoOperacion === 'IMPORTACION';

  const formularioValido =
    conversiones.valido &&
    !valorInvalido &&
    !fleteLocalInvalido &&
    !gastosPuertoInvalido &&
    Boolean(origenId) &&
    Boolean(destinoId);

  // ==================================================================
  // Envio del calculo
  // ==================================================================
  async function calcular(evento) {
    evento.preventDefault();

    setError(null);
    setExito(null);
    setResultado(null);
    setCalculando(true);

    try {
      const cuerpo = {
        peso_kg: aNumero(pesoKg),
        puerto_origen_id: Number(origenId),
        puerto_destino_id: Number(destinoId),
        dias_contingencia: Number(contingencia),
        guardar,
        tipo_operacion: tipoOperacion,
      };

      // Sin tipo, el backend compara las tarifas de la ruta y elige el menor flete.
      if (!esAutomatico) cuerpo.tipo_contenedor = tipoContenedor;
      if (valorInformado) cuerpo.valor_mercaderia_usd = valorMercaderiaNumero;

      // Los costos opcionales solo viajan cuando se informan: el backend los
      // normaliza a cero si no llegan.
      if (fleteLocalInformado) cuerpo.costo_flete_local = fleteLocalNumero;
      if (gastosPuertoInformado) cuerpo.gastos_puerto = gastosPuertoNumero;

      const { datos } = await api.calcular(cuerpo);

      setResultado(datos);

      if (datos.registrada) {
        setExito(`Cotizacion ${formatearReferencia(datos.cotizacion_id)} registrada en el historial.`);
      }
    } catch (fallo) {
      setError({ mensaje: fallo.message, detalle: fallo.detalle });
    } finally {
      setCalculando(false);
    }
  }

  /** Descarga el informe PDF de la simulacion recien realizada. */
  function exportarPDF() {
    if (!resultado) return;
    try {
      generarInformePDF(resultado, usuario);
      setExito('Informe PDF generado correctamente.');
    } catch (fallo) {
      setError({ mensaje: `No se pudo generar el PDF: ${fallo.message}` });
    }
  }

  // ==================================================================
  if (cargandoPuertos) {
    return (
      <div className="pagina">
        <Cargador texto="Cargando catalogo de puertos..." />
      </div>
    );
  }

  return (
    <div className="pagina">
      <div className="pagina__encabezado">
        <div>
          <h1 className="pagina__titulo">
            Cotizacion de {esImportacion ? 'Importacion' : 'Exportacion'}
          </h1>
          <p className="pagina__descripcion">
            Simule el costo y los plazos de una {esImportacion ? 'importacion' : 'exportacion'}. El sistema elige
            automaticamente el contenedor de menor costo segun el peso y las tarifas
            de la ruta. En Opciones avanzadas puede forzar{' '}
            <strong>20 pies (23 tn)</strong> o <strong>40 pies (25 tn)</strong>.
          </p>
        </div>
      </div>

      {errorPuertos && (
        <Alerta tipo="error" titulo="No se pudo cargar el catalogo de puertos">
          {errorPuertos}
        </Alerta>
      )}

      {error && (
        <Alerta tipo="error" titulo="No fue posible calcular la cotizacion" detalle={error.detalle} onCerrar={() => setError(null)}>
          {error.mensaje}
        </Alerta>
      )}

      {exito && (
        <Alerta tipo="exito" onCerrar={() => setExito(null)}>{exito}</Alerta>
      )}

      <div className="rejilla">
        {/* ================= FORMULARIO ================= */}
        <form className="tarjeta" onSubmit={calcular} noValidate>
          <div className="tarjeta__encabezado">
            <h2 className="tarjeta__titulo">Datos de la operacion</h2>
            <span className="insignia insignia--neutro">{usuario?.rol === 'ADMIN_COMEX' ? 'Jefatura' : 'Analista'}</span>
          </div>

          <div className="tarjeta__cuerpo">
            {/* --- Tipo de operacion: define tarifas, puertos y formula --- */}
            <Campo
              etiqueta="Tipo de operacion"
              htmlFor="tipoOperacion"
              requerido
              ayuda={
                esImportacion
                  ? 'Importacion: la carga entra al pais. El total suma el valor de la mercaderia.'
                  : 'Exportacion: la carga sale del pais. El valor de la mercaderia es informativo y no suma al total.'
              }
            >
              <select
                id="tipoOperacion"
                name="tipoOperacion"
                className="control"
                value={tipoOperacion}
                onChange={(e) => {
                  setTipoOperacion(e.target.value);
                  setResultado(null);
                }}
              >
                <option value="IMPORTACION">Importacion</option>
                <option value="EXPORTACION">Exportacion</option>
              </select>
            </Campo>

            {/* --- Peso con conversion en vivo --- */}
            <Campo
              etiqueta="Peso de la carga"
              htmlFor="peso"
              requerido
              sufijo="kg"
              ayuda="Ingrese el peso en kilogramos. La conversion a toneladas se muestra al instante."
            >
              <input
                id="peso"
                name="peso"
                type="text"
                inputMode="decimal"
                className="control"
                value={pesoKg}
                onChange={(e) => setPesoKg(e.target.value)}
                placeholder="Ej. 18.000"
                autoComplete="off"
              />
            </Campo>

            {conversiones.valido && (
              <div style={{ marginTop: 'calc(var(--esp-5) * -1)', marginBottom: 'var(--esp-5)' }}>
                <div className="conversion">
                  <span>Equivale a</span>
                  <span className="conversion__valor">
                    {formatearToneladas(conversiones.toneladas)} tn
                  </span>
                </div>
                <div className="campo__ayuda" style={{ marginTop: '0.35rem', textAlign: 'center' }}>
                  {conversiones.contenedorEstimado} contenedor
                  {conversiones.contenedorEstimado === 1 ? '' : 'es'}
                  {esAutomatico
                    ? ` estimado${conversiones.contenedorEstimado === 1 ? '' : 's'}; el tipo se elige al calcular.`
                    : ` de ${capacidadTn} tn`}
                </div>
              </div>
            )}

            {/* --- Valor de la mercancia (opcional) --- */}
            <Campo
              etiqueta="Valor de la mercaderia (FOB, opcional)"
              htmlFor="valor"
              sufijo="USD"
              ayuda={
                valorInvalido
                  ? 'Ingrese un monto mayor que cero o deje el campo vacio.'
                  : esImportacion
                    ? 'Opcional. Si lo conoce, el total sera el flete mas este valor. Si lo deja vacio, el total sera solo el flete.'
                    : 'Opcional e informativo: es el valor de lo que se exporta, no un costo del exportador, asi que no suma al total.'
              }
            >
              <input
                id="valor"
                name="valor"
                type="text"
                inputMode="decimal"
                className="control"
                value={valorMercaderia}
                onChange={(e) => setValorMercaderia(e.target.value)}
                placeholder="Ej. 65.000 (opcional)"
                autoComplete="off"
              />
            </Campo>

            {/* --- Costos opcionales: flete local y gastos en puerto --- */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--esp-3)' }}>
              <Campo
                etiqueta="Flete local (opcional)"
                htmlFor="fleteLocal"
                sufijo="USD"
                ayuda={
                  fleteLocalInvalido
                    ? 'Ingrese un monto valido.'
                    : 'Traslado inland hasta el puerto. Vacio = 0.'
                }
              >
                <input
                  id="fleteLocal"
                  name="fleteLocal"
                  type="text"
                  inputMode="decimal"
                  className="control"
                  value={costoFleteLocal}
                  onChange={(e) => setCostoFleteLocal(e.target.value)}
                  placeholder="Ej. 800 (opcional)"
                  autoComplete="off"
                />
              </Campo>

              <Campo
                etiqueta="Gastos en puerto (opcional)"
                htmlFor="gastosPuerto"
                sufijo="USD"
                ayuda={
                  gastosPuertoInvalido
                    ? 'Ingrese un monto valido.'
                    : 'Handling y gastos portuarios. Vacio = 0.'
                }
              >
                <input
                  id="gastosPuerto"
                  name="gastosPuerto"
                  type="text"
                  inputMode="decimal"
                  className="control"
                  value={gastosPuerto}
                  onChange={(e) => setGastosPuerto(e.target.value)}
                  placeholder="Ej. 350 (opcional)"
                  autoComplete="off"
                />
              </Campo>
            </div>

            {/* --- Puerto de origen --- */}
            <Campo etiqueta="Puerto de origen" htmlFor="origen" requerido>
              <select
                id="origen"
                name="origen"
                className="control"
                value={origenId}
                onChange={(e) => {
                  setOrigenId(e.target.value);
                  setResultado(null);
                }}
              >
                <option value="">Seleccione un puerto...</option>

                {puertos?.origenPorRegion &&
                  Object.entries(puertos.origenPorRegion).map(([region, lista]) => (
                    <optgroup key={region} label={REGIONES[region] ?? region}>
                      {lista.map((puerto) => (
                        <option key={puerto.id} value={puerto.id}>
                          {puerto.nombre} - {puerto.pais_origen}
                        </option>
                      ))}
                    </optgroup>
                  ))}
              </select>
            </Campo>

            {/* --- Puerto de destino --- */}
            <Campo etiqueta="Puerto de destino" htmlFor="destino" requerido>
              <select
                id="destino"
                name="destino"
                className="control"
                value={destinoId}
                onChange={(e) => {
                  setDestinoId(e.target.value);
                  setResultado(null);
                }}
              >
                <option value="">Seleccione un puerto...</option>

                {puertos?.destino.map((puerto) => (
                  <option key={puerto.id} value={puerto.id}>
                    {puerto.nombre} - {puerto.pais_origen}
                  </option>
                ))}
              </select>
            </Campo>

            {/* --- Opciones avanzadas: no son datos obligatorios del pedido --- */}
            <details style={{ marginTop: 'var(--esp-2)' }}>
              <summary
                style={{
                  cursor: 'pointer',
                  fontWeight: 600,
                  fontSize: 'var(--texto-sm)',
                  color: 'var(--terracota)',
                }}
              >
                Opciones avanzadas
              </summary>

              <div style={{ marginTop: 'var(--esp-4)', display: 'grid', gap: 'var(--esp-5)' }}>
                <Campo
                  etiqueta="Tipo de contenedor"
                  htmlFor="tipo"
                  ayuda="Automatico compara las tarifas disponibles de 20 y 40 pies y usa el menor flete total. Si solo existe una tarifa, utiliza esa opcion. Tambien puede forzar 20 o 40 pies."
                >
                  <select
                    id="tipo"
                    name="tipo"
                    className="control"
                    value={tipoContenedor}
                    onChange={(e) => {
                      setTipoContenedor(e.target.value);
                      setResultado(null);
                    }}
                  >
                    <option value="auto">Automatico (menor costo)</option>
                    <option value="40HC">40 pies (25 tn)</option>
                    <option value="20">20 pies (23 tn)</option>
                  </select>
                </Campo>

                {/* --- Nota tecnica: limites de contenedor y de buque --- */}
                <div className="nota-tecnica">
                  <strong>Limites tecnicos</strong>
                  <ul>
                    <li>Contenedor de 20 pies: hasta <strong>23 tn</strong>.</li>
                    <li>Contenedor de 40 pies (40, 40HC, 40RF): hasta <strong>25 tn</strong>.</li>
                    <li>Capacidad maxima de buque: <strong>24.000 contenedores de 20 pies</strong> o <strong>12.000 de 40 pies</strong> (TEU).</li>
                  </ul>
                  <p className="nota-tecnica__pie">
                    El calculo por peso no cambia con estos limites: el numero de contenedores
                    sale de dividir el peso entre la capacidad del contenedor.
                  </p>
                </div>

                <Campo
                  etiqueta="Dias de contingencia"
                  htmlFor="contingencia"
                  ayuda="Margen por imponderables: tifones, cierre de puertos, demoras en aduana."
                >
                  <input
                    id="contingencia"
                    name="contingencia"
                    type="range"
                    min="0"
                    max="45"
                    step="1"
                    value={contingencia}
                    onChange={(e) => setContingencia(Number(e.target.value))}
                    className="deslizador"
                  />

                  <div className="deslizador-escala">
                    <span>0 dias</span>
                    <strong style={{ color: 'var(--terracota)' }}>+{contingencia} dias</strong>
                    <span>45 dias</span>
                  </div>
                </Campo>

                <div className="campo">
                  <label
                    style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', cursor: 'pointer', fontSize: 'var(--texto-sm)' }}
                  >
                    <input
                      type="checkbox"
                      checked={guardar}
                      onChange={(e) => setGuardar(e.target.checked)}
                      style={{ width: '1.05rem', height: '1.05rem', accentColor: 'var(--terracota)', cursor: 'pointer' }}
                    />
                    Guardar esta simulacion en el historial
                  </label>
                </div>
              </div>
            </details>
          </div>

          <div className="tarjeta__pie">
            <button type="submit" className="boton boton--principal boton--bloque boton--grande" disabled={!formularioValido || calculando}>
              {calculando ? <span className="boton__spinner" /> : 'Calcular cotizacion'}
            </button>

            {!formularioValido && (
              <p className="campo__ayuda" style={{ textAlign: 'center', marginTop: 'var(--esp-2)' }}>
                Complete el peso y ambos puertos para continuar. El valor de la carga, el flete local
                y los gastos en puerto son opcionales.
              </p>
            )}
          </div>
        </form>

        {/* ================= RESULTADOS ================= */}
        <PanelResultados
          resultado={resultado}
          calculando={calculando}
          contingencia={Number(contingencia)}
          onExportar={exportarPDF}
        />
      </div>
    </div>
  );
}