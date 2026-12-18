import { useEffect, useMemo, useRef, useState } from 'react';
import logoUrl from '../assets/isologo-horizontal-azul.png';
import { CONTRATO_VMOS } from './lib/contrato.js';
import { periodoDeCierre, diasDelMes, tramosCalculo } from './lib/certificacion.js';
import { ventanasDelPeriodo, estadoVentana, evaluarVentana, factorAjuste } from './lib/ajuste.js';
import { rangoDias, parse, sumarDias, esHabil } from './lib/fechas.js';
import { supabase } from './lib/supabase.js';
import { armarProforma, comprimirTramos, expandirTramos } from './proforma/armar.js';
import { renderProforma } from './proforma/plantilla.js';
import { carpetaProforma, archivoProforma } from './proforma/pdf.js';
import * as db from './datos.js';
import { RUBROS, resumenGastos, gastosPorMes, montoArs, etiquetaGasto } from './lib/operacion.js';
import { semestresContrato, cumplimiento, fraccionSemestre, bonoSemestre } from './lib/desempeno.js';
import { completarEscenario } from './lib/resultado.js';
import { ingresoArs, costoArs, upsellingPorMes } from './lib/upselling.js';
import { RUBROS_VEHICULO, mesesAmortizacion, cuotaAmortizacionUsd, amortizacionMesUsd } from './lib/vehiculo.js';
import { RUBROS_ADMIN, presupuestoMensualUsd, presupuestoRubroUsd, resumenAdmin, adminPorMes, copiarAlMes } from './lib/administracion.js';
import { costoMensualUsd, cronogramaCuotas, primaAnualUsd } from './lib/seguros.js';
import { periodosContrato, periodosSueldos, calcularPnl, costoCapitanesMes, participacionPorAnio, mesesEquivalentes, totalesPnl } from './lib/pnl.js';
import { cobranza, cobrosEsperados, CATEGORIAS_COSTO, porAnio, acumulado, margen } from './lib/dashboard.js';

const MENSUALES = CONTRATO_VMOS.items.filter((i) => i.tipo === 'mensual');
const DOW = ['D', 'L', 'M', 'M', 'J', 'V', 'S'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const ars = new Intl.NumberFormat('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 4 });
const hora = new Intl.DateTimeFormat('es-AR', { dateStyle: 'short', timeStyle: 'short' });
const pesos = (x) => `$ ${ars.format(x)}`;
const fecha = (iso) => iso.split('-').reverse().join('/');
const lineas = (texto) => texto.split('\n').map((s) => s.trim()).filter(Boolean);

const proximoHabil = (iso) => (esHabil(iso) ? iso : proximoHabil(sumarDias(iso, 1)));

// El JSON de archivo usa tramos (igual que certificaciones/*.json); la app trabaja por día.
function aArchivo(carga, feriados) {
  const { nombre, desde, hasta, numero, fechaProforma, fechaFactura, factores, reembolsables, observaciones } = carga;
  const tramos = Object.fromEntries(
    Object.entries(factores).map(([c, f]) => [c, comprimirTramos(f, { desde, hasta })]).filter(([, t]) => t.length),
  );
  return {
    nombre, desde, hasta, numero, fechaProforma, ...(fechaFactura ? { fechaFactura } : {}),
    tramos, reembolsables, feriados, observaciones: lineas(observaciones),
  };
}
function desdeArchivo(json, actual) {
  const periodo = json.desde ? { desde: json.desde, hasta: json.hasta } : json.cierre ? periodoDeCierre(json.cierre) : actual;
  return {
    ...actual,
    nombre: json.nombre ?? actual.nombre,
    desde: periodo.desde,
    hasta: periodo.hasta,
    numero: json.numero ?? actual.numero,
    fechaProforma: json.fechaProforma ?? json.fechaEmision ?? actual.fechaProforma,
    fechaFactura: json.fechaFactura ?? '',
    reembolsables: json.reembolsables ?? actual.reembolsables,
    factores: Object.fromEntries(Object.entries(json.tramos ?? {}).map(([c, t]) => [c, expandirTramos(t)])),
    observaciones: (json.observaciones ?? []).join('\n'),
  };
}

export default function App() {
  const [sesion, setSesion] = useState(undefined);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSesion(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSesion(s));
    return () => data.subscription.unsubscribe();
  }, []);

  return (
    <div className="app">
      <header className="barra">
        <img src={logoUrl} alt="TERRAMARE" />
        <div className="barra-titulo">
          <div className="overline">Loading Masters</div>
          <div className="barra-sub">Certificación de servicios · {CONTRATO_VMOS.cliente}</div>
        </div>
        <a className="volver-portal" href="https://integra.home.terra-mare.com.ar" title="Volver al portal de Terra Mare">← Portal Terra Mare</a>
        {sesion && (
          <div className="usuario">
            <span className="usuario-mail" title={sesion.user.email}>{sesion.user.email}</span>
            <button className="terciario" onClick={() => supabase.auth.signOut()}>Salir</button>
          </div>
        )}
      </header>
      {sesion === undefined ? null : sesion ? <Certificacion /> : <Ingreso />}
    </div>
  );
}

function Ingreso() {
  const [modo, setModo] = useState('entrar');
  const [email, setEmail] = useState('');
  const [clave, setClave] = useState('');
  const [aviso, setAviso] = useState(null);
  const [enviando, setEnviando] = useState(false);

  async function enviar(e) {
    e.preventDefault();
    setAviso(null);
    setEnviando(true);
    const r = modo === 'entrar'
      ? await supabase.auth.signInWithPassword({ email, password: clave })
      : await supabase.auth.signUp({ email, password: clave, options: { emailRedirectTo: window.location.origin } });
    setEnviando(false);
    if (r.error) {
      setAviso({ error: true, texto: r.error.message === 'Invalid login credentials' ? 'Email o contraseña incorrectos.' : r.error.message });
    } else if (modo === 'crear') {
      setAviso({ texto: `Te enviamos un email a ${email} para confirmar la cuenta. Después ingresá desde acá.` });
      setModo('entrar');
    }
  }

  return (
    <main className="ingreso">
      <h1>{modo === 'entrar' ? 'Ingresar.' : 'Crear cuenta.'}</h1>
      <div className="filete" />
      <form onSubmit={enviar}>
        <label>Email<input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label>Contraseña{modo === 'crear' && ' (mínimo 10 caracteres)'}
          <input type="password" autoComplete={modo === 'entrar' ? 'current-password' : 'new-password'} required
            minLength={modo === 'crear' ? 10 : undefined} value={clave} onChange={(e) => setClave(e.target.value)} />
        </label>
        <button disabled={enviando}>{modo === 'entrar' ? 'Ingresar' : 'Crear cuenta'}</button>
      </form>
      {aviso && <p className={aviso.error ? 'aviso error' : 'aviso'}>{aviso.texto}</p>}
      <button className="terciario" onClick={() => { setModo(modo === 'entrar' ? 'crear' : 'entrar'); setAviso(null); }}>
        {modo === 'entrar' ? 'No tengo cuenta: crear una' : 'Ya tengo cuenta: ingresar'}
      </button>
    </main>
  );
}

function Certificacion() {
  const [vista, setVista] = useState('inicio');
  const [rol, setRol] = useState(undefined);

  // 'editor' ve y carga todo; 'lector' (acceso de solo lectura) ve el análisis; sin rol, no entra.
  useEffect(() => {
    supabase.rpc('rol_usuario').then(({ data }) => setRol(data ?? null), () => setRol(null));
  }, []);

  if (rol === undefined) return null;
  if (rol === null) {
    return (
      <main className="ingreso">
        <h1>Sin acceso.</h1>
        <div className="filete" />
        <p className="aviso">Tu cuenta todavía no tiene permiso para ver Loading Masters. Pedile acceso a Terra Mare y volvé a ingresar.</p>
      </main>
    );
  }
  const soloLectura = rol === 'lector';
  if (vista === 'inicio' || (soloLectura && !ANALISIS.some((m) => m.id === vista))) {
    return <Inicio onAbrir={setVista} soloLectura={soloLectura} />;
  }
  const titulo = [...ANALISIS, ...MODULOS].find((m) => m.id === vista)?.nombre;
  return (
    <>
      <div className="barra-volver">
        <button type="button" className="terciario" onClick={() => setVista('inicio')}>← Volver al menú principal</button>
        <span className="barra-volver-titulo">{titulo}</span>
      </div>
      {vista === 'facturaciones' && <Facturaciones />}
      {vista === 'formula' && <main><SeguimientoFormula /></main>}
      {vista === 'resultado' && <Resultado />}
      {vista === 'sueldos' && <Sueldos />}
      {vista === 'desempeno' && <Desempeno />}
      {vista === 'operacion' && <Operacion />}
      {vista === 'seguros' && <Seguros />}
      {vista === 'administracion' && <Administracion />}
      {vista === 'vehiculo' && <Vehiculo />}
      {vista === 'upselling' && <Upselling />}
      {vista === 'xubio' && <Xubio />}
      {vista === 'dashboards' && <Dashboards />}
    </>
  );
}

// Todo lo que necesita el contrato mes a mes: períodos, facturaciones, capitanes, supuestos y dólar.
function useContrato() {
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);

  useEffect(() => {
    Promise.all([
      db.leerEscenarios(), db.listarFacturacionesPorMes(), db.leerPersonal(), db.leerReferencia('cargas_sociales'),
      db.leerReferencia('inicios'), db.leerAjustes(), db.leerDolarPorMes(CONTRATO_VMOS.inicioServicio.slice(0, 7)),
      db.leerSueldosMes(), db.leerGastos(), db.leerReferencia('seguros'), db.leerGastosAdmin(), db.leerReferencia('administracion'), db.leerReferencia('personas_gastos'), db.leerReferencia('vehiculo'), db.leerUpselling(), db.leerComprasXubio(), db.leerReferencia('xubio'),
    ])
      .then(([escenarios, facturaciones, personal, cargas, inicios, ajustes, dolar, sueldos, gastos, seguros, gastosAdmin, administracion, personasGastos, vehiculoRef, upselling, comprasXubio, configXubio]) => {
        // Las compras de Xubio ya clasificadas entran como gastos de su módulo (solo lectura). Si no se
        // cargó la fecha de pago, se paga sola a los N días de la factura (30 por defecto).
        const diasPago = configXubio?.diasPago ?? 30;
        const deXubio = (x) => pagoXubio({
          id: `xubio-${x.id}`, xubioId: x.id, origen: 'xubio', area: x.area, mes: x.mes, fecha: x.fecha, rubro: x.rubro,
          reembolsable: false, descripcion: x.descripcion, proveedor: x.proveedor, factura_numero: x.numero, persona_id: null,
          persona: '', moneda: 'ARS', monto: x.importe_ars, iva_pct: x.iva_pct, tipo_cambio: null,
          vence: sumarDias(x.fecha, diasPago),
        }, x.pagado_el);
        gastos = [...gastos, ...comprasXubio.filter((x) => x.area === 'operacion').map(deXubio)];
        gastosAdmin = [...gastosAdmin, ...comprasXubio.filter((x) => x.area === 'administracion' || x.area === 'vehiculo').map(deXubio)];
        const esperado = escenarios.esperado && completarEscenario(escenarios.esperado.supuestos);
        const arranque = escenarios.arranque && completarEscenario(escenarios.arranque.supuestos);
        if (!esperado || !arranque || !cargas) throw new Error('Faltan los supuestos o las cargas sociales en la base de datos');
        const periodos = periodosContrato(esperado.mesesContrato);
        const fx = (mes) => dolar.porMes[mes] ?? dolar.ultimo ?? esperado.fx;
        const sueldosReales = Object.fromEntries(Object.entries(sueldos).map(([mes, porPersona]) => [mes,
          Object.fromEntries(Object.entries(porPersona).map(([id, f]) => [id, db.totalSueldo(f)]))]));
        const mesesSueldos = periodosSueldos(esperado.mesesContrato).map((m) => ({
          ...m, reales: sueldos[m.mes] ?? {}, costo: costoCapitanesMes(m, personal, cargas, fx(m.mes), sueldosReales[m.mes]),
        }));
        const resumenGastosMes = gastosPorMes(gastos);
        // Administración y vehículo: gastos por mes y presupuesto mensual; la camioneta se amortiza.
        const finContrato = periodos.at(-1).hasta;
        const delArea = (area) => gastosAdmin.filter((g) => (g.area ?? 'administracion') === area);
        const refsFijos = { administracion: administracion ?? {}, vehiculo: vehiculoRef ?? {} };
        const resumenFijos = { administracion: adminPorMes(delArea('administracion')), vehiculo: adminPorMes(delArea('vehiculo')) };
        const presupuestos = { administracion: refsFijos.administracion.presupuestoUsd ?? {}, vehiculo: refsFijos.vehiculo.presupuestoUsd ?? {} };
        // Sin fecha de compra cargada, la camioneta se supone comprada al inicio de la operación plena.
        const camioneta = { ...refsFijos.vehiculo, fechaCompra: refsFijos.vehiculo.fechaCompra || inicios?.operacionPlena || null };
        const amortizacionUsd = (mes) => amortizacionMesUsd(camioneta, finContrato, mes);
        // Los gastos del vehículo se presupuestan desde el mes de compra.
        const vehiculoUsd = (mes) => (camioneta.fechaCompra && mes >= camioneta.fechaCompra.slice(0, 7) ? presupuestoMensualUsd(presupuestos.vehiculo, mes.slice(0, 4)) : 0);
        const administracionUsd = (mes) => (administracion ? presupuestoMensualUsd(presupuestos.administracion, mes.slice(0, 4)) : null);
        const filas = calcularPnl({
          periodos, facturaciones, personal, cargas, fx, sueldosReales, gastos: resumenGastosMes,
          escenarios: { arranque, esperado },
          ajustes: ajustes.filter((a) => a.estado === 'aprobado'),
          inicioSeguros: inicios?.seguros ?? null,
          inicioPleno: inicios?.operacionPlena ?? null,
          costoSegurosUsd: seguros?.polizas ? costoMensualUsd(seguros.polizas) : null,
          administracion: resumenFijos.administracion,
          administracionUsd,
          vehiculo: resumenFijos.vehiculo,
          vehiculoUsd,
          amortizacionUsd,
          upselling: upsellingPorMes(upselling),
        });
        // La proyección "pura" (sin nada real cargado), para comparar contra lo que va pasando.
        const filasProyeccion = calcularPnl({
          periodos, facturaciones: {}, personal, cargas, fx, escenarios: { arranque, esperado },
          ajustes: ajustes.filter((a) => a.estado === 'aprobado'),
          inicioSeguros: inicios?.seguros ?? null, inicioPleno: inicios?.operacionPlena ?? null,
          costoSegurosUsd: seguros?.polizas ? costoMensualUsd(seguros.polizas) : null,
          administracionUsd, vehiculoUsd, amortizacionUsd,
        });
        // Administración y vehículo por mes calendario: gastos cargados, presupuesto y amortización.
        const mesesFijos = Object.fromEntries(['administracion', 'vehiculo'].map((area) => [area,
          periodosSueldos(esperado.mesesContrato).map((m) => {
            const meq = mesesEquivalentes(m);
            const fila = filas.find((f) => f.desde <= m.hasta && f.hasta >= m.desde);
            const amortizacion = area === 'vehiculo' ? amortizacionUsd(m.mes) * fx(m.mes) * meq : 0;
            const mensualUsd = area === 'vehiculo' ? vehiculoUsd(m.mes) : administracionUsd(m.mes) ?? 0;
            const presupuesto = area === 'vehiculo' && fila?.real ? 0 : mensualUsd * fx(m.mes) * meq;
            return {
              ...m, meq, fx: fx(m.mes), amortizacion, presupuesto,
              gastos: delArea(area).filter((g) => g.mes === m.mes),
              resumen: resumenFijos[area][m.mes],
            };
          })]));
        // Operación por mes calendario: gastos cargados y la proyección (con el factor del período).
        const mesesOperacion = periodosSueldos(esperado.mesesContrato).map((m) => {
          const fila = filas.find((f) => f.desde <= m.hasta && f.hasta >= m.desde);
          const esc = fila && fila.factor < 1 ? arranque : esperado;
          const factor = fila?.factor ?? arranque.factorPrecio;
          const meq = mesesEquivalentes(m);
          return {
            ...m,
            gastos: gastos.filter((g) => g.mes === m.mes),
            resumen: resumenGastosMes[m.mes],
            sgFijoUsd: esc.sgFijoUsd * factor * meq,
            // Mes ya facturado: no hay proyección, cuenta solo lo cargado.
            proyectado: fila?.real
              ? { operacion: 0, sergio: 0 }
              : { operacion: esc.operacionUsd * fx(m.mes) * meq, sergio: esc.sgFijoUsd * factor * fx(m.mes) * meq },
          };
        });
        setDatos({ periodos, facturaciones, personal, filas, mesesSueldos, mesesOperacion, mesesFijos, refsFijos, finContrato, upselling, filasProyeccion, personasGastos: personasGastos ?? [], dolarUltimo: dolar.ultimo, inicios: inicios ?? {}, seguros: seguros ?? { cuotas: 10, polizas: [] }, arranque });
      })
      .catch((e) => setError(e.message));
  }, [version]);

  return { datos, error, recargar: () => setVersion((v) => v + 1) };
}

const ESTADO_MES = {
  cobrado: { color: 'verde', texto: 'Facturado y cobrado' },
  facturado: { color: 'amarilla', texto: 'Facturado' },
  proyeccion: { color: 'gris', texto: 'Proyección' },
};
const millones = (x) => `$ ${dec(x / 1e6, 1)} M`;

// Nueva facturación de un mes, heredando de la anterior: el factor del último día de cada ítem, las
// observaciones y la numeración.
function facturacionDesdeAnterior(periodo, anterior, factorInicial) {
  const factores = {};
  for (const codigo of Object.keys(anterior?.factores ?? { 1: null })) {
    const factor = anterior ? anterior.factores[codigo]?.[anterior.hasta] : factorInicial;
    if (factor) factores[codigo] = Object.fromEntries(rangoDias(periodo.desde, periodo.hasta).map((d) => [d, factor]));
  }
  const dia20 = `${periodo.mes}-20`;
  return {
    nombre: `Facturar ${periodo.nombre.split(' ')[0]}`,
    mes: periodo.mes,
    desde: periodo.desde,
    hasta: periodo.hasta,
    numero: `PF-${periodo.mes}`,
    fechaProforma: proximoHabil(dia20 < periodo.hasta ? dia20 : periodo.hasta),
    fechaFactura: '',
    factores,
    reembolsables: { '1d': 0 },
    observaciones: anterior?.observaciones ?? '',
  };
}

function Facturaciones() {
  const { datos, error, recargar } = useContrato();
  const [abierta, setAbierta] = useState(null);
  const [errorCrear, setErrorCrear] = useState('');
  const hoy = hoyIso();

  if (!datos) return <main>{error ? <p className="aviso error">Error: {error}</p> : 'Cargando…'}</main>;

  if (abierta) {
    return (
      <main>
        <button type="button" className="terciario volver-meses" onClick={() => { setAbierta(null); recargar(); }}>← Volver a los meses</button>
        <Facturacion key={abierta} id={abierta} onCambioResumen={() => {}} />
      </main>
    );
  }

  async function abrir(fila) {
    const existente = datos.facturaciones[fila.mes];
    if (existente) return setAbierta(existente.id);
    setErrorCrear('');
    try {
      const anterior = datos.facturaciones[datos.periodos[fila.n - 2]?.mes];
      const creada = await db.crearFacturacion(facturacionDesdeAnterior(fila, anterior, datos.arranque.factorPrecio), fila.ingresoCoc);
      setAbierta(creada.id);
    } catch (e) {
      setErrorCrear(e.message);
    }
  }

  return (
    <main>
      <section className="encabezado">
        <div>
          <h1>Facturación.</h1>
          <div className="filete" />
          <p className="aviso">Un mes por cajita. Cada mes se habilita cuando empieza y arranca con los valores del mes anterior.</p>
        </div>
        <div className="leyenda">
          {Object.values(ESTADO_MES).map((e) => <span key={e.color}><span className={`bolita ${e.color}`} /> {e.texto}</span>)}
        </div>
      </section>
      {errorCrear && <p className="aviso error">Error: {errorCrear}</p>}
      <div className="meses">
        {datos.filas.map((fila) => {
          const disponible = fila.cargada || fila.desde <= hoy;
          const e = ESTADO_MES[fila.estado];
          return (
            <button key={fila.mes} type="button" className={`mes-card ${fila.cargada ? 'cargada' : ''}`} disabled={!disponible}
              title={disponible ? '' : `Se habilita el ${fecha(fila.desde)}`} onClick={() => abrir(fila)}>
              <span className="mes-fila"><span className="mes-n mono">{String(fila.n).padStart(2, '0')}</span><span className={`bolita ${e.color}`} title={e.texto} /></span>
              <span className="mes-nombre">{fila.nombre}</span>
              <span className="mes-fechas mono">{fecha(fila.desde)} – {fecha(fila.hasta)}</span>
              <span className={`mes-monto mono ${fila.real ? '' : 'proyectado'}`}>{millones(fila.ingresoCoc)}</span>
            </button>
          );
        })}
      </div>
    </main>
  );
}

function Facturacion({ id, onCambioResumen }) {
  const [carga, setCarga] = useState(null);
  const [feriados, setFeriados] = useState([]);
  const [proformas, setProformas] = useState([]);
  const [ajustes, setAjustes] = useState([]);
  const [avisoReembolsables, setAvisoReembolsables] = useState('');
  // estado del guardado: cargando | guardado | pendiente | guardando | error
  const [estado, setEstado] = useState({ tipo: 'cargando' });
  const cambiosSinGuardar = useRef(false);

  useEffect(() => {
    Promise.all([db.leerFacturacion(id), db.leerFeriados(), db.leerProformas(id), db.leerAjustes()])
      .then(([f, fer, pfs, ajs]) => {
        setCarga(f);
        setFeriados(fer);
        setProformas(pfs);
        setAjustes(ajs);
        setEstado({ tipo: 'guardado', ...f.actualizado });
      })
      .catch((e) => setEstado({ tipo: 'error', texto: e.message }));
  }, [id]);

  const periodo = useMemo(() => carga && { desde: carga.desde, hasta: carga.hasta }, [carga?.desde, carga?.hasta]);
  const periodoValido = periodo && periodo.desde && periodo.hasta && periodo.hasta >= periodo.desde;
  const dias = useMemo(() => (periodoValido ? rangoDias(periodo.desde, periodo.hasta) : []), [periodo, periodoValido]);
  const proforma = useMemo(
    () => carga && periodoValido && carga.fechaProforma
      ? armarProforma({
        ...carga, feriados, observaciones: lineas(carga.observaciones),
        ajustes: ajustes.filter((a) => a.estado === 'aprobado'),
      })
      : null,
    [carga, feriados, ajustes, periodoValido],
  );

  // Guardado automático, 800 ms después del último cambio.
  useEffect(() => {
    if (!cambiosSinGuardar.current || !proforma) return;
    setEstado({ tipo: 'pendiente' });
    const t = setTimeout(async () => {
      setEstado({ tipo: 'guardando' });
      try {
        const actualizado = await db.guardarFacturacion(carga, proforma.subtotal);
        cambiosSinGuardar.current = false;
        setEstado({ tipo: 'guardado', ...actualizado });
        onCambioResumen();
      } catch (e) {
        setEstado({ tipo: 'error', texto: e.message });
      }
    }, 800);
    return () => clearTimeout(t);
  }, [carga, proforma?.subtotal]);

  if (!carga) return <EstadoGuardado estado={estado} />;

  const editar = (cambio) => {
    cambiosSinGuardar.current = true;
    setCarga(cambio);
  };
  const set = (cambios) => editar((c) => ({ ...c, ...cambios }));

  function setFactor(codigo, dia, valor) {
    editar((c) => {
      const fila = { ...(c.factores[codigo] ?? {}) };
      if (valor) fila[dia] = valor;
      else delete fila[dia];
      return { ...c, factores: { ...c.factores, [codigo]: fila } };
    });
  }

  async function cambiarFeriado(f, agregar) {
    try {
      if (agregar) await db.agregarFeriado(f);
      else await db.quitarFeriado(f);
      setFeriados(await db.leerFeriados());
    } catch (e) {
      setEstado({ tipo: 'error', texto: e.message });
    }
  }

  // Suma los reembolsables de Operación de los meses de esta facturación que no se facturaron en otra,
  // los pone en el ítem 1d y los marca como facturados en este mes.
  async function traerReembolsables() {
    try {
      const meses = new Set(rangoDias(carga.desde, carga.hasta).map((d) => d.slice(0, 7)));
      const gastos = (await db.leerGastos()).filter((g) => g.reembolsable && meses.has(g.mes) && (!g.facturado_en || g.facturado_en === carga.mes));
      const total = Math.round(gastos.reduce((t, g) => t + montoArs(g), 0) * 100) / 100;
      set({ reembolsables: { '1d': total } });
      await db.marcarReembolsablesFacturados(gastos.map((g) => g.id), carga.mes);
      setAvisoReembolsables(`${gastos.length} gasto${gastos.length === 1 ? '' : 's'} reembolsable${gastos.length === 1 ? '' : 's'}: ${pesos(total)} sin fee`);
    } catch (e) {
      setAvisoReembolsables(`Error: ${e.message}`);
    }
  }

  // Se registra la emisión (foto de la proforma) antes de imprimir.
  async function emitir() {
    const actualizado = await db.guardarFacturacion(carga, proforma.subtotal);
    cambiosSinGuardar.current = false;
    setEstado({ tipo: 'guardado', ...actualizado });
    const emitida = await db.registrarProforma(carga.id, proforma);
    setProformas((ps) => [emitida, ...ps]);
    db.guardarPdfProforma(emitida.id).catch(() => {});
    imprimir(emitida.datos);
  }

  return (
    <>
      <section className="encabezado">
        <div>
          <h1>{carga.nombre || 'Sin nombre'}.</h1>
          {periodoValido && <div className="periodo mono">{fecha(periodo.desde)} – {fecha(periodo.hasta)} · {dias.length} días</div>}
          <div className="filete" />
        </div>
        <div className="estado-lado">
          <EstadoGuardado estado={estado} />
          {(() => {
            const enviada = proformas.find((p) => p.estado === 'enviada');
            return enviada
              ? <div className="enviada-resumen">Enviada a VMOS: <span className="mono">{enviada.numero}</span> el {fecha(enviada.enviada_el)}</div>
              : <div className="enviada-resumen pendiente">Proforma todavía no enviada a VMOS</div>;
          })()}
        </div>
      </section>

      <section className="tarjeta fechas">
        <div className="campos">
          <label className="ancho">Nombre<input value={carga.nombre} onChange={(e) => set({ nombre: e.target.value })} /></label>
          <label>Número de proforma<input value={carga.numero} onChange={(e) => set({ numero: e.target.value })} /></label>
        </div>
        <div className="campos">
          <label>Inicio<input type="date" value={carga.desde} onChange={(e) => set({ desde: e.target.value })} /></label>
          <label>Fin<input type="date" value={carga.hasta} onChange={(e) => set({ hasta: e.target.value })} /></label>
          <label>Envío de proforma<input type="date" value={carga.fechaProforma} onChange={(e) => set({ fechaProforma: e.target.value })} /></label>
          <label>Fin observaciones VMOS
            <input type="date" value={proforma?.calendario.finRevision ?? ''} readOnly tabIndex={-1} className="calculado" />
          </label>
          <label>Factura {carga.fechaFactura ? '(manual)' : `(+${CONTRATO_VMOS.plazos.diasHabilesRevisionProforma} días hábiles)`}
            <input type="date" value={carga.fechaFactura || proforma?.calendario.factura || ''}
              onChange={(e) => set({ fechaFactura: e.target.value })} />
          </label>
          {carga.fechaFactura && (
            <button type="button" className="terciario" onClick={() => set({ fechaFactura: '' })}>Volver a automática</button>
          )}
          <label>Vencimiento de pago
            <input type="date" value={proforma?.calendario.vencimientoPago ?? ''} readOnly tabIndex={-1} className="calculado" />
          </label>
        </div>
        <div className="campos factura-cobro">
          <label>Factura N°<input value={carga.facturaNumero} placeholder="0001-00000000" onChange={(e) => set({ facturaNumero: e.target.value })} /></label>
          <label>Factura emitida el<input type="date" value={carga.facturaEmitidaEl} onChange={(e) => set({ facturaEmitidaEl: e.target.value })} /></label>
          <label>Cobrada el<input type="date" value={carga.cobradaEl} disabled={!carga.facturaEmitidaEl} onChange={(e) => set({ cobradaEl: e.target.value })} /></label>
          <span className={`estado-mes ${carga.cobradaEl ? 'verde' : carga.facturaEmitidaEl ? 'amarilla' : 'gris'}`}>
            <span className={`bolita ${carga.cobradaEl ? 'verde' : carga.facturaEmitidaEl ? 'amarilla' : 'gris'}`} />
            {carga.cobradaEl ? 'Facturado y cobrado' : carga.facturaEmitidaEl ? 'Facturado, falta cobrar' : 'Sin facturar'}
          </span>
        </div>
        {proformas.some((p) => p.estado !== 'anulada') && (
          <BuscarFacturaXubio certificacionId={id} actual={carga.facturaNumero}
            onElegir={(f) => set({ facturaNumero: f.numero, facturaEmitidaEl: f.fecha })} />
        )}
        {!periodoValido && <p className="aviso error">El fin tiene que ser igual o posterior al inicio.</p>}
      </section>

      {periodoValido && proforma && (
        <>
          <Rellenar periodo={periodo} onAplicar={(codigo, desde, hasta, factor) => {
            for (const d of rangoDias(desde, hasta)) setFactor(codigo, d, factor);
          }} />

          <Grilla dias={dias} carga={carga} feriados={feriados} proforma={proforma} setFactor={setFactor} />

          <CalculoTarifa proforma={proforma} />

          <div className="columnas">
            <section className="tarjeta">
              <div className="overline">Otros datos</div>
              <label>Reembolsables ítem 1d (gastos, sin fee)
                <input type="number" min="0" step="0.01" value={carga.reembolsables['1d'] || ''}
                  onChange={(e) => set({ reembolsables: { '1d': Number(e.target.value) || 0 } })} />
              </label>
              <button type="button" className="secundario chico" onClick={traerReembolsables}>Traer reembolsables de Operación</button>
              {avisoReembolsables && <span className="ayuda">{avisoReembolsables}</span>}
              <Feriados feriados={feriados} periodo={periodo} onCambiar={cambiarFeriado} />
              <label>Observaciones (una por línea, salen en la proforma)
                <textarea rows={3} value={carga.observaciones} onChange={(e) => set({ observaciones: e.target.value })} />
              </label>
            </section>

            <Resumen proforma={proforma} />
          </div>

          <AjustePrecios periodo={periodo} ajustes={ajustes} onCambioAjustes={async () => setAjustes(await db.leerAjustes())} />

          <Acciones carga={carga} feriados={feriados} onEmitir={emitir}
            onImportar={(json) => editar((c) => desdeArchivo(json, c))}
            onLimpiar={() => editar((c) => ({ ...c, factores: {}, reembolsables: { '1d': 0 }, observaciones: '' }))} />

          <Historial proformas={proformas} onCambio={async () => {
            const [pfs, f] = await Promise.all([db.leerProformas(id), db.leerFacturacion(id)]);
            setProformas(pfs);
            // la fecha de envío pudo mover la fecha de proforma (ya guardada en la base)
            setCarga((c) => ({ ...c, fechaProforma: f.fechaProforma }));
          }} />
        </>
      )}
    </>
  );
}

function EstadoGuardado({ estado }) {
  const textos = {
    cargando: 'Cargando…',
    nuevo: 'Mes sin cargar',
    pendiente: 'Cambios sin guardar',
    guardando: 'Guardando…',
    guardado: estado.at && `Guardado ${hora.format(new Date(estado.at))}${estado.por ? ` · ${estado.por}` : ''}`,
    error: `Error: ${estado.texto}`,
  };
  return <div className={`estado ${estado.tipo}`}>{textos[estado.tipo]}</div>;
}

function imprimir(datosProforma) {
  const logo = new URL(logoUrl, window.location.href).href;
  const html = renderProforma(datosProforma, { logo, pie: true });
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(iframe);
  iframe.onload = async () => {
    await iframe.contentDocument.fonts.ready;
    iframe.contentWindow.focus();
    iframe.contentWindow.print();
    setTimeout(() => iframe.remove(), 1000);
  };
  iframe.srcdoc = html;
}

function Rellenar({ periodo, onAplicar }) {
  const [codigo, setCodigo] = useState('1');
  const [desde, setDesde] = useState(periodo.desde);
  const [hasta, setHasta] = useState(periodo.hasta);
  const [factor, setFactor] = useState('1');

  useEffect(() => {
    setDesde(periodo.desde);
    setHasta(periodo.hasta);
  }, [periodo]);

  const valor = Number(String(factor).replace(',', '.'));
  const valido = desde >= periodo.desde && hasta <= periodo.hasta && desde <= hasta && valor >= 0 && valor <= 1;

  return (
    <section className="rellenar">
      <div className="overline">Completar un tramo</div>
      <div className="fila">
        <label>Ítem
          <select value={codigo} onChange={(e) => setCodigo(e.target.value)}>
            {MENSUALES.map((i) => <option key={i.codigo} value={i.codigo}>{i.codigo}</option>)}
          </select>
        </label>
        <label>Desde<input type="date" min={periodo.desde} max={periodo.hasta} value={desde} onChange={(e) => setDesde(e.target.value)} /></label>
        <label>Hasta<input type="date" min={periodo.desde} max={periodo.hasta} value={hasta} onChange={(e) => setHasta(e.target.value)} /></label>
        <label>Factor<input className="corto" value={factor} onChange={(e) => setFactor(e.target.value)} /></label>
        <button disabled={!valido} onClick={() => onAplicar(codigo, desde, hasta, valor)}>Aplicar</button>
      </div>
    </section>
  );
}

function Grilla({ dias, carga, feriados, proforma, setFactor }) {
  return (
    <section className="grilla-marco">
      <table className="grilla">
        <thead>
          <tr>
            <th className="fijo">Ítem</th>
            {dias.map((d) => {
              const dow = parse(d).getUTCDay();
              const libre = dow === 0 || dow === 6 || feriados.includes(d);
              return (
                <th key={d} className={libre ? 'libre' : ''} title={fecha(d)}>
                  <div className="dow">{DOW[dow]}</div>
                  <div className="mono">{d.slice(8)}</div>
                  {d === dias[0] || d.endsWith('-01') ? <div className="mes">{MESES[parse(d).getUTCMonth()].slice(0, 3)}</div> : <div className="mes">&nbsp;</div>}
                </th>
              );
            })}
            <th className="tot">Días</th>
          </tr>
        </thead>
        <tbody>
          {MENSUALES.map((item) => {
            const calc = proforma.certificacion.items.find((i) => i.codigo === item.codigo);
            return (
              <tr key={item.codigo}>
                <th className="fijo" title={item.descripcion}>
                  <span className="cod">{item.codigo}</span> <span className="desc">{item.descripcion}</span>
                </th>
                {dias.map((d) => (
                  <td key={d}>
                    <Celda valor={carga.factores[item.codigo]?.[d] ?? 0} onChange={(v) => setFactor(item.codigo, d, v)} />
                  </td>
                ))}
                <td className="tot mono">{num.format(calc.diasEquivalentes)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

// Celda editable: acepta coma o punto, entre 0 y 1. Vacío = 0.
function Celda({ valor, onChange }) {
  const [texto, setTexto] = useState(valor ? num.format(valor) : '');
  const [error, setError] = useState(false);
  const enFoco = useRef(false);

  useEffect(() => {
    if (!enFoco.current) setTexto(valor ? num.format(valor) : '');
  }, [valor]);

  function confirmar() {
    enFoco.current = false;
    const t = texto.trim().replace(',', '.');
    const v = t === '' ? 0 : Number(t);
    if (Number.isNaN(v) || v < 0 || v > 1) {
      setError(true);
      return;
    }
    setError(false);
    onChange(v);
    setTexto(v ? num.format(v) : '');
  }

  return (
    <input className={`celda ${valor ? 'con' : ''} ${error ? 'error' : ''}`} value={texto} inputMode="decimal"
      onFocus={(e) => { enFoco.current = true; e.target.select(); }}
      onChange={(e) => setTexto(e.target.value)} onBlur={confirmar}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
  );
}

// Los feriados son compartidos entre meses; se muestran los que pueden afectar a este período.
function Feriados({ feriados, periodo, onCambiar }) {
  const [nuevo, setNuevo] = useState('');
  const visibles = feriados.filter((f) => f >= periodo.desde);
  return (
    <div className="feriados">
      <span className="etiqueta">Feriados (corren el plazo de revisión de VMOS; valen para todos los meses)</span>
      <div className="fila">
        <input type="date" value={nuevo} onChange={(e) => setNuevo(e.target.value)} />
        <button type="button" className="secundario" disabled={!nuevo || feriados.includes(nuevo)}
          onClick={() => { onCambiar(nuevo, true); setNuevo(''); }}>Agregar</button>
      </div>
      <div className="chips">
        {visibles.map((f) => (
          <button type="button" key={f} className="chip" onClick={() => onCambiar(f, false)} title="Quitar">
            {fecha(f)} ×
          </button>
        ))}
      </div>
    </div>
  );
}

// Tarifa mensual de cada ítem y cómo se llega al importe: valor día × factor × días.
function CalculoTarifa({ proforma: p }) {
  const cert = p.certificacion;
  const mensuales = cert.items.filter((i) => i.tipo === 'mensual');
  return (
    <section className="tarjeta calculo-tarifa">
      <div className="overline">Tarifa y cálculo</div>
      <p className="ayuda">
        Valor día = tarifa mensual ÷ días del {cert.divisor ? `período (${cert.divisor} fijo)` : 'mes calendario'}.
        Importe del tramo = valor día × factor × días; el total del ítem usa los meses equivalentes redondeados a 3 decimales (como los acepta VMOS). El factor es el que se carga en la grilla (1 = servicio completo, 0,75 = servicio reducido).
      </p>
      <div className="tabla-scroll">
        <table className="tabla-ajuste">
          <thead>
            <tr>
              <th>Ítem</th><th>Período</th><th className="n">Tarifa mensual</th><th className="n">Días del mes</th>
              <th className="n">Valor día</th><th className="n">Factor</th><th className="n">Días</th><th className="n">Importe</th>
            </tr>
          </thead>
          <tbody>
            {mensuales.map((i) => {
              const tramos = tramosCalculo(i, cert.divisor);
              if (!tramos.length) {
                return (
                  <tr key={i.codigo} className="inactivo">
                    <td><span className="mono">{i.codigo}</span> {i.descripcion}</td>
                    <td className="ayuda">sin días</td>
                    <td className="n mono">{pesos(i.precioMensual)}</td>
                    <td className="n mono">—</td><td className="n mono">—</td><td className="n mono">—</td><td className="n mono">—</td>
                    <td className="n mono">{pesos(0)}</td>
                  </tr>
                );
              }
              return [
                ...tramos.map((t, k) => (
                  <tr key={`${i.codigo}-${k}`}>
                    <td>{k === 0 && <><span className="mono">{i.codigo}</span> {i.descripcion}</>}</td>
                    <td className="mono">{fecha(t.desde)} – {fecha(t.hasta)}</td>
                    <td className="n mono">{pesos(t.precio)}</td>
                    <td className="n mono">{t.divisor}</td>
                    <td className="n mono">{pesos(t.valorDia)}</td>
                    <td className="n mono">{num.format(t.factor)}</td>
                    <td className="n mono">{t.dias}</td>
                    <td className="n mono">{pesos(t.importe)}</td>
                  </tr>
                )),
                (
                  <tr key={`${i.codigo}-total`} className="subtotal">
                    <td colSpan={7} className="n">Total ítem {i.codigo}: {i.mesesEquivalentes.toLocaleString('es-AR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })} meses equivalentes (3 decimales) × tarifa</td>
                    <td className="n mono">{pesos(i.importe)}</td>
                  </tr>
                ),
              ];
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Resumen({ proforma: p }) {
  const cal = p.calendario;
  return (
    <section className="tarjeta resumen">
      <div className="overline">Resumen</div>
      <table>
        <thead><tr><th>Ítem</th><th className="n">Días equiv.</th><th className="n">Importe</th></tr></thead>
        <tbody>
          {p.certificacion.items.map((i) => (
            <tr key={i.codigo} className={i.importe ? '' : 'inactivo'}>
              <td className="mono cod">{i.codigo}</td>
              <td className="n mono">{i.tipo === 'mensual' ? num.format(i.diasEquivalentes) : '—'}</td>
              <td className="n mono">{pesos(i.importe)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="totales">
        <div><span>Neto</span><span className="mono">{pesos(p.subtotal)}</span></div>
        <div><span>IVA 21 %</span><span className="mono">{pesos(p.ivaImporte)}</span></div>
        <div className="total"><span>Total {p.moneda}</span><span className="mono">{pesos(p.total)}</span></div>
      </div>
      {p.ajustesAplicados.length > 0 && (
        <div className="ajustes-aplicados">
          {p.ajustesAplicados.map((a) => (
            <div key={a.mes}>Precios ajustados (Anexo II) desde {fecha(a.rigeDesde)} · factor {dec(a.factor, 4)}</div>
          ))}
        </div>
      )}
      <div className="calendario">
        <div><span className="mono">{fecha(cal.envioProforma)}</span> envío de proforma</div>
        <div><span className="mono">{fecha(cal.finRevision)}</span> fin de observaciones</div>
        <div><span className="mono">{fecha(cal.factura)}</span> factura</div>
        <div><span className="mono">{fecha(cal.vencimientoPago)}</span> vencimiento de pago</div>
      </div>
    </section>
  );
}

function Acciones({ carga, feriados, onEmitir, onImportar, onLimpiar }) {
  const archivo = useRef(null);
  const [aviso, setAviso] = useState('');
  const [emitiendo, setEmitiendo] = useState(false);

  async function emitirPdf() {
    setEmitiendo(true);
    try {
      await onEmitir();
      setAviso('Emisión registrada. En el diálogo de impresión elegí "Guardar como PDF" y desmarcá "Encabezados y pies de página".');
    } catch (e) {
      setAviso(`No se pudo emitir: ${e.message}`);
    } finally {
      setEmitiendo(false);
    }
  }

  function descargarJson() {
    const blob = new Blob([JSON.stringify(aArchivo(carga, feriados), null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${carga.numero || carga.nombre}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async function importar(e) {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const json = JSON.parse(await f.text());
      if (!json.desde && !json.cierre) throw new Error('falta "desde"/"hasta"');
      if (!confirm(`¿Reemplazar la carga de "${carga.nombre}" con ${f.name}?`)) return;
      onImportar(json);
      setAviso(`Importado ${f.name}.`);
    } catch (err) {
      setAviso(`No se pudo importar ${f.name}: ${err.message}`);
    }
  }

  return (
    <section className="acciones">
      <button type="button" onClick={emitirPdf} disabled={emitiendo}>{emitiendo ? 'Emitiendo…' : 'Emitir proforma PDF'}</button>
      <button type="button" className="secundario" onClick={descargarJson}>Descargar JSON</button>
      <button type="button" className="secundario" onClick={() => archivo.current.click()}>Importar JSON</button>
      <input ref={archivo} type="file" accept="application/json,.json" hidden onChange={importar} />
      <button type="button" className="terciario" onClick={() => { if (confirm('¿Borrar los factores, reembolsables y observaciones de esta facturación?')) onLimpiar(); }}>Limpiar carga</button>
      {aviso && <span className="aviso">{aviso}</span>}
    </section>
  );
}

// Busca en Xubio la factura de venta hecha a partir de la proforma y completa N° y fecha de emisión.
function BuscarFacturaXubio({ certificacionId, actual, onElegir }) {
  const [res, setRes] = useState(null);
  const [buscando, setBuscando] = useState(false);
  const [error, setError] = useState('');
  async function buscar() {
    setBuscando(true);
    setError('');
    try {
      setRes(await db.buscarFacturaXubio(certificacionId));
    } catch (e) {
      setError(e.message);
    } finally {
      setBuscando(false);
    }
  }
  return (
    <div className="buscar-factura">
      <button type="button" className="secundario chico" onClick={buscar} disabled={buscando}>
        {buscando ? 'Buscando en Xubio…' : 'Buscar factura en Xubio'}
      </button>
      {error && <span className="aviso error">Error: {error}</span>}
      {res && !res.candidatas.length && (
        <span className="aviso">No hay facturas a VMOS en Xubio desde el {fecha(res.desde)} ({res.revisadas} comprobantes revisados).</span>
      )}
      {res && res.candidatas.length > 0 && (
        <div className="tabla-scroll">
          <table className="tabla-tarjetas">
            <thead><tr><th>Factura</th><th>Fecha</th><th className="n">Sin IVA</th><th className="n">Con IVA</th><th>Coincide</th><th /></tr></thead>
            <tbody>
              {res.candidatas.map((f) => (
                <tr key={f.transaccionId ?? f.numero}>
                  <td data-label="Factura" className="mono">{f.numero}<span className="ayuda"> · {f.tipo} · {f.cliente}{f.cae ? '' : ' · sin CAE'}</span></td>
                  <td data-label="Fecha" className="mono">{fecha(f.fecha)}</td>
                  <td data-label="Sin IVA" className="n mono">{f.gravado != null ? pesos(Number(f.gravado)) : '—'}</td>
                  <td data-label="Con IVA" className="n mono">{pesos(f.total)}</td>
                  <td data-label="Coincide">
                    {f.coincideTotal && <span className="chip">Total de {f.coincideTotal}</span>}
                    {f.nombraProforma && <span className="chip">Nombra {f.nombraProforma}</span>}
                    {!f.coincideTotal && !f.nombraProforma && <span className="ayuda">No coincide</span>}
                  </td>
                  <td data-label="" className="n">
                    {actual === f.numero
                      ? <span className="ayuda">Cargada</span>
                      : <button type="button" className="chico" onClick={() => { onElegir(f); setRes(null); }}>Usar esta</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// Proformas emitidas de este mes: cada una se reimprime tal cual se envió.
const ESTADO_PROFORMA = { emitida: 'Emitida', enviada: 'Enviada a VMOS', reemplazada: 'Reemplazada', anulada: 'Anulada' };

// Proformas emitidas de esta facturación. Cada una se reimprime tal cual se generó; se marca cuál se
// mandó a VMOS (una sola; la anterior queda como reemplazada) o se anula con motivo. No se borran.
function Historial({ proformas, onCambio }) {
  const [verAnuladas, setVerAnuladas] = useState(false);
  const [enviando, setEnviando] = useState(null); // id de la que se está marcando como enviada
  const [fechaEnvio, setFechaEnvio] = useState(hoyIso());
  const [error, setError] = useState('');
  // Presupuestos de Xubio de estas proformas y la configuración de ventas.
  const [vinculos, setVinculos] = useState({});
  const [cfgVentas, setCfgVentas] = useState(null);
  const [versionXubio, setVersionXubio] = useState(0);
  const ids = proformas.map((p) => p.id).join(',');
  useEffect(() => {
    db.leerPresupuestosXubio(ids ? ids.split(',') : []).then(setVinculos).catch(() => setVinculos({}));
    db.leerReferencia('xubio_ventas').then(setCfgVentas).catch(() => setCfgVentas(null));
  }, [ids, versionXubio]);
  if (!proformas.length) return null;

  const anuladas = proformas.filter((p) => p.estado === 'anulada');
  const visibles = verAnuladas ? proformas : proformas.filter((p) => p.estado !== 'anulada');
  const emitidaEl = (id) => {
    const p = proformas.find((x) => x.id === id);
    return p ? `la emitida el ${hora.format(new Date(p.emitida_at))}` : 'otra';
  };

  async function accion(fn) {
    setError('');
    try {
      await fn();
      setEnviando(null);
      await onCambio();
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <section className="historial">
      <div className="overline">Proformas emitidas</div>
      <div className="tabla-scroll">
      <table className="tabla-tarjetas">
        <thead><tr><th>Emitida</th><th>Número</th><th>Por</th><th className="n">Sin IVA</th><th className="n">Con IVA</th><th>Estado</th><th /></tr></thead>
        <tbody>
          {visibles.map((p) => (
            <tr key={p.id} className={`proforma-${p.estado}`}>
              <td data-label="Emitida" className="mono">{hora.format(new Date(p.emitida_at))}</td>
              <td data-label="Número" className="mono">{p.numero}</td>
              <td data-label="Por">{p.emitida_por}</td>
              <td data-label="Sin IVA" className="n mono">{pesos(Number(p.subtotal))}</td>
              <td data-label="Con IVA" className="n mono">{pesos(Number(p.total))}</td>
              <td data-label="Estado">
                <span className={`chip proforma-chip-${p.estado}`}>{ESTADO_PROFORMA[p.estado]}</span>
                <span className="ayuda">
                  {p.estado === 'enviada' && ` el ${fecha(p.enviada_el)}`}
                  {p.estado === 'reemplazada' && ` (enviada el ${fecha(p.enviada_el)}, reemplazada por ${emitidaEl(p.reemplazada_por)})`}
                  {p.estado === 'anulada' && ` · ${p.motivo_anulacion}`}
                </span>
              </td>
              <td data-label="" className="n acciones-proforma">
                {p.estado === 'emitida' && enviando === p.id ? (
                  <>
                    <input type="date" value={fechaEnvio} max={hoyIso()} onChange={(e) => setFechaEnvio(e.target.value)} />
                    <button type="button" className="chico" disabled={!fechaEnvio}
                      onClick={() => accion(() => db.marcarProformaEnviada(p.id, fechaEnvio))}>Confirmar envío</button>
                    <button type="button" className="terciario chico" onClick={() => setEnviando(null)}>Cancelar</button>
                  </>
                ) : p.estado === 'emitida' ? (
                  <>
                    <button type="button" className="chico" onClick={() => { setFechaEnvio(hoyIso()); setEnviando(p.id); }}>Marcar enviada</button>
                    <button type="button" className="terciario chico" onClick={() => {
                      const motivo = prompt('Motivo de la anulación (por ejemplo: prueba, error en días):');
                      // Si ya tenía presupuesto en Xubio, se pasa a rechazado.
                      if (motivo && motivo.trim()) accion(async () => {
                        await db.anularProforma(p.id, motivo.trim());
                        if (vinculos[p.id]) await db.estadoPresupuestoXubio(p.id, 'rechazado');
                      });
                    }}>Anular</button>
                  </>
                ) : null}
                <BotonPdfProforma proforma={p} />
                <XubioProforma proforma={p} vinculo={vinculos[p.id]} cfg={cfgVentas} onCambio={async () => setVersionXubio((v) => v + 1)} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      {anuladas.length > 0 && (
        <button type="button" className="terciario chico" onClick={() => setVerAnuladas((v) => !v)}>
          {verAnuladas ? 'Ocultar anuladas' : `Ver anuladas (${anuladas.length})`}
        </button>
      )}
      <p className="aviso">
        Al marcar una como enviada, su fecha de envío pasa a ser la fecha de proforma de la facturación y desde ahí se
        calculan el plazo de VMOS, la factura y el vencimiento. Las proformas no se borran: las de prueba se anulan.
      </p>
      {error && <p className="aviso error">Error: {error}</p>}
    </section>
  );
}

// ─── Ajuste de precios (Anexo II) ────────────────────────────────────────────
// Cada facturación muestra las ventanas de pedido (días 1 a 10) que caen en su período, evalúa la
// fórmula contra la base vigente y permite registrar el pedido y lo que resuelva VMOS.

const hoyIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const nombreMes = (mes) => `${MESES[Number(mes.slice(5, 7)) - 1]} ${mes.slice(0, 4)}`;
const mesMenos = (mes, n) => {
  const [y, m] = mes.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 - n, 1)).toISOString().slice(0, 7);
};
const pctSigno = (x) => {
  const v = Math.round(x * 10000) / 100 || 0; // || 0 evita "-0,00"
  return `${v >= 0 ? '+' : ''}${v.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} %`;
};
const variacion = (x) => (x === null || x === undefined ? '—' : pctSigno(x));
const dec = (x, n = 2) => x.toLocaleString('es-AR', { minimumFractionDigits: n, maximumFractionDigits: n });
// De qué fecha y fuente es cada valor de la fórmula (se muestra al pasar el mouse).
function origenBase(base, k) {
  if (base.origen === 'contrato') return CONTRATO_VMOS.ajuste.fechasBase[k];
  return {
    mo: `Básico Capitán de Ultramar de ${nombreMes(base.mes)} (del ajuste aprobado en esa ventana)`,
    ipc: `IPC Nivel General Nacional de ${nombreMes(mesMenos(base.mes, 2))} (n-2 del ajuste de ${nombreMes(base.mes)})`,
    usd: `Dólar BNA divisa vendedor del primer día hábil de ${nombreMes(base.mes)} (del ajuste aprobado)`,
  }[k];
}
function origenActual(mes, k, ipc, usd) {
  return {
    mo: `Básico Capitán de Ultramar de ${nombreMes(mes)}, cargado a mano`,
    ipc: ipc
      ? `IPC Nivel General Nacional de ${nombreMes(ipc.mes)}, ${ipc.fuente ?? 'INDEC'} (n-2 de ${nombreMes(mes)})`
      : `IPC Nivel General Nacional de ${nombreMes(mesMenos(mes, 2))} (n-2): todavía no publicado`,
    usd: usd
      ? `Dólar BNA divisa vendedor del ${fecha(usd.fecha)}, primer día hábil de ${nombreMes(mes)} (vía BCRA)`
      : `Dólar BNA divisa vendedor del primer día hábil de ${nombreMes(mes)}: todavía no disponible`,
  }[k];
}

const ESTADO_VENTANA = { abierta: 'Abierta hoy', cerrada: 'Cerrada', futura: 'Próxima' };
const ESTADO_PEDIDO = { solicitado: 'Pedido enviado', aprobado: 'Aprobado por VMOS', rechazado: 'Rechazado por VMOS' };

function AjustePrecios({ periodo, ajustes, onCambioAjustes }) {
  const ventanas = useMemo(() => ventanasDelPeriodo(periodo), [periodo]);
  const aprobados = ajustes.filter((a) => a.estado === 'aprobado');
  const [sync, setSync] = useState(null);
  const [sincronizando, setSincronizando] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    db.ultimaSincronizacion().then(setSync).catch(() => setSync(null));
  }, [version]);

  async function sincronizar() {
    setSincronizando(true);
    try {
      await db.sincronizarAhora();
    } catch {
      // el resultado (bien o mal) queda registrado en la última sincronización
    }
    setSincronizando(false);
    setVersion((v) => v + 1);
  }

  return (
    <section className="ajuste">
      <div className="overline">Ajuste de precios · Anexo II</div>
      <p className="aviso">
        P1 = P0 × (70 % MO1/MO0 + 20 % IPC1/IPC0 + 10 % USD1/USD0). La revisión se pide del 1 al 10 del mes y, si VMOS
        la acepta, rige desde el 1 del mes siguiente. Se puede pedir si el IPC o el dólar acumulan más de 15 %, si hay un
        acuerdo gremial avalado por VMOS o si pasaron 6 meses desde la última actualización.
      </p>
      <div className="fila sync">
        <span className="aviso">
          IPC (INDEC, vía datos.gob.ar) y dólar BNA divisa vendedor (vía BCRA) se descargan solos a las 9 y a las 18 h.
          {sync && ` Última actualización: ${hora.format(new Date(sync.at))}${sync.ok ? '' : ' (con errores)'}${
            sync.detalle?.ipc?.ultimo ? ` · último IPC ${nombreMes(sync.detalle.ipc.ultimo.mes)}` : ''}${
            sync.detalle?.usd?.ultimo ? ` · último dólar ${fecha(sync.detalle.usd.ultimo.fecha)}` : ''}.`}
        </span>
        <button type="button" className="secundario chico" disabled={sincronizando} onClick={sincronizar}>
          {sincronizando ? 'Actualizando…' : 'Actualizar ahora'}
        </button>
      </div>
      {ventanas.length === 0
        ? <p className="aviso">Esta facturación no incluye ningún día 1 a 10: no tiene ventana de pedido.</p>
        : ventanas.map((v) => (
          <VentanaAjuste key={`${v.mes}-${version}`} ventana={v} aprobados={aprobados}
            pedido={ajustes.find((a) => a.mes === v.mes)} onCambioAjustes={onCambioAjustes} />
        ))}
    </section>
  );
}

function VentanaAjuste({ ventana, aprobados, pedido, onCambioAjustes }) {
  const [indices, setIndices] = useState(null);
  const [error, setError] = useState('');
  const sinGuardar = useRef(false);
  const hoy = hoyIso();
  const estado = estadoVentana(ventana, hoy);
  const [fechaPedido, setFechaPedido] = useState(estado === 'abierta' ? hoy : ventana.desde);
  const [fechaResolucion, setFechaResolucion] = useState(hoy);
  const [series, setSeries] = useState(null);
  const mesIpc = mesMenos(ventana.mes, 2);

  // IPC1 y USD1 salen de las series oficiales; si cambian (o recién se publican), se guardan solos.
  useEffect(() => {
    Promise.all([db.leerIndices([ventana.mes]), db.leerSeriesDeVentana(ventana.mes, mesIpc)])
      .then(([r, s]) => {
        const guardados = r[ventana.mes] ?? { mo: null, ipc: null, usd: null, paritaria: false };
        const completos = { ...guardados, ipc: s.ipc?.valor ?? guardados.ipc, usd: s.usd?.valor ?? guardados.usd };
        if (!pedido && (completos.ipc !== guardados.ipc || completos.usd !== guardados.usd)) sinGuardar.current = true;
        setSeries(s);
        setIndices(pedido ? guardados : completos);
      })
      .catch((e) => setError(e.message));
  }, [ventana.mes]);

  useEffect(() => {
    if (!sinGuardar.current || !indices) return;
    const t = setTimeout(() => {
      db.guardarIndices(ventana.mes, indices).then(() => { sinGuardar.current = false; }).catch((e) => setError(e.message));
    }, 800);
    return () => clearTimeout(t);
  }, [indices]);

  if (!indices) return <div className="ventana">{error ? `Error: ${error}` : 'Cargando índices…'}</div>;

  // Un pedido ya registrado queda congelado con los índices y la base que se usaron.
  const usados = pedido ? { ...pedido.indices, paritaria: pedido.motivos.includes('paritaria') } : indices;
  const ev = evaluarVentana({
    mes: ventana.mes, indices: usados, paritaria: usados.paritaria,
    aprobados: aprobados.filter((a) => a.mes !== ventana.mes),
  });
  const set = (k, v) => { sinGuardar.current = true; setIndices((x) => ({ ...x, [k]: v })); };
  const numero = (k, etiqueta, ayuda, automatico) => (
    <label>{etiqueta}
      <input type="number" step="any" min="0" value={indices[k] ?? ''} disabled={!!pedido || !!automatico}
        className={automatico ? 'calculado' : ''}
        onChange={(e) => set(k, e.target.value === '' ? null : Number(e.target.value))} />
      <span className="ayuda">{automatico ? `Automático · ${automatico}` : ayuda}</span>
    </label>
  );

  async function accion(fn) {
    setError('');
    try {
      await fn();
      await onCambioAjustes();
    } catch (e) {
      setError(e.message);
    }
  }

  const disparadoresTabla = [
    ['ipc', 'IPC acumulado mayor a 15 %', variacion(ev.variaciones.ipc)],
    ['usd', 'Dólar acumulado mayor a 15 %', variacion(ev.variaciones.usd)],
    ['paritaria', 'Acuerdo gremial avalado por VMOS', usados.paritaria ? 'Sí' : 'No'],
    ['plazo', '6 meses desde la última actualización', `${ev.mesesDesdeBase} ${ev.mesesDesdeBase === 1 ? 'mes' : 'meses'}`],
  ];
  const fechaPedidoValida = fechaPedido >= ventana.desde && fechaPedido <= ventana.hasta && fechaPedido <= hoy;
  const baseTexto = ev.base.origen === 'contrato' ? `contrato (${nombreMes(ev.base.mes)})` : `ajuste de ${nombreMes(ev.base.mes)}`;

  return (
    <div className="ventana tarjeta">
      <div className="ventana-cabeza">
        <div>
          <div className="ventana-titulo">Ventana {fecha(ventana.desde)} – {fecha(ventana.hasta)}</div>
          <div className="aviso">Base: {baseTexto} · si se aprueba, rige desde {fecha(ventana.rigeDesde)}</div>
        </div>
        <div className="chips">
          <span className={`chip estado-${estado}`}>{ESTADO_VENTANA[estado]}</span>
          {pedido && <span className={`chip pedido-${pedido.estado}`}>{ESTADO_PEDIDO[pedido.estado]}</span>}
        </div>
      </div>

      <div className="campos">
        {numero('mo', 'MO1 · Básico Capitán de Ultramar', `FENA, ${nombreMes(ventana.mes)}`)}
        {numero('ipc', 'IPC1 · INDEC Nivel General',
          `${nombreMes(mesIpc)} (n-2): todavía no publicado, se completa solo cuando salga`,
          series?.ipc && `INDEC, ${nombreMes(series.ipc.mes)} (n-2)`)}
        {numero('usd', 'USD1 · BNA divisa vendedor',
          `primer día hábil de ${nombreMes(ventana.mes)}: todavía no disponible, se completa solo`,
          series?.usd && `BNA vía BCRA, ${fecha(series.usd.fecha)}`)}
        <label className="check">
          <input type="checkbox" checked={!!indices.paritaria} disabled={!!pedido} onChange={(e) => set('paritaria', e.target.checked)} />
          Acuerdo gremial avalado por VMOS
        </label>
      </div>

      <div className="columnas">
        <div className="tabla-scroll">
        <table className="tabla-ajuste">
          <thead><tr><th>Componente</th><th className="n">Peso</th><th className="n">Base</th><th className="n">Actual</th><th className="n">Variación</th></tr></thead>
          <tbody>
            {[['mo', 'Mano de obra', 70, 2], ['ipc', 'IPC', 20, 1], ['usd', 'Dólar', 10, 2]].map(([k, n, w, d]) => (
              <tr key={k}>
                <td>{n}</td>
                <td className="n mono">{w} %</td>
                <td className="n mono"><span className="con-origen" title={origenBase(ev.base, k)}>{dec(ev.base.indices[k], d)}</span></td>
                <td className="n mono">
                  <span className="con-origen" title={origenActual(ventana.mes, k, series?.ipc, series?.usd)}>{usados[k] ? dec(usados[k], d) : '—'}</span>
                </td>
                <td className="n mono">{variacion(ev.variaciones[k])}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>

        <div className="tabla-scroll">
        <table className="tabla-ajuste">
          <thead><tr><th>Disparador</th><th className="n">Valor</th><th className="n">¿Se cumple?</th></tr></thead>
          <tbody>
            {disparadoresTabla.map(([k, n, v]) => (
              <tr key={k} className={ev.motivos.includes(k) ? 'cumple' : ''}>
                <td>{n}</td>
                <td className="n mono">{v}</td>
                <td className="n">{ev.motivos.includes(k) ? 'Sí' : (k === 'ipc' || k === 'usd') && ev.variaciones[k] === null ? 'Falta el dato' : 'No'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </div>

      {ev.completo ? (
        <div className="resultado">
          <div><span className="etiqueta">Factor P1/P0</span> <span className="mono fuerte">{dec(ev.factor, 4)} ({pctSigno(ev.factor - 1)})</span></div>
          <div className="precios-nuevos">
            {Object.entries(ev.precios).map(([c, p]) => (
              <span key={c}><span className="mono cod">{c}</span> {pesos(ev.base.precios[c])} → <span className="mono">{pesos(p)}</span></span>
            ))}
          </div>
        </div>
      ) : (
        <p className="aviso">Cargá los tres índices para calcular el factor.</p>
      )}

      <p className={`conclusion ${ev.habilitado ? 'si' : ''}`}>
        {ev.habilitado
          ? 'Se cumple al menos un disparador: corresponde pedir la revisión en esta ventana.'
          : ev.variaciones.ipc === null || ev.variaciones.usd === null
            ? `Con los datos cargados no se cumple ningún disparador. Falta ${[ev.variaciones.ipc === null && 'el IPC', ev.variaciones.usd === null && 'el dólar'].filter(Boolean).join(' y ')} para terminar de evaluar.`
            : 'No se cumple ningún disparador: no corresponde pedir la revisión en esta ventana.'}
      </p>

      {!pedido && ev.habilitado && ev.completo && (
        <div className="fila">
          <label>Fecha del pedido
            <input type="date" min={ventana.desde} max={ventana.hasta < hoy ? ventana.hasta : hoy} value={fechaPedido}
              onChange={(e) => setFechaPedido(e.target.value)} />
          </label>
          <button type="button" disabled={!fechaPedidoValida} onClick={() => accion(() => db.pedirAjuste(ev, indices, fechaPedido))}>
            Registrar pedido de revisión
          </button>
          {!fechaPedidoValida && (
            <span className="aviso">
              {estado === 'futura' ? 'La ventana todavía no abrió.' : 'El pedido tiene que estar entre el 1 y el 10, y no puede ser una fecha futura.'}
            </span>
          )}
        </div>
      )}

      {pedido && (
        <div className="fila">
          <span className="aviso">
            Pedido del {fecha(pedido.fechaPedido)} por {pedido.creado.por}
            {pedido.fechaResolucion ? ` · resuelto el ${fecha(pedido.fechaResolucion)}` : ''}.
          </span>
          {pedido.estado === 'solicitado' ? (
            <>
              <label>Fecha de respuesta<input type="date" value={fechaResolucion} onChange={(e) => setFechaResolucion(e.target.value)} /></label>
              <button type="button" onClick={() => accion(() => db.resolverAjuste(pedido.id, 'aprobado', fechaResolucion))}>VMOS aprobó</button>
              <button type="button" className="secundario" onClick={() => accion(() => db.resolverAjuste(pedido.id, 'rechazado', fechaResolucion))}>VMOS rechazó</button>
              <button type="button" className="terciario"
                onClick={() => { if (confirm('¿Borrar el pedido registrado?')) accion(() => db.borrarAjuste(pedido.id)); }}>Borrar pedido</button>
            </>
          ) : (
            <button type="button" className="terciario" onClick={() => accion(() => db.resolverAjuste(pedido.id, 'solicitado', null))}>
              Volver a pendiente
            </button>
          )}
        </div>
      )}
      {error && <p className="aviso error">Error: {error}</p>}
    </div>
  );
}

// ─── Fórmula de ajuste: seguimiento mensual (como el Excel "Formula de ajuste") ──
// Una fila por mes de aplicación desde el comienzo de cómputo: básico (a mano), IPC n-2 y dólar del
// primer día hábil (automáticos), aporte de cada componente contra la base vigente e índice resultante.

function SeguimientoFormula() {
  const hoy = hoyIso();
  const meses = useMemo(() => {
    const lista = [];
    const ultimo = mesMenos(hoy.slice(0, 7), -1); // hasta el mes próximo
    for (let m = CONTRATO_VMOS.inicioComputo; m <= ultimo; m = mesMenos(m, -1)) lista.push(m);
    return lista;
  }, [hoy]);
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState('');
  const pendientes = useRef({});

  async function cargar() {
    try {
      const [indices, series, ajustes, historia] = await Promise.all([
        db.leerIndices(meses),
        db.leerSeriesRango(meses, meses.map((m) => mesMenos(m, 2))),
        db.leerAjustes(),
        db.leerReferencia('historia_ajuste').catch(() => null),
      ]);
      setDatos({ indices, series, ajustes, historia });
    } catch (e) {
      setError(e.message);
    }
  }
  useEffect(() => { cargar(); }, [meses]);

  if (!datos) return <section className="seguimiento">{error ? <p className="aviso error">Error: {error}</p> : 'Cargando…'}</section>;

  const aprobados = datos.ajustes.filter((a) => a.estado === 'aprobado');
  const h = datos.historia;
  const factorHistorico = h && factorAjuste(CONTRATO_VMOS.ajuste.base, h.indices);

  function setMo(mes, valor) {
    const actual = datos.indices[mes] ?? { mo: null, ipc: null, usd: null, paritaria: false };
    const nuevo = { ...actual, mo: valor };
    setDatos((d) => ({ ...d, indices: { ...d.indices, [mes]: nuevo } }));
    clearTimeout(pendientes.current[mes]);
    pendientes.current[mes] = setTimeout(() => {
      const s = datos.series;
      db.guardarIndices(mes, { ...nuevo, ipc: s.ipc[mesMenos(mes, 2)]?.valor ?? nuevo.ipc, usd: s.usd[mes]?.valor ?? nuevo.usd })
        .catch((e) => setError(e.message));
    }, 800);
  }

  return (
    <section className="seguimiento">
      <h1>Fórmula de ajuste.</h1>
      <div className="filete" />
      <p className="aviso">
        Índice = 70 % × Básico/Básico base + 20 % × IPC(-2)/IPC base + 10 % × Dólar/Dólar base. Cada mes se compara contra
        la base vigente (la del contrato, oct-26, hasta que VMOS apruebe un ajuste). El IPC y el dólar se completan solos;
        el básico de Capitán de Ultramar se carga a mano.
      </p>

      <div className="tabla-scroll">
        <table className="tabla-seguimiento">
          <thead>
            <tr>
              <th>Mes</th><th className="n">Básico</th><th className="n">IPC (-2)</th><th className="n">Dólar</th>
              <th className="n">MO 70 %</th><th className="n">IPC 20 %</th><th className="n">Dólar 10 %</th>
              <th className="n">Índice</th><th className="n">Var. IPC</th><th className="n">Var. dólar</th>
              <th className="n">Meses</th><th>¿Se puede pedir?</th>
            </tr>
          </thead>
          <tbody>
            {h && <tr className="historia">
              <td>{nombreMes(h.mes)} <span className="ayuda">precios originales</span></td>
              <td className="n mono con-origen" title="Básico Capitán de Ultramar de marzo 2026 (Excel Formula de ajuste)">{dec(h.indices.mo, 0)}</td>
              <td className="n mono con-origen" title="IPC Nivel General Nacional de enero 2026, INDEC (n-2 de marzo)">{dec(h.indices.ipc, 1)}</td>
              <td className="n mono con-origen" title="Dólar BNA divisa vendedor del 02/03/2026, primer día hábil de marzo">{dec(h.indices.usd, 1)}</td>
              <td colSpan={8} className="ayuda">Paso a oct-26: índice {dec(factorHistorico * 100, 1)} % → precios de la oferta</td>
            </tr>}
            {meses.map((mes) => {
              const guardado = datos.indices[mes] ?? {};
              const ipc = datos.series.ipc[mesMenos(mes, 2)];
              const usd = datos.series.usd[mes];
              const pedido = datos.ajustes.find((a) => a.mes === mes);
              const valores = pedido ? pedido.indices : { mo: guardado.mo, ipc: ipc?.valor ?? guardado.ipc, usd: usd?.valor ?? guardado.usd };
              const ev = evaluarVentana({
                mes, indices: valores, paritaria: !!guardado.paritaria,
                aprobados: aprobados.filter((a) => a.mes !== mes),
              });
              const esBase = mes === ev.base.mes;
              const b = ev.base.indices;
              const aporte = (k, w) => (valores[k] ? `${dec((valores[k] / b[k]) * w * 100, 1)} %` : '—');
              return (
                <tr key={mes} className={esBase ? 'base' : ''}>
                  <td>{nombreMes(mes)}{esBase && <span className="chip">Base</span>}</td>
                  <td className="n con-origen" title={esBase && ev.base.origen === 'contrato' ? origenBase(ev.base, 'mo') : origenActual(mes, 'mo')}>
                    {esBase && ev.base.origen === 'contrato'
                      ? <span className="mono">{dec(b.mo, 0)}</span>
                      : <input type="number" step="any" min="0" className="mono" value={guardado.mo ?? ''} disabled={!!pedido}
                          placeholder="cargar" onChange={(e) => setMo(mes, e.target.value === '' ? null : Number(e.target.value))} />}
                  </td>
                  <td className="n mono con-origen" title={esBase && ev.base.origen === 'contrato' ? origenBase(ev.base, 'ipc') : origenActual(mes, 'ipc', ipc, usd)}>
                    {esBase && ev.base.origen === 'contrato' ? dec(b.ipc, 1) : ipc ? dec(ipc.valor, 1) : <span className="ayuda">{nombreMes(mesMenos(mes, 2))}: pendiente</span>}
                  </td>
                  <td className="n mono con-origen" title={esBase && ev.base.origen === 'contrato' ? origenBase(ev.base, 'usd') : origenActual(mes, 'usd', ipc, usd)}>
                    {esBase && ev.base.origen === 'contrato' ? dec(b.usd, 1) : usd ? dec(usd.valor, 1) : <span className="ayuda">pendiente</span>}
                  </td>
                  <td className="n mono">{esBase ? '70,0 %' : aporte('mo', 0.7)}</td>
                  <td className="n mono">{esBase ? '20,0 %' : aporte('ipc', 0.2)}</td>
                  <td className="n mono">{esBase ? '10,0 %' : aporte('usd', 0.1)}</td>
                  <td className="n mono fuerte">{esBase ? '100,0 %' : ev.completo ? `${dec(ev.factor * 100, 1)} %` : '—'}</td>
                  <td className="n mono">{esBase ? '—' : variacion(ev.variaciones.ipc)}</td>
                  <td className="n mono">{esBase ? '—' : variacion(ev.variaciones.usd)}</td>
                  <td className="n mono">{ev.mesesDesdeBase}</td>
                  <td>
                    {pedido ? <span className={`chip pedido-${pedido.estado}`}>{ESTADO_PEDIDO[pedido.estado]}</span>
                      : esBase ? '—'
                      : ev.motivos.length ? <span className="chip estado-abierta">Sí · {ev.motivos.map((m) => MOTIVOS[m]).join(', ')}</span>
                      : 'No'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="aviso">
        La variación del IPC y del dólar se calcula aunque falte el básico. El pedido y la respuesta de VMOS se registran en la
        facturación que incluye los días 1 a 10 de ese mes.
      </p>
      {error && <p className="aviso error">Error: {error}</p>}
    </section>
  );
}

const MOTIVOS = { ipc: 'IPC > 15 %', usd: 'dólar > 15 %', paritaria: 'acuerdo gremial', plazo: '6 meses' };

// ─── Inicio en cajitas ───────────────────────────────────────────────────────

// Arriba el análisis (Resultado y Dashboards); abajo los módulos donde se carga la información.
const ANALISIS = [
  { id: 'resultado', nombre: 'Resultado', desc: 'P&L mes a mes: real y proyectado' },
  { id: 'dashboards', nombre: 'Dashboards', desc: 'Cobranza y vencidos, KPIs, resultado, costos y ajuste' },
];
const MODULOS = [
  { id: 'facturaciones', nombre: 'Facturación', desc: 'Un mes por cajita: certificación, proforma, factura y cobro' },
  { id: 'formula', nombre: 'Fórmula de ajuste', desc: 'Índices, base y disparadores del Anexo II' },
  { id: 'sueldos', nombre: 'Sueldos', desc: 'Capitanes en relación de dependencia, mes a mes' },
  { id: 'desempeno', nombre: 'Desempeño', desc: 'Evaluación semestral 360° y bono de los capitanes' },
  { id: 'operacion', nombre: 'Operación', desc: 'Compras y reembolsables: transporte, combustible, vivienda, EPP, Sergio' },
  { id: 'vehiculo', nombre: 'Vehículo', desc: 'Camioneta: amortización, póliza, services, patente, combustible' },
  { id: 'administracion', nombre: 'Administración', desc: 'Sistemas de sueldos y contable, telefonía, licencias, honorarios' },
  { id: 'upselling', nombre: 'Up selling', desc: 'Trabajos que se cobran aparte (ingreso y costo) y reembolsables' },
  { id: 'xubio', nombre: 'Xubio', desc: 'Compras del proyecto y configuración para enviar las proformas' },
  { id: 'seguros', nombre: 'Seguros', desc: 'RC y E&O: prima anual en cuotas, facturadas con los ítems 1a–1c' },
];
const ACTIVOS = ['dashboards', 'facturaciones', 'formula', 'resultado', 'sueldos', 'desempeno', 'operacion', 'vehiculo', 'administracion', 'seguros', 'upselling', 'xubio'];

function Inicio({ onAbrir, soloLectura }) {
  return (
    <main>
      <section className="encabezado">
        <div>
          <div className="overline">VMOS · Terminal Punta Colorada</div>
          <h1>Loading Masters.</h1>
          <div className="filete" />
        </div>
      </section>
      <div className="cajitas analisis">
        {ANALISIS.map((m) => <Cajita key={m.id} modulo={m} onAbrir={onAbrir} />)}
      </div>
      {soloLectura ? (
        <p className="ayuda">Acceso de solo lectura: resultado y dashboards del contrato.</p>
      ) : (
        <>
          <div className="overline grupo-cajitas">Gestión</div>
          <div className="cajitas">
            {MODULOS.map((m) => <Cajita key={m.id} modulo={m} onAbrir={onAbrir} />)}
          </div>
        </>
      )}
    </main>
  );
}

function Cajita({ modulo: m, onAbrir }) {
  return ACTIVOS.includes(m.id) ? (
    <button type="button" className="cajita" onClick={() => onAbrir(m.id)}>
      <span className="cajita-nombre">{m.nombre}</span>
      <span className="cajita-desc">{m.desc}</span>
    </button>
  ) : (
    <div className="cajita apagada">
      <span className="cajita-nombre">{m.nombre}</span>
      <span className="cajita-desc">{m.desc}</span>
      <span className="cajita-dato">A armar</span>
    </div>
  );
}

// ─── Resultado: P&L mes a mes ────────────────────────────────────────────────

// Columnas que suman (el resto son costos y se muestran en negativo).
const POSITIVOS_PNL = ['ingresoContrato', 'upselling', 'bruto', 'generacion'];
const COLUMNAS_PNL = [
  ['ingresoContrato', 'Ingresos contrato'],
  ['upselling', 'Up selling (neto)'],
  ['capitanes', 'Capitanes'],
  ['operacionTotal', 'Operación (incl. Sergio)'],
  ['polizas', 'Seguros (pólizas)'],
  ['estructura', 'Administración'],
  ['vehiculo', 'Vehículo'],
  ['impuestos', 'Imprev. e impuestos'],
  ['bruto', 'Resultado bruto'],
  ['participacion', 'Particip. Sergio (provisión)'],
  ['generacion', 'Generación TM'],
];

function Resultado() {
  const { datos, error } = useContrato();
  const [filtro, setFiltro] = useState('todo');
  const [moneda, setMoneda] = useState('ars');
  const [anio, setAnio] = useState('total');

  if (!datos) return <main>{error ? <p className="aviso error">Error: {error}</p> : 'Cargando…'}</main>;

  // Cada período va al año de su mes (noviembre 2026 incluye los días de octubre).
  const anios = [...new Set(datos.filas.map((f) => f.mes.slice(0, 4)))];
  const filas = datos.filas
    .filter((f) => filtro !== 'actuales' || f.real)
    .filter((f) => anio === 'total' || f.mes.startsWith(anio));
  const conv = (f, k) => (moneda === 'usd' ? f[k] / f.fx : f[k]);
  const total = (k) => filas.reduce((s, f) => s + conv(f, k), 0);
  const formato = (x) => {
    const r = Math.round(x);
    if (r === 0) return '—';
    return `${r < 0 ? '−' : ''}${moneda === 'usd' ? 'USD' : '$'} ${dec(Math.abs(r), 0)}`;
  };
  const sinFecha = datos.personal.filter((p) => !p.inicio);
  const activos = datos.personal.filter((p) => p.inicio);

  return (
    <main>
      <section className="encabezado">
        <div>
          <h1>Resultado.</h1>
          <div className="filete" />
          <p className="aviso">
            Mes a mes durante el contrato. Los meses facturados toman la factura; el resto es proyección con el factor y los
            precios vigentes. Los costos son proyectados hasta que se carguen los módulos de Sueldos, Operación y demás.
          </p>
        </div>
        <div className="filtros">
          <div className="segmentado">
            <button type="button" className={filtro === 'actuales' ? 'activo' : ''} onClick={() => setFiltro('actuales')}>Actuales</button>
            <button type="button" className={filtro === 'todo' ? 'activo' : ''} onClick={() => setFiltro('todo')}>Actuales + proyectados</button>
          </div>
          <div className="segmentado">
            {anios.map((a) => <button key={a} type="button" className={anio === a ? 'activo' : ''} onClick={() => setAnio(a)}>{a}</button>)}
            <button type="button" className={anio === 'total' ? 'activo' : ''} onClick={() => setAnio('total')}>Total</button>
          </div>
          <div className="segmentado">
            <button type="button" className={moneda === 'ars' ? 'activo' : ''} onClick={() => setMoneda('ars')}>ARS</button>
            <button type="button" className={moneda === 'usd' ? 'activo' : ''} onClick={() => setMoneda('usd')}>USD</button>
          </div>
        </div>
      </section>

      <div className="tabla-scroll">
        <table className="tabla-pnl">
          <thead>
            <tr><th>Mes</th>{COLUMNAS_PNL.map(([k, n]) => <th key={k} className="n">{n}</th>)}</tr>
          </thead>
          <tbody>
            {filas.length === 0 && <tr><td colSpan={COLUMNAS_PNL.length + 1} className="aviso">Todavía no hay meses facturados.</td></tr>}
            {filas.map((f) => (
              <tr key={f.mes} className={f.real ? '' : 'proyectado'}>
                <td><span className={`bolita ${ESTADO_MES[f.estado].color}`} title={ESTADO_MES[f.estado].texto} /> {f.nombre}</td>
                {COLUMNAS_PNL.map(([k]) => (
                  <td key={k} className={`n mono ${k === 'generacion' ? 'fuerte' : ''}`}>
                    {formato(POSITIVOS_PNL.includes(k) ? conv(f, k) : -conv(f, k))}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          {filas.length > 0 && (
            <tfoot>
              <tr>
                <td>Total{anio !== 'total' && ` ${anio}`} {filtro === 'actuales' ? 'facturado' : `(${filas.length} meses)`}</td>
                {COLUMNAS_PNL.map(([k]) => (
                  <td key={k} className="n mono">{formato(POSITIVOS_PNL.includes(k) ? total(k) : -total(k))}</td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      <div className="notas-pnl">
        <p className="aviso">
          Capitanes en la proyección: {activos.map((p) => `${p.nombre.split(',')[0]} (${p.rol === 'senior' ? 'Sr' : 'Jr'}, desde ${fecha(p.inicio)})`).join(', ')}.
          {sinFecha.length > 0 && ` Sin fecha de ingreso, fuera de la proyección: ${sinFecha.map((p) => p.nombre).join(', ')}.`}
        </p>
        <p className="aviso">
          {datos.inicios.operacionPlena && `Operación plena desde ${fecha(datos.inicios.operacionPlena)}: en los meses sin facturación cargada, tarifa y fijo de Sergio al 100 %. `}
          Seguros (ítems 1a–1c y pólizas): {datos.inicios.seguros ? `desde ${fecha(datos.inicios.seguros)}` : 'todavía no arrancaron, no se incluyen'}.
          {moneda === 'usd' && ' En USD se usa el dólar BNA del primer día hábil de cada mes (o el último conocido para los meses futuros).'}
        </p>
      </div>

      <ParticipacionAnual filas={datos.filas} moneda={moneda} formato={formato} />
    </main>
  );
}

// ─── Sueldos: un mes por cajita, desde octubre 2026 ──────────────────────────
// Cada mes muestra el costo proyectado de cada capitán (proporcional a los días activos) y permite
// cargar lo real liquidado y la fecha de pago. Lo real reemplaza a lo proyectado en el P&L.

const ESTADO_SUELDO = {
  pagado: { color: 'verde', texto: 'Liquidado y pagado' },
  liquidado: { color: 'amarilla', texto: 'Liquidado, falta pagar' },
  proyeccion: { color: 'gris', texto: 'Proyección' },
};
const estadoSueldo = (mes) => {
  const filas = Object.values(mes.reales);
  if (!filas.length) return 'proyeccion';
  const activos = mes.costo.porPersona.length;
  return filas.filter((f) => f.pagado_el).length >= Math.max(activos, filas.length) ? 'pagado' : 'liquidado';
};

function Sueldos() {
  const { datos, error, recargar } = useContrato();
  const [abierto, setAbierto] = useState(null);
  const hoy = hoyIso();

  if (!datos) return <main>{error ? <p className="aviso error">Error: {error}</p> : 'Cargando…'}</main>;
  const meses = datos.mesesSueldos;

  if (abierto) {
    const mes = meses.find((m) => m.mes === abierto);
    return (
      <main>
        <button type="button" className="terciario volver-meses" onClick={() => { setAbierto(null); recargar(); }}>← Volver a los meses</button>
        <SueldoMes mes={mes} onCambio={recargar} />
      </main>
    );
  }

  return (
    <main>
      <section className="encabezado">
        <div>
          <h1>Sueldos.</h1>
          <div className="filete" />
          <p className="aviso">Capitanes en relación de dependencia, un mes por cajita. Octubre 2026 es proporcional del 26 al 31.</p>
        </div>
        <div className="leyenda">
          {Object.values(ESTADO_SUELDO).map((e) => <span key={e.color}><span className={`bolita ${e.color}`} /> {e.texto}</span>)}
        </div>
      </section>

      <Capitanes personal={datos.personal} onCambio={recargar} />

      <div className="meses">
        {meses.map((m) => {
          const disponible = m.desde <= hoy;
          const e = ESTADO_SUELDO[estadoSueldo(m)];
          return (
            <button key={m.mes} type="button" className={`mes-card ${Object.keys(m.reales).length ? 'cargada' : ''}`} disabled={!disponible}
              title={disponible ? '' : `Se habilita el ${fecha(m.desde)}`} onClick={() => setAbierto(m.mes)}>
              <span className="mes-fila"><span className="mes-n mono">{String(m.n).padStart(2, '0')}</span><span className={`bolita ${e.color}`} title={e.texto} /></span>
              <span className="mes-nombre">{m.nombre}</span>
              <span className="mes-fechas mono">{fecha(m.desde)} – {fecha(m.hasta)}</span>
              <span className={`mes-monto mono ${m.costo.conReales ? '' : 'proyectado'}`}>{millones(m.costo.total)}</span>
            </button>
          );
        })}
      </div>
    </main>
  );
}

// Capitanes y vacantes: fechas de ingreso y egreso (sin fecha de ingreso no entran en la proyección).
function Capitanes({ personal, onCambio }) {
  const [error, setError] = useState('');
  async function cambiar(id, campo, valor) {
    setError('');
    try {
      await db.actualizarPersona(id, { [campo]: valor || null });
      onCambio();
    } catch (e) {
      setError(e.message);
    }
  }
  return (
    <section className="tarjeta capitanes">
      <div className="overline">Capitanes</div>
      <div className="tabla-scroll">
        <table className="tabla-ajuste">
          <thead><tr><th>Nombre</th><th>Rol</th><th>Ingreso</th><th>Egreso</th><th>Notas</th></tr></thead>
          <tbody>
            {personal.map((p) => (
              <tr key={p.id} className={p.inicio ? '' : 'sin-fecha'}>
                <td>{p.nombre}</td>
                <td>{p.rol === 'senior' ? 'Senior' : 'Junior'}</td>
                <td><input type="date" value={p.inicio ?? ''} onChange={(e) => cambiar(p.id, 'inicio', e.target.value)} /></td>
                <td><input type="date" value={p.fin ?? ''} min={p.inicio ?? undefined} onChange={(e) => cambiar(p.id, 'fin', e.target.value)} /></td>
                <td className="ayuda">{p.inicio ? p.notas : 'Sin fecha de ingreso: no entra en la proyección.'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {error && <p className="aviso error">Error: {error}</p>}
    </section>
  );
}

const CAMPOS_REAL = [
  ['bruto_ars', 'Bruto liquidado'],
  ['cargas_ars', 'Cargas (F.931)'],
  ['osde_ars', 'OSDE'],
  ['bono_ars', 'Bono'],
  ['otros_ars', 'Otros'],
];

function SueldoMes({ mes, onCambio }) {
  const [reales, setReales] = useState(mes.reales);
  const [error, setError] = useState('');
  const pendientes = useRef({});
  const total = (f) => CAMPOS_REAL.reduce((s, [k]) => s + (Number(f?.[k]) || 0), 0);

  function cambiar(personaId, campo, valor) {
    const fila = { ...(reales[personaId] ?? {}), [campo]: valor };
    setReales((r) => ({ ...r, [personaId]: fila }));
    clearTimeout(pendientes.current[personaId]);
    pendientes.current[personaId] = setTimeout(() => {
      const valores = Object.fromEntries(CAMPOS_REAL.map(([k]) => [k, Number(fila[k]) || 0]));
      db.guardarSueldo(mes.mes, personaId, { ...valores, pagado_el: fila.pagado_el || null })
        .then(onCambio).catch((e) => setError(e.message));
    }, 800);
  }

  async function volverAProyectado(personaId) {
    clearTimeout(pendientes.current[personaId]);
    try {
      await db.borrarSueldo(mes.mes, personaId);
      setReales((r) => { const x = { ...r }; delete x[personaId]; return x; });
      onCambio();
    } catch (e) {
      setError(e.message);
    }
  }

  const proyectadoTotal = mes.costo.porPersona.reduce((s, x) => s + x.proyectado, 0);
  const realTotal = mes.costo.porPersona.reduce((s, x) => s + (reales[x.persona.id] ? total(reales[x.persona.id]) : x.proyectado), 0);

  return (
    <>
      <section className="encabezado">
        <div>
          <h1 className="capitalizar">{mes.nombre}.</h1>
          <div className="periodo mono">{fecha(mes.desde)} – {fecha(mes.hasta)}</div>
          <div className="filete" />
        </div>
      </section>
      <p className="aviso">
        Proyectado = costo para la empresa según la oferta firmada (bruto, licencia, SAC, cargas, OSDE y bono), proporcional a
        los días del mes. Cargá lo real de la liquidación: reemplaza a lo proyectado en el P&L.
      </p>
      <div className="tabla-scroll">
        <table className="tabla-sueldos">
          <thead>
            <tr>
              <th>Capitán</th><th className="n">Días</th><th className="n">Proyectado</th>
              {CAMPOS_REAL.map(([k, n]) => <th key={k} className="n">{n}</th>)}
              <th className="n">Total real</th><th>Pagado el</th><th />
            </tr>
          </thead>
          <tbody>
            {mes.costo.porPersona.map((x) => {
              const f = reales[x.persona.id];
              return (
                <tr key={x.persona.id}>
                  <td>{x.persona.nombre}<span className="ayuda"> · {x.persona.rol === 'senior' ? 'Sr' : 'Jr'}</span></td>
                  <td className="n mono">{Math.round(x.meq * diasDelMes(mes.desde))}</td>
                  <td className="n mono con-origen" title={`Remuneración ${pesos(x.detalle.remuneracion)} · cargas ${pesos(x.detalle.cargas)} · OSDE ${pesos(x.detalle.osde)} (mes completo, antes del bono)`}>
                    {pesos(x.proyectado)}
                  </td>
                  {CAMPOS_REAL.map(([k]) => (
                    <td key={k} className="n">
                      <input type="number" step="any" min="0" className="mono" value={f?.[k] || ''} placeholder="—"
                        onChange={(e) => cambiar(x.persona.id, k, e.target.value)} />
                    </td>
                  ))}
                  <td className="n mono fuerte">{f ? pesos(total(f)) : '—'}</td>
                  <td><input type="date" value={f?.pagado_el ?? ''} onChange={(e) => cambiar(x.persona.id, 'pagado_el', e.target.value)} /></td>
                  <td>{f && <button type="button" className="terciario chico" onClick={() => volverAProyectado(x.persona.id)}>Usar proyectado</button>}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={2}>Total del mes</td>
              <td className="n mono">{pesos(proyectadoTotal)}</td>
              <td colSpan={CAMPOS_REAL.length} />
              <td className="n mono">{pesos(realTotal)}</td>
              <td colSpan={2} className="ayuda">{Object.keys(reales).length ? 'real donde está cargado' : 'todo proyectado'}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      {error && <p className="aviso error">Error: {error}</p>}
    </>
  );
}

// Participación de Sergio: se provisiona mes a mes en el P&L, se cierra por año calendario y se paga con
// el cierre de balance. Las fechas de pago se guardan en referencias.pagos_participacion.
function ParticipacionAnual({ filas, moneda, formato }) {
  const [pagos, setPagos] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    db.leerReferencia('pagos_participacion').then((v) => setPagos(v ?? {})).catch((e) => setError(e.message));
  }, []);

  const enMoneda = filas.map((f) => ({ ...f, participacion: moneda === 'usd' ? f.participacion / f.fx : f.participacion }));
  const anios = participacionPorAnio(enMoneda);

  async function pagar(anio, fechaPago) {
    const nuevos = { ...pagos };
    if (fechaPago) nuevos[anio] = fechaPago; else delete nuevos[anio];
    setPagos(nuevos);
    try {
      await db.guardarReferencia('pagos_participacion', nuevos, 'Fecha de pago de la participación anual de Sergio (cierre de balance)');
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <section className="participacion">
      <div className="overline">Participación de Sergio por año</div>
      <p className="aviso">Se devenga mes a mes (provisión en el P&L), se cierra por año calendario y se paga con el cierre de balance.</p>
      <div className="tabla-scroll">
        <table className="tabla-ajuste">
          <thead>
            <tr><th>Año</th><th>Período</th><th className="n">Meses</th><th className="n">Devengado real</th><th className="n">Proyectado</th><th className="n">Total del año</th><th>Pagado el</th></tr>
          </thead>
          <tbody>
            {anios.map((a) => (
              <tr key={a.anio} className={pagos?.[a.anio] ? 'cumple' : ''}>
                <td className="mono">{a.anio}</td>
                <td className="mono">{fecha(a.desde)} – {fecha(a.hasta)}</td>
                <td className="n mono">{a.meses}</td>
                <td className="n mono">{formato(a.real)}</td>
                <td className="n mono">{formato(a.proyectado)}</td>
                <td className="n mono fuerte">{formato(a.devengado)}</td>
                <td>
                  <input type="date" value={pagos?.[a.anio] ?? ''} disabled={pagos === null || a.hasta > hoyIso()}
                    title={a.hasta > hoyIso() ? `El año cierra el ${fecha(a.hasta)}` : ''} onChange={(e) => pagar(a.anio, e.target.value)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {error && <p className="aviso error">Error: {error}</p>}
    </section>
  );
}

// ─── Desempeño: evaluación semestral y bono ──────────────────────────────────
// Un semestre por cajita. Por capitán: performance (promedio de reviews 360°), presentismo y HSE,
// ponderados según la base; el cumplimiento define el bono del semestre (proporcional a los días).

const RELACIONES = { supervisor: 'Supervisor', par: 'Par', cliente: 'Cliente (VMOS)', autoevaluacion: 'Autoevaluación', otro: 'Otro' };
const ESTADO_SEMESTRE = {
  pagado: { color: 'verde', texto: 'Evaluado y bono pagado' },
  cerrado: { color: 'amarilla', texto: 'Evaluado, bono a pagar' },
  abierto: { color: 'gris', texto: 'Pendiente' },
};

function useDesempeno() {
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  useEffect(() => {
    Promise.all([db.leerEscenarios(), db.leerPersonal(), db.leerEvaluaciones(), db.leerReferencia('evaluacion'),
      db.leerDolarPorMes(CONTRATO_VMOS.inicioServicio.slice(0, 7))])
      .then(([escenarios, personal, evaluaciones, config, dolar]) => {
        const meses = escenarios.esperado?.supuestos?.mesesContrato;
        if (!meses || !config?.pesos) throw new Error('Faltan los supuestos del contrato o la ponderación de la evaluación');
        setDatos({ semestres: semestresContrato(meses), personal, evaluaciones, pesos: config.pesos, fx: dolar.ultimo });
      })
      .catch((e) => setError(e.message));
  }, [version]);
  return { datos, error, recargar: () => setVersion((v) => v + 1) };
}

const activosEn = (semestre, personal) => personal.filter((p) => fraccionSemestre(semestre, p) > 0);
function estadoSemestre(semestre, personal, evaluaciones) {
  const activos = activosEn(semestre, personal);
  const evs = activos.map((p) => evaluaciones[semestre.clave]?.[p.id]?.evaluacion);
  if (!activos.length || evs.some((e) => !e?.cerrada)) return 'abierto';
  return evs.every((e) => e.bono_pagado_el) ? 'pagado' : 'cerrado';
}

function Desempeno() {
  const { datos, error, recargar } = useDesempeno();
  const [abierto, setAbierto] = useState(null);
  const hoy = hoyIso();
  if (!datos) return <main>{error ? <p className="aviso error">Error: {error}</p> : 'Cargando…'}</main>;

  if (abierto) {
    const semestre = datos.semestres.find((s) => s.clave === abierto);
    return (
      <main>
        <button type="button" className="terciario volver-meses" onClick={() => { setAbierto(null); recargar(); }}>← Volver a los semestres</button>
        <SemestreDesempeno semestre={semestre} datos={datos} onCambio={recargar} />
      </main>
    );
  }

  const p = datos.pesos;
  return (
    <main>
      <section className="encabezado">
        <div>
          <h1>Desempeño.</h1>
          <div className="filete" />
          <p className="aviso">
            Evaluación semestral de cada capitán, atada al bono que se paga por semestre: performance {dec(p.performance * 100, 0)} %
            (reviews 360°: supervisor, pares, cliente y autoevaluación), presentismo {dec(p.presentismo * 100, 0)} % y
            HSE {dec(p.hse * 100, 0)} %. El bono es proporcional a los días trabajados en el semestre.
          </p>
        </div>
        <div className="leyenda">
          {Object.values(ESTADO_SEMESTRE).map((e) => <span key={e.color}><span className={`bolita ${e.color}`} /> {e.texto}</span>)}
        </div>
      </section>
      <div className="meses">
        {datos.semestres.map((s) => {
          const disponible = s.desde <= hoy;
          const e = ESTADO_SEMESTRE[estadoSemestre(s, datos.personal, datos.evaluaciones)];
          const maximo = activosEn(s, datos.personal).reduce((t, pe) => t + bonoSemestre(pe, s, 1).maximo, 0);
          return (
            <button key={s.clave} type="button" className="mes-card" disabled={!disponible}
              title={disponible ? '' : `Se habilita el ${fecha(s.desde)}`} onClick={() => setAbierto(s.clave)}>
              <span className="mes-fila"><span className="mes-n mono">{s.clave}</span><span className={`bolita ${e.color}`} title={e.texto} /></span>
              <span className="mes-nombre">{s.nombre}</span>
              <span className="mes-fechas mono">{fecha(s.desde)} – {fecha(s.hasta)}</span>
              <span className="mes-monto mono proyectado">Bono máx. USD {dec(maximo, 0)}</span>
            </button>
          );
        })}
      </div>
    </main>
  );
}

function SemestreDesempeno({ semestre, datos, onCambio }) {
  const activos = activosEn(semestre, datos.personal);
  return (
    <>
      <section className="encabezado">
        <div>
          <h1>{semestre.nombre}.</h1>
          <div className="periodo mono">{fecha(semestre.desde)} – {fecha(semestre.hasta)}</div>
          <div className="filete" />
        </div>
      </section>
      {activos.length === 0 && <p className="aviso">No hay capitanes activos en este semestre.</p>}
      {activos.map((p) => (
        <EvaluacionPersona key={p.id} persona={p} semestre={semestre} datos={datos} actual={datos.evaluaciones[semestre.clave]?.[p.id]} onCambio={onCambio} />
      ))}
    </>
  );
}

function EvaluacionPersona({ persona, semestre, datos, actual, onCambio }) {
  const [ev, setEv] = useState(actual?.evaluacion ?? { presentismo: null, hse: null, cerrada: false, bono_pagado_el: null, bono_pagado_ars: null });
  const [reviews, setReviews] = useState(actual?.reviews ?? []);
  const [nueva, setNueva] = useState({ evaluador: '', relacion: 'supervisor', puntaje: '', comentario: '' });
  const [error, setError] = useState('');
  const pendiente = useRef(null);

  const c = cumplimiento(ev, reviews, datos.pesos);
  const bono = bonoSemestre(persona, semestre, c.total);
  const cerrada = Boolean(ev.cerrada);

  async function asegurar() {
    if (ev.id) return ev.id;
    const fila = await db.guardarEvaluacion(persona.id, semestre.clave, {});
    setEv((x) => ({ ...x, id: fila.id }));
    return fila.id;
  }

  function cambiar(cambios, inmediato = false) {
    const nuevo = { ...ev, ...cambios };
    setEv(nuevo);
    clearTimeout(pendiente.current);
    const guardar = () => db.guardarEvaluacion(persona.id, semestre.clave, {
      presentismo: nuevo.presentismo, hse: nuevo.hse, cerrada: Boolean(nuevo.cerrada),
      bono_pagado_el: nuevo.bono_pagado_el || null, bono_pagado_ars: nuevo.bono_pagado_ars ?? null,
    }).then((f) => setEv((x) => ({ ...x, id: f.id }))).then(onCambio).catch((e) => setError(e.message));
    if (inmediato) guardar(); else pendiente.current = setTimeout(guardar, 800);
  }

  async function agregar() {
    setError('');
    const puntaje = Number(nueva.puntaje);
    if (!nueva.evaluador.trim() || !(puntaje >= 0 && puntaje <= 100) || nueva.puntaje === '') {
      setError('Completá quién evalúa y un puntaje de 0 a 100.');
      return;
    }
    try {
      const id = await asegurar();
      const r = await db.agregarReview(id, { ...nueva, evaluador: nueva.evaluador.trim(), puntaje });
      setReviews((rs) => [...rs, { ...r, puntaje: Number(r.puntaje) }]);
      setNueva({ evaluador: '', relacion: nueva.relacion, puntaje: '', comentario: '' });
    } catch (e) {
      setError(e.message);
    }
  }

  async function quitar(id) {
    try {
      await db.borrarReview(id);
      setReviews((rs) => rs.filter((r) => r.id !== id));
    } catch (e) {
      setError(e.message);
    }
  }

  const pct = (x) => (x === null || x === undefined ? '—' : `${dec(x, 1)} %`);
  const numero = (k) => (
    <input type="number" min="0" max="100" step="any" className="mono" value={ev[k] ?? ''} disabled={cerrada}
      onChange={(e) => cambiar({ [k]: e.target.value === '' ? null : Math.min(100, Math.max(0, Number(e.target.value))) })} />
  );

  return (
    <section className="tarjeta evaluacion">
      <div className="ventana-cabeza">
        <div>
          <div className="ventana-titulo">{persona.nombre}</div>
          <div className="aviso">{persona.rol === 'senior' ? 'Senior' : 'Junior'} · {dec(fraccionSemestre(semestre, persona) * 100, 0)} % del semestre trabajado</div>
        </div>
        <div className="resumen-eval">
          <div><span className="etiqueta">Cumplimiento</span> <span className="mono fuerte">{c.completo ? pct(c.total * 100) : 'incompleto'}</span></div>
          <div><span className="etiqueta">Bono</span> <span className="mono fuerte">USD {dec(bono.aPagar, 0)}</span> <span className="ayuda">de USD {dec(bono.maximo, 0)}</span></div>
          {datos.fx && <div className="ayuda">≈ {pesos(bono.aPagar * datos.fx)} al dólar de hoy (se liquida al del día hábil anterior al pago)</div>}
        </div>
      </div>

      <div className="columnas eval-columnas">
        <div>
          <div className="etiqueta">Performance · reviews 360° · {pct(c.performance)} <span className="ayuda">(peso {dec(datos.pesos.performance * 100, 0)} %)</span></div>
          <table className="tabla-ajuste">
            <tbody>
              {reviews.map((r) => (
                <tr key={r.id}>
                  <td>{r.evaluador}<span className="ayuda"> · {RELACIONES[r.relacion]}</span>{r.comentario && <div className="ayuda">{r.comentario}</div>}</td>
                  <td className="n mono">{dec(r.puntaje, 0)}</td>
                  <td className="n">{!cerrada && <button type="button" className="terciario chico" onClick={() => quitar(r.id)}>Quitar</button>}</td>
                </tr>
              ))}
              {reviews.length === 0 && <tr><td className="ayuda" colSpan={3}>Todavía no hay reviews.</td></tr>}
            </tbody>
          </table>
          {!cerrada && (
            <div className="campos nueva-review">
              <label>Quién evalúa<input value={nueva.evaluador} onChange={(e) => setNueva({ ...nueva, evaluador: e.target.value })} /></label>
              <label>Relación
                <select value={nueva.relacion} onChange={(e) => setNueva({ ...nueva, relacion: e.target.value })}>
                  {Object.entries(RELACIONES).map(([k, n]) => <option key={k} value={k}>{n}</option>)}
                </select>
              </label>
              <label>Puntaje (0–100)<input type="number" min="0" max="100" className="corto" value={nueva.puntaje} onChange={(e) => setNueva({ ...nueva, puntaje: e.target.value })} /></label>
              <label className="ancho">Comentario<input value={nueva.comentario} onChange={(e) => setNueva({ ...nueva, comentario: e.target.value })} /></label>
              <button type="button" className="secundario" onClick={agregar}>Agregar review</button>
            </div>
          )}
        </div>
        <div className="campos eval-campos">
          <label>Presentismo (%) <span className="ayuda">peso {dec(datos.pesos.presentismo * 100, 0)} %</span>{numero('presentismo')}</label>
          <label>HSE (%) <span className="ayuda">peso {dec(datos.pesos.hse * 100, 0)} %</span>{numero('hse')}</label>
          <label className="check">
            <input type="checkbox" checked={cerrada} disabled={!c.completo && !cerrada} onChange={(e) => cambiar({ cerrada: e.target.checked }, true)} />
            Evaluación cerrada
          </label>
          <label>Bono pagado el<input type="date" value={ev.bono_pagado_el ?? ''} disabled={!cerrada} onChange={(e) => cambiar({ bono_pagado_el: e.target.value || null }, true)} /></label>
          <label>Monto pagado (ARS)<input type="number" min="0" step="any" className="mono" value={ev.bono_pagado_ars ?? ''} disabled={!cerrada}
            onChange={(e) => cambiar({ bono_pagado_ars: e.target.value === '' ? null : Number(e.target.value) })} /></label>
        </div>
      </div>
      {error && <p className="aviso error">{error}</p>}
    </section>
  );
}

// ─── Operación: gastos por mes (compras y reembolsables) ─────────────────────
// Un mes por cajita desde octubre 2026. Cada gasto tiene rubro y tipo (Compra o Reembolsable). Lo
// cargado reemplaza a la proyección del mes en el P&L; los reembolsables se pasan a la facturación (1d).

const ESTADO_GASTOS = {
  pagado: { color: 'verde', texto: 'Gastos cargados y pagados' },
  pendiente: { color: 'amarilla', texto: 'Gastos con pagos pendientes' },
  proyeccion: { color: 'gris', texto: 'Proyección' },
};
const estadoGastos = (r) => (!r?.cantidad ? 'proyeccion' : r.pendientesDePago ? 'pendiente' : 'pagado');

function Operacion() {
  const { datos, error, recargar } = useContrato();
  const [abierto, setAbierto] = useState(null);
  const hoy = hoyIso();
  if (!datos) return <main>{error ? <p className="aviso error">Error: {error}</p> : 'Cargando…'}</main>;

  if (abierto) {
    const mes = datos.mesesOperacion.find((m) => m.mes === abierto);
    return (
      <main>
        <button type="button" className="terciario volver-meses" onClick={() => { setAbierto(null); recargar(); }}>← Volver a los meses</button>
        <GastosMes mes={mes} datos={datos} onCambio={recargar} />
      </main>
    );
  }

  return (
    <main>
      <section className="encabezado">
        <div>
          <h1>Operación.</h1>
          <div className="filete" />
          <p className="aviso">
            Gastos del servicio, un mes por cajita. Cada gasto es una Compra (costo de Terra Mare) o un Reembolsable (se le
            factura a VMOS con el 10 % del ítem 1d). Los honorarios de Sergio van como rubro propio.
          </p>
        </div>
        <div className="leyenda">
          {Object.values(ESTADO_GASTOS).map((e) => <span key={e.color}><span className={`bolita ${e.color}`} /> {e.texto}</span>)}
        </div>
      </section>
      <div className="meses">
        {datos.mesesOperacion.map((m) => {
          const disponible = m.desde <= hoy;
          const e = ESTADO_GASTOS[estadoGastos(m.resumen)];
          const cargado = m.resumen?.cantidad > 0;
          return (
            <button key={m.mes} type="button" className={`mes-card ${cargado ? 'cargada' : ''}`} disabled={!disponible}
              title={disponible ? '' : `Se habilita el ${fecha(m.desde)}`} onClick={() => setAbierto(m.mes)}>
              <span className="mes-fila"><span className="mes-n mono">{String(m.n).padStart(2, '0')}</span><span className={`bolita ${e.color}`} title={e.texto} /></span>
              <span className="mes-nombre">{m.nombre}</span>
              <span className="mes-fechas mono">{fecha(m.desde)} – {fecha(m.hasta)}</span>
              <span className={`mes-monto mono ${cargado ? '' : 'proyectado'}`}>
                {millones(cargado ? m.resumen.total : m.proyectado.operacion + m.proyectado.sergio)}
              </span>
            </button>
          );
        })}
      </div>
    </main>
  );
}

const gastoVacio = (mes, fechaDefecto) => ({
  mes: mes.mes, fecha: fechaDefecto, rubro: 'transporte_aereo', reembolsable: false, descripcion: '', proveedor: '',
  factura_numero: '', persona_id: null, persona: '', moneda: 'ARS', monto: '', iva_pct: 0.21, tipo_cambio: null, pagado_el: null, pagado_por: '',
});

function GastosMes({ mes, datos, onCambio }) {
  const [gastos, setGastos] = useState(mes.gastos);
  const hoy = hoyIso();
  const fechaDefecto = hoy >= mes.desde && hoy <= mes.hasta ? hoy : mes.desde;
  const [nuevo, setNuevo] = useState(() => gastoVacio(mes, fechaDefecto));
  const [error, setError] = useState('');
  const r = resumenGastos(gastos);
  const tc = datos.dolarUltimo;

  async function guardar() {
    setError('');
    const monto = Number(nuevo.monto);
    if (!(monto > 0)) return setError('Cargá un monto mayor a cero.');
    if (nuevo.moneda === 'USD' && !(Number(nuevo.tipo_cambio) > 0)) return setError('Para un gasto en USD cargá el tipo de cambio.');
    if (!nuevo.fecha) return setError('Cargá la fecha del gasto.');
    try {
      const g = await db.guardarGasto({
        ...nuevo, monto, iva_pct: Number(nuevo.iva_pct) || 0,
        tipo_cambio: nuevo.moneda === 'USD' ? Number(nuevo.tipo_cambio) : null, pagado_el: nuevo.pagado_el || null,
      });
      setGastos((gs) => [...gs, { ...g, monto: Number(g.monto), iva_pct: Number(g.iva_pct), tipo_cambio: g.tipo_cambio && Number(g.tipo_cambio) }]);
      setNuevo({ ...gastoVacio(mes, nuevo.fecha), rubro: nuevo.rubro, reembolsable: nuevo.reembolsable });
      setOtraPersona(false);
      onCambio();
    } catch (e) {
      setError(e.message);
    }
  }

  async function actualizar(g, cambios) {
    try {
      const f = g.origen === 'xubio'
        ? (await db.actualizarCompraXubio(g.xubioId, cambios), pagoXubio(g, cambios.pagado_el))
        : await db.guardarGasto({ ...g, ...cambios });
      setGastos((gs) => gs.map((x) => (x.id === g.id ? { ...x, ...f, monto: Number(f.monto), iva_pct: Number(f.iva_pct) } : x)));
      onCambio();
    } catch (e) {
      setError(e.message);
    }
  }

  async function borrar(g) {
    if (g.origen === 'xubio') return setError('Este gasto viene de Xubio: se corrige o se borra en Xubio.');
    if (g.facturado_en) return setError('Ese reembolsable ya está incluido en una facturación: no se puede borrar.');
    if (!confirm(`¿Borrar "${etiquetaGasto(g)} · ${g.descripcion || g.proveedor}"?`)) return;
    try {
      await db.borrarGasto(g.id);
      setGastos((gs) => gs.filter((x) => x.id !== g.id));
      onCambio();
    } catch (e) {
      setError(e.message);
    }
  }

  function honorarioSergio() {
    setOtraPersona(false);
    setNuevo({
      ...gastoVacio(mes, fechaDefecto), rubro: 'superintendente', reembolsable: false, moneda: 'USD',
      monto: Math.round(mes.sgFijoUsd * 100) / 100, tipo_cambio: tc, iva_pct: 0, proveedor: 'Superintendente técnico',
      persona: datos.personasGastos.find((n) => /^sergio/i.test(n)) ?? '',
      descripcion: `Honorarios ${mes.nombre}`,
    });
  }

  const set = (c) => setNuevo((x) => ({ ...x, ...c }));
  const rubrosConGastos = RUBROS.filter((ru) => r.porRubro[ru.id]);
  // Persona del gasto: un capitán (persona_id), alguien de la lista o un nombre libre (persona).
  const [otraPersona, setOtraPersona] = useState(false);
  const valorPersona = nuevo.persona_id ? `id:${nuevo.persona_id}`
    : otraPersona ? 'otro' : nuevo.persona ? `n:${nuevo.persona}` : '';
  function elegirPersona(v) {
    setOtraPersona(v === 'otro');
    if (v.startsWith('id:')) set({ persona_id: v.slice(3), persona: '' });
    else if (v.startsWith('n:')) set({ persona_id: null, persona: v.slice(2) });
    else set({ persona_id: null, persona: '' });
  }
  const nombrePersona = (g) => (g.persona_id ? datos.personal.find((p) => p.id === g.persona_id)?.nombre : g.persona);

  return (
    <>
      <section className="encabezado">
        <div>
          <h1 className="capitalizar">{mes.nombre}.</h1>
          <div className="periodo mono">{fecha(mes.desde)} – {fecha(mes.hasta)}</div>
          <div className="filete" />
        </div>
        <div className="resumen-eval">
          <div><span className="etiqueta">Compras</span> <span className="mono fuerte">{pesos(r.compras)}</span> <span className="ayuda">proy. {pesos(mes.proyectado.operacion)}</span></div>
          <div><span className="etiqueta">Sergio</span> <span className="mono fuerte">{pesos(r.sergio)}</span> <span className="ayuda">proy. {pesos(mes.proyectado.sergio)}</span></div>
          <div><span className="etiqueta">Reembolsables</span> <span className="mono fuerte">{pesos(r.reembolsables)}</span> <span className="ayuda">a facturar {pesos(r.reembolsables * 1.1)} (con fee)</span></div>
        </div>
      </section>
      <p className="aviso">Montos sin IVA. Si el mes tiene compras cargadas, reemplazan a la operación proyectada en el P&L; lo mismo con los honorarios de Sergio. Una vez facturado el mes, la proyección se borra y cuenta solo lo cargado.</p>

      {rubrosConGastos.length > 0 && (
        <div className="tabla-scroll">
          <table className="tabla-ajuste rubros">
            <thead><tr><th>Rubro</th><th className="n">Compra</th><th className="n">Reembolsable</th></tr></thead>
            <tbody>
              {rubrosConGastos.map((ru) => (
                <tr key={ru.id}>
                  <td>{ru.nombre}</td>
                  <td className="n mono">{r.porRubro[ru.id].compra ? pesos(r.porRubro[ru.id].compra) : '—'}</td>
                  <td className="n mono">{r.porRubro[ru.id].reembolsable ? pesos(r.porRubro[ru.id].reembolsable) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <section className="tarjeta nuevo-gasto">
        <div className="ventana-cabeza">
          <div className="overline">Nuevo gasto</div>
          <button type="button" className="terciario chico" onClick={honorarioSergio}>Cargar honorario de Sergio</button>
        </div>
        <div className="campos">
          <div className="segmentado">
            <button type="button" className={nuevo.reembolsable ? '' : 'activo'} onClick={() => set({ reembolsable: false })}>Compra</button>
            <button type="button" className={nuevo.reembolsable ? 'activo' : ''} onClick={() => set({ reembolsable: true })}>Reembolsable</button>
          </div>
          <label>Rubro
            <select value={nuevo.rubro} onChange={(e) => set({ rubro: e.target.value })}>
              {RUBROS.map((ru) => <option key={ru.id} value={ru.id}>{ru.nombre}</option>)}
            </select>
          </label>
          <label>Fecha<input type="date" value={nuevo.fecha} onChange={(e) => set({ fecha: e.target.value })} /></label>
          <label className="ancho">Descripción<input value={nuevo.descripcion} onChange={(e) => set({ descripcion: e.target.value })} /></label>
        </div>
        <div className="campos">
          <label>Proveedor<input value={nuevo.proveedor} onChange={(e) => set({ proveedor: e.target.value })} /></label>
          <label>Factura N°<input value={nuevo.factura_numero} onChange={(e) => set({ factura_numero: e.target.value })} /></label>
          <label>Persona (opcional)
            <select value={valorPersona} onChange={(e) => elegirPersona(e.target.value)}>
              <option value="">—</option>
              <optgroup label="Capitanes">
                {datos.personal.filter((p) => p.inicio).map((p) => <option key={p.id} value={`id:${p.id}`}>{p.nombre}</option>)}
              </optgroup>
              <optgroup label="Otras personas">
                {datos.personasGastos.map((n) => <option key={n} value={`n:${n}`}>{n}</option>)}
                <option value="otro">Otro…</option>
              </optgroup>
            </select>
          </label>
          {valorPersona === 'otro' && <label>Nombre<input value={nuevo.persona} onChange={(e) => set({ persona: e.target.value })} /></label>}
          <label>Moneda
            <select value={nuevo.moneda} onChange={(e) => set({ moneda: e.target.value, tipo_cambio: e.target.value === 'USD' ? (nuevo.tipo_cambio ?? tc) : null })}>
              <option value="ARS">ARS</option><option value="USD">USD</option>
            </select>
          </label>
          <label>Monto sin IVA<input type="number" min="0" step="any" className="mono" value={nuevo.monto} onChange={(e) => set({ monto: e.target.value })} /></label>
          {nuevo.moneda === 'USD' && <label>Tipo de cambio<input type="number" min="0" step="any" className="mono corto" value={nuevo.tipo_cambio ?? ''} onChange={(e) => set({ tipo_cambio: e.target.value })} /></label>}
          <label>IVA
            <select value={nuevo.iva_pct} onChange={(e) => set({ iva_pct: Number(e.target.value) })}>
              <option value={0}>Sin IVA</option><option value={0.105}>10,5 %</option><option value={0.21}>21 %</option><option value={0.27}>27 %</option>
            </select>
          </label>
          <label>Pagado el<input type="date" value={nuevo.pagado_el ?? ''} onChange={(e) => set({ pagado_el: e.target.value || null })} /></label>
          <label>Pagado por<input value={nuevo.pagado_por} placeholder="Terra Mare" onChange={(e) => set({ pagado_por: e.target.value })} /></label>
          <button type="button" onClick={guardar}>Agregar</button>
        </div>
        {error && <p className="aviso error">{error}</p>}
      </section>

      <div className="tabla-scroll">
        <table className="tabla-sueldos gastos tabla-tarjetas">
          <thead>
            <tr><th>Fecha</th><th>Tipo y rubro</th><th>Descripción</th><th>Proveedor · factura</th><th className="n">Monto</th><th className="n">ARS sin IVA</th><th>Pagado el</th><th>Facturado</th><th /></tr>
          </thead>
          <tbody>
            {gastos.length === 0 && <tr><td colSpan={9} className="aviso">Todavía no hay gastos cargados en este mes.</td></tr>}
            {gastos.map((g) => (
              <tr key={g.id} className={g.reembolsable ? 'reembolsable' : ''}>
                <td data-label="Fecha" className="mono">{fecha(g.fecha)}</td>
                <td data-label="Tipo y rubro">{etiquetaGasto(g)}</td>
                <td data-label="Descripción">{g.origen === 'xubio' && <span className="etiqueta-xubio">Xubio</span>}{g.descripcion}{nombrePersona(g) && <span className="ayuda"> · {nombrePersona(g)}</span>}</td>
                <td data-label="Proveedor · factura">{g.proveedor}{g.factura_numero && <span className="ayuda"> · {g.factura_numero}</span>}</td>
                <td data-label="Monto" className="n mono">{g.moneda === 'USD' ? `USD ${dec(g.monto, 2)}` : pesos(g.monto)}{g.moneda === 'USD' && <div className="ayuda">TC {dec(g.tipo_cambio, 2)}</div>}</td>
                <td data-label="ARS sin IVA" className="n mono fuerte">{pesos(montoArs(g))}</td>
                <td data-label="Pagado el">
                  <input type="date" value={(g.origen === 'xubio' ? g.pagoManual : g.pagado_el) ?? ''} onChange={(e) => actualizar(g, { pagado_el: e.target.value || null })} />
                  {g.origen === 'xubio' && !g.pagoManual && <div className="ayuda">{g.pagado_el ? 'Pagada' : 'Vence'} el {fecha(g.vence)} (automático)</div>}
                </td>
                <td data-label="Facturado" className="ayuda">{g.reembolsable ? (g.facturado_en ? `En ${g.facturado_en}` : 'Pendiente') : '—'}</td>
                <td data-label="">{g.origen !== 'xubio' && <button type="button" className="terciario chico" onClick={() => borrar(g)}>Borrar</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ─── Seguros ─────────────────────────────────────────────────────────────────

const usdFmt = (x) => `USD ${dec(x)}`;

// Pólizas del contrato (RC y E&O): prima anual, inicio y cuotas. Se facturan a VMOS por los ítems 1a–1c.
function Seguros() {
  const { datos, error, recargar } = useContrato();
  const [form, setForm] = useState(null);
  const [aviso, setAviso] = useState('');

  useEffect(() => {
    if (datos) setForm({ ...datos.seguros, polizas: datos.seguros.polizas.map((p) => ({ ...p })), inicio: datos.inicios.seguros ?? '' });
  }, [datos]);

  if (!datos || !form) return <main>{error ? <p className="aviso error">Error: {error}</p> : 'Cargando…'}</main>;

  const finContrato = datos.periodos.at(-1).hasta;
  const cuotas = Number(form.cuotas) || 1;
  const cronograma = form.inicio ? cronogramaCuotas(form.polizas, { inicio: form.inicio, hasta: finContrato, cuotas }) : [];
  const prima = primaAnualUsd(form.polizas);
  const fx = datos.dolarUltimo ?? datos.arranque.fx;
  const setPoliza = (i, cambios) => setForm({ ...form, polizas: form.polizas.map((p, j) => (j === i ? { ...p, ...cambios } : p)) });
  const agregarPoliza = () => setForm({ ...form, polizas: [...form.polizas, { id: crypto.randomUUID(), nombre: '', primaAnualUsd: '' }] });
  const quitarPoliza = (i) => setForm({ ...form, polizas: form.polizas.filter((_, j) => j !== i) });

  async function guardar() {
    setAviso('');
    try {
      const { inicio, ...seguros } = form;
      await db.guardarReferencia('seguros', {
        ...seguros, cuotas,
        polizas: form.polizas.filter((p) => p.nombre.trim()).map((p) => ({ ...p, nombre: p.nombre.trim(), primaAnualUsd: Number(p.primaAnualUsd) || 0 })),
      });
      await db.guardarReferencia('inicios', { ...datos.inicios, seguros: inicio || null });
      setAviso('Guardado');
      recargar();
    } catch (e) {
      setAviso(`Error: ${e.message}`);
    }
  }

  return (
    <main>
      <section className="encabezado">
        <div>
          <h1>Seguros.</h1>
          <div className="filete" />
          <p className="aviso">
            Pólizas anuales del contrato, pagadas en cuotas. En el Resultado la prima se imputa 1/12 por mes; acá ves cuándo se paga.
            {datos.inicios.seguros && datos.inicios.seguros > hoyIso() && ' Todavía no arrancaron: es una proyección.'}
          </p>
        </div>
      </section>

      <section className="tarjeta">
        <div className="overline">Pólizas</div>
        <div className="campos">
          <label>Inicio de la vigencia
            <input type="date" value={form.inicio} onChange={(e) => setForm({ ...form, inicio: e.target.value })} />
          </label>
          <label>Cuotas por año
            <input type="number" min="1" max="12" value={form.cuotas} onChange={(e) => setForm({ ...form, cuotas: e.target.value })} />
          </label>
        </div>
        <div className="tabla-scroll">
          <table className="tabla-ajuste">
            <thead><tr><th>Póliza</th><th>Prima anual (USD)</th><th>Por mes en el Resultado</th><th>Cuota</th><th /></tr></thead>
            <tbody>
              {form.polizas.map((p, i) => (
                <tr key={p.id}>
                  <td><input value={p.nombre} placeholder="Aseguradora, cobertura y límite" onChange={(e) => setPoliza(i, { nombre: e.target.value })} /></td>
                  <td><input type="number" min="0" step="0.01" className="mono" value={p.primaAnualUsd}
                    onChange={(e) => setPoliza(i, { primaAnualUsd: e.target.value })} /></td>
                  <td className="n mono">{usdFmt(Number(p.primaAnualUsd || 0) / 12)}</td>
                  <td className="n mono">{usdFmt(Number(p.primaAnualUsd || 0) / cuotas)}</td>
                  <td><button type="button" className="terciario chico" onClick={() => quitarPoliza(i)}>Quitar</button></td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr><td>Total</td><td className="n mono">{usdFmt(prima)}</td><td className="n mono">{usdFmt(prima / 12)}</td><td className="n mono">{usdFmt(prima / cuotas)}</td><td /></tr>
            </tfoot>
          </table>
        </div>
        <div className="acciones">
          <button type="button" className="secundario" onClick={agregarPoliza}>Agregar póliza</button>
          <button type="button" onClick={guardar}>Guardar</button>
          {aviso && <span className={`ayuda ${aviso.startsWith('Error') ? 'error' : ''}`}>{aviso}</span>}
        </div>
        <p className="ayuda">
          Se facturan a VMOS todos los meses con los ítems {MENSUALES.filter((i) => i.codigo !== '1').map((i) => `${i.codigo} (${i.descripcion.replace('Adicional - ', '')})`).join(', ')}.
        </p>
      </section>

      {cronograma.length > 0 && (
        <section className="tarjeta">
          <div className="overline">Cuotas a pagar</div>
          <p className="ayuda">Primera cuota en el mes de inicio de cada vigencia. En pesos, al dólar de hoy ({pesos(fx)}).</p>
          <div className="tabla-scroll">
            <table className="tabla-ajuste">
              <thead>
                <tr><th>Mes</th><th>Vigencia</th><th>Cuota</th>{form.polizas.map((p) => <th key={p.id}>{p.nombre}</th>)}<th>Total USD</th><th>Total $</th></tr>
              </thead>
              <tbody>
                {cronograma.map((c) => (
                  <tr key={`${c.vigencia}-${c.cuota}`}>
                    <td>{nombreMes(c.mes)}</td>
                    <td className="n mono">{c.vigencia}</td>
                    <td className="n mono">{c.cuota}/{cuotas}</td>
                    {form.polizas.map((p) => <td key={p.id} className="n mono">{dec(c.porPoliza[p.id] || 0)}</td>)}
                    <td className="n mono">{dec(c.totalUsd)}</td>
                    <td className="n mono">{pesos(c.totalUsd * fx)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </main>
  );
}

// ─── Administración y Vehículo ───────────────────────────────────────────────

// Los dos módulos funcionan igual: gastos por mes con rubro y un presupuesto mensual en USD como
// proyección. El vehículo suma la amortización de la camioneta.
const AREAS = {
  administracion: {
    titulo: 'Administración', rubros: RUBROS_ADMIN,
    intro: 'Estructura de Terra Mare para el contrato, un mes por cajita: sistemas de sueldos y contable, telefonía, licencias, honorarios. Si un mes tiene gastos cargados, reemplazan al presupuesto en el Resultado.',
  },
  vehiculo: {
    titulo: 'Vehículo', rubros: RUBROS_VEHICULO,
    intro: 'La camioneta: su compra se amortiza en cuotas mensuales y los gastos (póliza, services, patente, combustible) se cargan por mes. Si un mes tiene gastos cargados reemplazan al presupuesto; una vez facturado el mes, cuenta solo lo cargado.',
  },
};
const nombreRubroDe = (area, id) => AREAS[area].rubros.find((r) => r.id === id)?.nombre ?? id;

function Administracion() {
  return <ModuloGastosFijos area="administracion" />;
}

function Vehiculo() {
  return <ModuloGastosFijos area="vehiculo" />;
}

function ModuloGastosFijos({ area }) {
  const { datos, error, recargar } = useContrato();
  const [abierto, setAbierto] = useState(null);
  const hoy = hoyIso();
  if (!datos) return <main>{error ? <p className="aviso error">Error: {error}</p> : 'Cargando…'}</main>;
  const cfg = AREAS[area];
  const meses = datos.mesesFijos[area];
  const fx = datos.dolarUltimo ?? datos.arranque.fx;

  if (abierto) {
    const i = meses.findIndex((m) => m.mes === abierto);
    return (
      <main>
        <button type="button" className="terciario volver-meses" onClick={() => { setAbierto(null); recargar(); }}>← Volver a los meses</button>
        <GastosFijosMes area={area} mes={meses[i]} anterior={meses[i - 1]} datos={datos} onCambio={recargar} />
      </main>
    );
  }

  return (
    <main>
      <section className="encabezado">
        <div>
          <h1>{cfg.titulo}.</h1>
          <div className="filete" />
          <p className="aviso">{cfg.intro}</p>
        </div>
        <div className="leyenda">
          {Object.values(ESTADO_GASTOS).map((e) => <span key={e.color}><span className={`bolita ${e.color}`} /> {e.texto}</span>)}
        </div>
      </section>

      {area === 'vehiculo' && <Camioneta datos={datos} fx={fx} onCambio={recargar} />}
      <PresupuestoFijo area={area} referencia={datos.refsFijos[area]} meses={meses} fx={fx} onCambio={recargar} />

      <div className="meses">
        {meses.map((m) => {
          const disponible = m.desde <= hoy;
          const e = ESTADO_GASTOS[estadoGastos(m.resumen)];
          const cargado = m.resumen?.cantidad > 0;
          return (
            <button key={m.mes} type="button" className={`mes-card ${cargado ? 'cargada' : ''}`} disabled={!disponible}
              title={disponible ? '' : `Se habilita el ${fecha(m.desde)}`} onClick={() => setAbierto(m.mes)}>
              <span className="mes-fila"><span className="mes-n mono">{String(m.n).padStart(2, '0')}</span><span className={`bolita ${e.color}`} title={e.texto} /></span>
              <span className="mes-nombre">{m.nombre}</span>
              <span className="mes-fechas mono">{fecha(m.desde)} – {fecha(m.hasta)}</span>
              <span className={`mes-monto mono ${cargado ? '' : 'proyectado'}`}>{millones((cargado ? m.resumen.total : m.presupuesto) + m.amortizacion)}</span>
            </button>
          );
        })}
      </div>
    </main>
  );
}

// Datos de la camioneta: precio, fecha de compra, valor residual y meses de amortización.
function Camioneta({ datos, fx, onCambio }) {
  const ref = datos.refsFijos.vehiculo;
  const [form, setForm] = useState(() => ({
    precioUsd: ref.precioUsd ?? '', fechaCompra: ref.fechaCompra ?? '', residualUsd: ref.residualUsd ?? '', meses: ref.meses ?? '',
  }));
  const [aviso, setAviso] = useState('');
  const supuesta = { ...form, fechaCompra: form.fechaCompra || datos.inicios.operacionPlena || '' };
  const meses = mesesAmortizacion(supuesta, datos.finContrato);
  const cuota = cuotaAmortizacionUsd(supuesta, datos.finContrato);
  const set = (c) => setForm((f) => ({ ...f, ...c }));

  async function guardar() {
    setAviso('');
    try {
      await db.guardarReferencia('vehiculo', {
        ...ref, precioUsd: Number(form.precioUsd) || 0, fechaCompra: form.fechaCompra || null,
        residualUsd: Number(form.residualUsd) || 0, meses: Number(form.meses) || null,
      }, 'Camioneta (precio, compra, amortización) y presupuesto mensual de gastos del vehículo en USD');
      setAviso('Guardado');
      onCambio();
    } catch (e) {
      setAviso(`Error: ${e.message}`);
    }
  }

  return (
    <section className="tarjeta">
      <div className="overline">Camioneta</div>
      <div className="campos">
        <label>Precio de compra (USD, sin IVA)
          <input type="number" min="0" step="any" className="mono" value={form.precioUsd} onChange={(e) => set({ precioUsd: e.target.value })} />
        </label>
        <label>Fecha de compra
          <input type="date" value={form.fechaCompra} onChange={(e) => set({ fechaCompra: e.target.value })} />
        </label>
        <label>Valor residual (USD)
          <input type="number" min="0" step="any" className="mono" value={form.residualUsd} onChange={(e) => set({ residualUsd: e.target.value })} />
        </label>
        <label>Meses de amortización
          <input type="number" min="1" className="mono corto" value={form.meses} placeholder={String(meses || '')} onChange={(e) => set({ meses: e.target.value })} />
        </label>
        <button type="button" onClick={guardar}>Guardar</button>
        {aviso && <span className={`ayuda ${aviso.startsWith('Error') ? 'error' : ''}`}>{aviso}</span>}
      </div>
      <p className="ayuda">
        Amortización: <span className="mono">USD {dec(cuota)}</span> por mes ≈ {pesos(cuota * fx)}, durante {meses} meses
        {supuesta.fechaCompra && ` desde ${nombreMes(supuesta.fechaCompra.slice(0, 7))}`}.
        {!form.fechaCompra && datos.inicios.operacionPlena && ` Sin fecha de compra se supone el ${fecha(datos.inicios.operacionPlena)} (operación plena).`}
        {' '}Si no cargás los meses, se amortiza hasta el fin del contrato.
      </p>
    </section>
  );
}

// Presupuesto mensual en USD por rubro, una columna por año: es la proyección de los meses sin gastos
// cargados. Se guarda { rubro: { año: USD por mes } }.
function PresupuestoFijo({ area, referencia, meses, fx, onCambio }) {
  const anios = [...new Set(meses.map((m) => m.mes.slice(0, 4)))];
  // Meses de contrato de cada año (2026 y 2029 son parciales).
  const mesesDelAnio = (a) => meses.filter((m) => m.mes.startsWith(a)).reduce((t, m) => t + m.meq, 0);
  const [valores, setValores] = useState(() => Object.fromEntries(AREAS[area].rubros.map((ru) => [ru.id,
    Object.fromEntries(anios.map((a) => [a, presupuestoRubroUsd(referencia.presupuestoUsd?.[ru.id], a) || '']))])));
  const [aviso, setAviso] = useState('');
  const totalAnio = (a) => presupuestoMensualUsd(valores, a);
  const set = (rubro, anio, v) => setValores({ ...valores, [rubro]: { ...valores[rubro], [anio]: v } });
  // Copia los valores de un año al siguiente (los abonos suelen repetirse).
  const copiarAnio = (desde, hasta) => setValores(Object.fromEntries(Object.entries(valores).map(([k, v]) => [k, { ...v, [hasta]: v[desde] }])));

  async function guardar() {
    setAviso('');
    try {
      const limpio = Object.fromEntries(Object.entries(valores)
        .map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([a, x]) => [a, Number(x) || 0]).filter(([, x]) => x > 0))])
        .filter(([, v]) => Object.keys(v).length));
      await db.guardarReferencia(area, { ...referencia, presupuestoUsd: limpio });
      setAviso('Guardado');
      onCambio();
    } catch (e) {
      setAviso(`Error: ${e.message}`);
    }
  }

  return (
    <section className="tarjeta presupuesto-admin">
      <div className="overline">Presupuesto de gastos (proyección) · USD por mes</div>
      <div className="tabla-scroll">
        <table className="tabla-ajuste">
          <thead>
            <tr>
              <th>Rubro</th>
              {anios.map((a, i) => (
                <th key={a} className="n">
                  {a}
                  {i > 0 && <button type="button" className="terciario chico" title={`Copiar los valores de ${anios[i - 1]}`}
                    onClick={() => copiarAnio(anios[i - 1], a)}>← copiar</button>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {AREAS[area].rubros.map((ru) => (
              <tr key={ru.id}>
                <td>{ru.nombre}</td>
                {anios.map((a) => (
                  <td key={a}><input type="number" min="0" step="any" className="mono corto" value={valores[ru.id][a]}
                    onChange={(e) => set(ru.id, a, e.target.value)} /></td>
                ))}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr><td>Total por mes</td>{anios.map((a) => <td key={a} className="n mono">USD {dec(totalAnio(a))}</td>)}</tr>
            <tr><td>Total del año <span className="ayuda">(meses de contrato, ≈ $ al dólar de hoy)</span></td>{anios.map((a) => (
              <td key={a} className="n mono">USD {dec(totalAnio(a) * mesesDelAnio(a), 0)}<div className="ayuda">{pesos(totalAnio(a) * mesesDelAnio(a) * fx)}</div></td>
            ))}</tr>
          </tfoot>
        </table>
      </div>
      <div className="acciones">
        <button type="button" onClick={guardar}>Guardar presupuesto</button>
        {aviso && <span className={`ayuda ${aviso.startsWith('Error') ? 'error' : ''}`}>{aviso}</span>}
      </div>
    </section>
  );
}

const gastoFijoVacio = (area, mes, fechaDefecto) => ({
  area, mes: mes.mes, fecha: fechaDefecto, rubro: AREAS[area].rubros[0].id, descripcion: '', proveedor: '', factura_numero: '',
  moneda: 'ARS', monto: '', iva_pct: 0.21, tipo_cambio: null, pagado_el: null, pagado_por: '',
});

function GastosFijosMes({ area, mes, anterior, datos, onCambio }) {
  const cfg = AREAS[area];
  const [gastos, setGastos] = useState(mes.gastos);
  const hoy = hoyIso();
  const fechaDefecto = hoy >= mes.desde && hoy <= mes.hasta ? hoy : mes.desde;
  const [nuevo, setNuevo] = useState(() => gastoFijoVacio(area, mes, fechaDefecto));
  const [error, setError] = useState('');
  const r = resumenAdmin(gastos);
  const tc = datos.dolarUltimo;
  const presupuesto = datos.refsFijos[area].presupuestoUsd ?? {};
  const numeros = (g) => ({ ...g, monto: Number(g.monto), iva_pct: Number(g.iva_pct), tipo_cambio: g.tipo_cambio && Number(g.tipo_cambio) });

  async function guardar() {
    setError('');
    const monto = Number(nuevo.monto);
    if (!(monto > 0)) return setError('Cargá un monto mayor a cero.');
    if (nuevo.moneda === 'USD' && !(Number(nuevo.tipo_cambio) > 0)) return setError('Para un gasto en USD cargá el tipo de cambio.');
    if (!nuevo.fecha) return setError('Cargá la fecha del gasto.');
    try {
      const g = await db.guardarGastoAdmin({
        ...nuevo, monto, iva_pct: Number(nuevo.iva_pct) || 0,
        tipo_cambio: nuevo.moneda === 'USD' ? Number(nuevo.tipo_cambio) : null, pagado_el: nuevo.pagado_el || null,
      });
      setGastos((gs) => [...gs, numeros(g)]);
      setNuevo({ ...gastoFijoVacio(area, mes, nuevo.fecha), rubro: nuevo.rubro });
      onCambio();
    } catch (e) {
      setError(e.message);
    }
  }

  // Los abonos se repiten: copia los gastos del mes anterior (sin la fecha de pago) para corregir montos.
  async function copiarAnterior() {
    setError('');
    if (!anterior?.gastos.length) return setError('El mes anterior no tiene gastos cargados.');
    if (!confirm(`¿Copiar los ${anterior.gastos.length} gastos de ${anterior.nombre}?`)) return;
    try {
      const nuevos = await db.guardarGastosAdmin(copiarAlMes(anterior.gastos, mes.mes));
      setGastos((gs) => [...gs, ...nuevos.map(numeros)]);
      onCambio();
    } catch (e) {
      setError(e.message);
    }
  }

  async function actualizar(g, cambios) {
    try {
      const f = g.origen === 'xubio'
        ? (await db.actualizarCompraXubio(g.xubioId, cambios), pagoXubio(g, cambios.pagado_el))
        : await db.guardarGastoAdmin({ ...g, ...cambios });
      setGastos((gs) => gs.map((x) => (x.id === g.id ? numeros({ ...x, ...f }) : x)));
      onCambio();
    } catch (e) {
      setError(e.message);
    }
  }

  async function borrar(g) {
    if (g.origen === 'xubio') return setError('Este gasto viene de Xubio: se corrige o se borra en Xubio.');
    if (!confirm(`¿Borrar "${nombreRubroDe(area, g.rubro)} · ${g.descripcion || g.proveedor}"?`)) return;
    try {
      await db.borrarGastoAdmin(g.id);
      setGastos((gs) => gs.filter((x) => x.id !== g.id));
      onCambio();
    } catch (e) {
      setError(e.message);
    }
  }

  const set = (c) => setNuevo((x) => ({ ...x, ...c }));
  const rubrosConGastos = cfg.rubros.filter((ru) => r.porRubro[ru.id]);

  return (
    <>
      <section className="encabezado">
        <div>
          <h1 className="capitalizar">{mes.nombre}.</h1>
          <div className="periodo mono">{fecha(mes.desde)} – {fecha(mes.hasta)}</div>
          <div className="filete" />
        </div>
        <div className="resumen-eval">
          <div><span className="etiqueta">{area === 'vehiculo' ? 'Gastos' : cfg.titulo}</span> <span className="mono fuerte">{pesos(r.total)}</span> <span className="ayuda">presupuesto {pesos(mes.presupuesto)}</span></div>
          {area === 'vehiculo' && <div><span className="etiqueta">Amortización camioneta</span> <span className="mono fuerte">{pesos(mes.amortizacion)}</span></div>}
        </div>
      </section>
      <p className="aviso">Montos sin IVA. Si el mes tiene gastos cargados, reemplazan al presupuesto en el Resultado.</p>

      {rubrosConGastos.length > 0 && (
        <div className="tabla-scroll">
          <table className="tabla-ajuste rubros">
            <thead><tr><th>Rubro</th><th className="n">Real</th><th className="n">Presupuesto</th></tr></thead>
            <tbody>
              {rubrosConGastos.map((ru) => (
                <tr key={ru.id}>
                  <td>{ru.nombre}</td>
                  <td className="n mono">{pesos(r.porRubro[ru.id])}</td>
                  <td className="n mono">{presupuestoRubroUsd(presupuesto[ru.id], mes.mes.slice(0, 4)) ? pesos(presupuestoRubroUsd(presupuesto[ru.id], mes.mes.slice(0, 4)) * mes.fx * mes.meq) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <section className="tarjeta nuevo-gasto">
        <div className="ventana-cabeza">
          <div className="overline">Nuevo gasto</div>
          {anterior && <button type="button" className="terciario chico" onClick={copiarAnterior}>Copiar gastos de {anterior.nombre}</button>}
        </div>
        <div className="campos">
          <label>Rubro
            <select value={nuevo.rubro} onChange={(e) => set({ rubro: e.target.value })}>
              {cfg.rubros.map((ru) => <option key={ru.id} value={ru.id}>{ru.nombre}</option>)}
            </select>
          </label>
          <label>Fecha<input type="date" value={nuevo.fecha} onChange={(e) => set({ fecha: e.target.value })} /></label>
          <label className="ancho">Descripción<input value={nuevo.descripcion} onChange={(e) => set({ descripcion: e.target.value })} /></label>
        </div>
        <div className="campos">
          <label>Proveedor<input value={nuevo.proveedor} onChange={(e) => set({ proveedor: e.target.value })} /></label>
          <label>Factura N°<input value={nuevo.factura_numero} onChange={(e) => set({ factura_numero: e.target.value })} /></label>
          <label>Moneda
            <select value={nuevo.moneda} onChange={(e) => set({ moneda: e.target.value, tipo_cambio: e.target.value === 'USD' ? (nuevo.tipo_cambio ?? tc) : null })}>
              <option value="ARS">ARS</option><option value="USD">USD</option>
            </select>
          </label>
          <label>Monto sin IVA<input type="number" min="0" step="any" className="mono" value={nuevo.monto} onChange={(e) => set({ monto: e.target.value })} /></label>
          {nuevo.moneda === 'USD' && <label>Tipo de cambio<input type="number" min="0" step="any" className="mono corto" value={nuevo.tipo_cambio ?? ''} onChange={(e) => set({ tipo_cambio: e.target.value })} /></label>}
          <label>IVA
            <select value={nuevo.iva_pct} onChange={(e) => set({ iva_pct: Number(e.target.value) })}>
              <option value={0}>Sin IVA</option><option value={0.105}>10,5 %</option><option value={0.21}>21 %</option><option value={0.27}>27 %</option>
            </select>
          </label>
          <label>Pagado el<input type="date" value={nuevo.pagado_el ?? ''} onChange={(e) => set({ pagado_el: e.target.value || null })} /></label>
          <label>Pagado por<input value={nuevo.pagado_por} placeholder="Terra Mare" onChange={(e) => set({ pagado_por: e.target.value })} /></label>
          <button type="button" onClick={guardar}>Agregar</button>
        </div>
        {error && <p className="aviso error">{error}</p>}
      </section>

      <div className="tabla-scroll">
        <table className="tabla-sueldos gastos tabla-tarjetas">
          <thead>
            <tr><th>Fecha</th><th>Rubro</th><th>Descripción</th><th>Proveedor · factura</th><th className="n">Monto</th><th className="n">ARS sin IVA</th><th>Pagado el</th><th /></tr>
          </thead>
          <tbody>
            {gastos.length === 0 && <tr><td colSpan={8} className="aviso">Todavía no hay gastos cargados en este mes.</td></tr>}
            {gastos.map((g) => (
              <tr key={g.id}>
                <td data-label="Fecha" className="mono">{fecha(g.fecha)}</td>
                <td data-label="Rubro">{nombreRubroDe(area, g.rubro)}</td>
                <td data-label="Descripción">{g.origen === 'xubio' && <span className="etiqueta-xubio">Xubio</span>}{g.descripcion}</td>
                <td data-label="Proveedor · factura">{g.proveedor}{g.factura_numero && <span className="ayuda"> · {g.factura_numero}</span>}</td>
                <td data-label="Monto" className="n mono">{g.moneda === 'USD' ? `USD ${dec(g.monto, 2)}` : pesos(g.monto)}{g.moneda === 'USD' && <div className="ayuda">TC {dec(g.tipo_cambio, 2)}</div>}</td>
                <td data-label="ARS sin IVA" className="n mono fuerte">{pesos(montoArs(g))}</td>
                <td data-label="Pagado el">
                  <input type="date" value={(g.origen === 'xubio' ? g.pagoManual : g.pagado_el) ?? ''} onChange={(e) => actualizar(g, { pagado_el: e.target.value || null })} />
                  {g.origen === 'xubio' && !g.pagoManual && <div className="ayuda">{g.pagado_el ? 'Pagada' : 'Vence'} el {fecha(g.vence)} (automático)</div>}
                </td>
                <td data-label="">{g.origen !== 'xubio' && <button type="button" className="terciario chico" onClick={() => borrar(g)}>Borrar</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ─── Up selling ──────────────────────────────────────────────────────────────

const lineaVacia = (mes) => ({ mes, descripcion: '', moneda: 'ARS', ingreso: '', costo: '', tipo_cambio: null, notas: '' });

// Trabajos que se cobran aparte dentro del contrato: una línea con ingreso y costo. Abajo, los
// reembolsables de cada mes (facturados con el fee del ítem 1d).
function Upselling() {
  const { datos, error, recargar } = useContrato();
  const [nueva, setNueva] = useState(() => lineaVacia(hoyIso().slice(0, 7)));
  const [aviso, setAviso] = useState('');
  if (!datos) return <main>{error ? <p className="aviso error">Error: {error}</p> : 'Cargando…'}</main>;

  const tc = datos.dolarUltimo;
  const set = (c) => setNueva((x) => ({ ...x, ...c }));
  const meses = datos.mesesSueldos.map((m) => m.mes);
  const conReembolsables = datos.filas.filter((f) => f.upsellingIngreso || f.upsellingCosto);
  const totalIngreso = datos.upselling.reduce((s, u) => s + ingresoArs(u), 0);
  const totalCosto = datos.upselling.reduce((s, u) => s + costoArs(u), 0);

  async function agregar() {
    setAviso('');
    if (!nueva.descripcion.trim()) return setAviso('Poné una descripción.');
    if (!(Number(nueva.ingreso) > 0) && !(Number(nueva.costo) > 0)) return setAviso('Cargá el ingreso o el costo.');
    if (nueva.moneda === 'USD' && !(Number(nueva.tipo_cambio) > 0)) return setAviso('Para USD cargá el tipo de cambio.');
    try {
      await db.guardarUpselling({
        ...nueva, descripcion: nueva.descripcion.trim(), ingreso: Number(nueva.ingreso) || 0, costo: Number(nueva.costo) || 0,
        tipo_cambio: nueva.moneda === 'USD' ? Number(nueva.tipo_cambio) : null,
      });
      setNueva(lineaVacia(nueva.mes));
      recargar();
    } catch (e) {
      setAviso(`Error: ${e.message}`);
    }
  }

  async function borrar(u) {
    if (!confirm(`¿Borrar "${u.descripcion}"?`)) return;
    try {
      await db.borrarUpselling(u.id);
      recargar();
    } catch (e) {
      setAviso(`Error: ${e.message}`);
    }
  }

  const monto = (u, x) => (u.moneda === 'USD' ? `USD ${dec(x)}` : pesos(x));

  return (
    <main>
      <section className="encabezado">
        <div>
          <h1>Up selling.</h1>
          <div className="filete" />
          <p className="aviso">
            Trabajos que VMOS paga aparte dentro de este contrato: una línea con su ingreso y su costo, sin IVA. En el Resultado
            van en la columna Up selling (neto), junto con los reembolsables.
          </p>
        </div>
      </section>

      <section className="tarjeta nuevo-gasto">
        <div className="overline">Nueva línea</div>
        <div className="campos">
          <label>Mes
            <select value={nueva.mes} onChange={(e) => set({ mes: e.target.value })}>
              {meses.map((m) => <option key={m} value={m}>{nombreMes(m)}</option>)}
            </select>
          </label>
          <label className="ancho">Descripción<input value={nueva.descripcion} onChange={(e) => set({ descripcion: e.target.value })} /></label>
          <label>Moneda
            <select value={nueva.moneda} onChange={(e) => set({ moneda: e.target.value, tipo_cambio: e.target.value === 'USD' ? (nueva.tipo_cambio ?? tc) : null })}>
              <option value="ARS">ARS</option><option value="USD">USD</option>
            </select>
          </label>
          <label>Ingreso<input type="number" min="0" step="any" className="mono" value={nueva.ingreso} onChange={(e) => set({ ingreso: e.target.value })} /></label>
          <label>Costo<input type="number" min="0" step="any" className="mono" value={nueva.costo} onChange={(e) => set({ costo: e.target.value })} /></label>
          {nueva.moneda === 'USD' && <label>Tipo de cambio<input type="number" min="0" step="any" className="mono corto" value={nueva.tipo_cambio ?? ''} onChange={(e) => set({ tipo_cambio: e.target.value })} /></label>}
          <button type="button" onClick={agregar}>Agregar</button>
        </div>
        {aviso && <p className="aviso error">{aviso}</p>}
      </section>

      <div className="tabla-scroll">
        <table className="tabla-sueldos gastos tabla-tarjetas">
          <thead><tr><th>Mes</th><th>Descripción</th><th className="n">Ingreso</th><th className="n">Costo</th><th className="n">Neto ($)</th><th /></tr></thead>
          <tbody>
            {datos.upselling.length === 0 && <tr><td colSpan={6} className="aviso">Todavía no hay trabajos de up selling cargados.</td></tr>}
            {datos.upselling.map((u) => (
              <tr key={u.id}>
                <td data-label="Mes" className="capitalizar">{nombreMes(u.mes)}</td>
                <td data-label="Descripción">{u.descripcion}</td>
                <td data-label="Ingreso" className="n mono">{monto(u, u.ingreso)}{u.moneda === 'USD' && <div className="ayuda">TC {dec(u.tipo_cambio)}</div>}</td>
                <td data-label="Costo" className="n mono">{monto(u, u.costo)}</td>
                <td data-label="Neto ($)" className="n mono fuerte">{pesos(ingresoArs(u) - costoArs(u))}</td>
                <td data-label=""><button type="button" className="terciario chico" onClick={() => borrar(u)}>Borrar</button></td>
              </tr>
            ))}
          </tbody>
          {datos.upselling.length > 0 && (
            <tfoot><tr><td colSpan={2}>Total</td><td className="n mono">{pesos(totalIngreso)}</td><td className="n mono">{pesos(totalCosto)}</td><td className="n mono">{pesos(totalIngreso - totalCosto)}</td><td /></tr></tfoot>
          )}
        </table>
      </div>

      <section className="tarjeta">
        <div className="overline">Por período: líneas y reembolsables</div>
        <p className="ayuda">Los reembolsables suman como ingreso lo facturado en el ítem 1d (con el 10 % de fee) y como costo los gastos Reembolsables de Operación.</p>
        <div className="tabla-scroll">
          <table className="tabla-ajuste">
            <thead><tr><th>Mes</th><th className="n">Ingreso up selling</th><th className="n">Costo up selling</th><th className="n">Neto</th></tr></thead>
            <tbody>
              {conReembolsables.length === 0 && <tr><td colSpan={4} className="aviso">Todavía no hay reembolsables ni up selling.</td></tr>}
              {conReembolsables.map((f) => (
                <tr key={f.mes}>
                  <td className="capitalizar">{f.nombre}</td>
                  <td className="n mono">{pesos(f.upsellingIngreso)}</td>
                  <td className="n mono">{pesos(f.upsellingCosto)}</td>
                  <td className="n mono fuerte">{pesos(f.upselling)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}

// ─── Xubio ───────────────────────────────────────────────────────────────────

const PASOS_XUBIO = [
  ['conexion', 'Conexión (token)'],
  ['empresa', 'Empresa'],
  ['centrosDeCosto', 'Centros de costo'],
  ['productosDeCompra', 'Productos de compra'],
  ['ordenesDeCompra', 'Órdenes de compra'],
  ['facturasDeCompra', 'Facturas de compra'],
  ['pagos', 'Pagos'],
  ['clientes', 'Clientes (VMOS)'],
  ['productosDeVenta', 'Productos de venta'],
  ['puntosDeVenta', 'Puntos de venta'],
  ['presupuestos', 'Presupuestos'],
];

// Diagnóstico de la conexión: qué devuelve Xubio, para decidir cómo se traen las compras.
function Xubio() {
  const hoy = hoyIso();
  const [desde, setDesde] = useState(sumarDias(hoy, -90));
  const [hasta, setHasta] = useState(hoy);
  const [res, setRes] = useState(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState('');

  async function probar() {
    setCargando(true);
    setError('');
    setRes(null);
    try {
      setRes(await db.diagnosticoXubio(desde, hasta));
    } catch (e) {
      setError(e.message);
    } finally {
      setCargando(false);
    }
  }

  const detalle = (k, p) => {
    if (!p.ok) return <span className="error">{p.error}</span>;
    if (k === 'empresa') return `${p.nombre ?? '—'}${p.cuit ? ` · CUIT ${p.cuit}` : ''}`;
    if (p.lista) return `${p.lista.length}: ${p.lista.slice(0, 30).join(' · ')}${p.lista.length > 30 ? ' …' : ''}`;
    if ('cantidad' in p) return `${p.cantidad} en total${p.muestra?.length ? ` · muestra de ${p.muestra.length} abajo` : ''}`;
    return 'OK';
  };

  return (
    <main>
      <section className="encabezado">
        <div>
          <h1>Xubio.</h1>
          <div className="filete" />
          <p className="aviso">
            Las facturas de compra cargadas en Xubio con el centro de costo del proyecto entran solas como gastos de Operación,
            Administración o Vehículo, según cómo clasifiques cada producto. No hace falta cargarlas dos veces.
          </p>
        </div>
      </section>

      <ComprasXubio />

      <ConfigVentasXubio />

      <section className="tarjeta">
        <div className="overline">Diagnóstico de la conexión</div>
        <p className="ayuda">Prueba el acceso y trae una muestra de órdenes de compra, facturas de compra y pagos tal como los devuelve Xubio. No guarda nada.</p>
        <div className="campos">
          <label>Desde<input type="date" value={desde} onChange={(e) => setDesde(e.target.value)} /></label>
          <label>Hasta<input type="date" value={hasta} onChange={(e) => setHasta(e.target.value)} /></label>
          <button type="button" onClick={probar} disabled={cargando}>{cargando ? 'Consultando Xubio…' : 'Probar conexión'}</button>
        </div>
        {error && <p className="aviso error">Error: {error}</p>}
      </section>

      {res && (
        <>
          <div className="tabla-scroll">
            <table className="tabla-ajuste">
              <thead><tr><th>Paso</th><th>Estado</th><th>Resultado</th><th className="n">Tiempo</th></tr></thead>
              <tbody>
                {PASOS_XUBIO.filter(([k]) => res[k]).map(([k, n]) => (
                  <tr key={k}>
                    <td>{n}</td>
                    <td><span className={`bolita ${res[k].ok ? 'verde' : 'roja'}`} /> {res[k].ok ? 'OK' : 'Error'}</td>
                    <td>{detalle(k, res[k])}</td>
                    <td className="n mono">{res[k].ms} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {['presupuestos', 'ordenesDeCompra', 'facturasDeCompra'].map((k) => res[k]?.muestra?.length > 0 && (
            <section key={k} className="tarjeta">
              <div className="overline">{{ presupuestos: 'Presupuestos (últimos)', ordenesDeCompra: 'Órdenes de compra (últimas)', facturasDeCompra: 'Facturas de compra (últimas del rango)' }[k]}</div>
              {res[k].muestra.map((c, i) => (
                <div key={i} className="muestra-xubio">
                  <p><strong>{c.tipo ?? ''} {c.numero ?? '(sin número)'}</strong> · {c.fecha ?? '—'} · {c.proveedor ?? c.cliente ?? '—'}{c.puntoVenta ? ` · PV ${c.puntoVenta}` : ''}{c.estado ? ` · ${c.estado}` : ''} · total <span className="mono">{c.total ?? '—'}</span> {c.moneda ?? ''}{c.descripcion ? ` · ${c.descripcion}` : ''}</p>
                  <div className="tabla-scroll">
                    <table className="tabla-ajuste">
                      <thead><tr><th>Producto</th><th>Descripción</th><th>Centro de costo</th><th className="n">Cantidad</th><th className="n">Precio</th><th className="n">Importe</th></tr></thead>
                      <tbody>
                        {c.renglones.length === 0 && <tr><td colSpan={6} className="aviso">Xubio no devolvió renglones.</td></tr>}
                        {c.renglones.map((r, j) => (
                          <tr key={j}><td>{r.producto ?? '—'}</td><td>{r.descripcion ?? '—'}</td><td>{r.centroDeCosto ?? '—'}</td><td className="n mono">{r.cantidad ?? '—'}</td><td className="n mono">{r.precio ?? '—'}</td><td className="n mono">{r.importe ?? '—'}</td></tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </section>
          ))}
          <details className="tarjeta">
            <summary>Respuesta completa (para revisar campos)</summary>
            <pre className="mono json-xubio">{JSON.stringify(res, null, 2)}</pre>
          </details>
        </>
      )}
    </main>
  );
}

// Fecha de pago de una compra de Xubio: la cargada a mano o, si no hay, el vencimiento cuando ya pasó.
function pagoXubio(g, manual) {
  return { ...g, pagoManual: manual || null, pagado_el: manual || (g.vence <= hoyIso() ? g.vence : null) };
}

// Destinos de una compra de Xubio: el módulo de la app y sus rubros.
const DESTINOS_XUBIO = {
  operacion: { nombre: 'Operación', rubros: RUBROS },
  administracion: { nombre: 'Administración', rubros: RUBROS_ADMIN },
  vehiculo: { nombre: 'Vehículo', rubros: RUBROS_VEHICULO },
  excluido: { nombre: 'No va al proyecto', rubros: [] },
};
const destinoTexto = (area, rubro) => (area
  ? `${DESTINOS_XUBIO[area].nombre}${rubro ? ` · ${DESTINOS_XUBIO[area].rubros.find((r) => r.id === rubro)?.nombre ?? rubro}` : ''}`
  : 'Por clasificar');

// Elegir módulo y rubro (el rubro depende del módulo).
function SelectorDestino({ area, rubro, onCambio }) {
  const rubros = area ? DESTINOS_XUBIO[area].rubros : [];
  return (
    <span className="selector-destino">
      <select value={area ?? ''} onChange={(e) => onCambio(e.target.value || null, DESTINOS_XUBIO[e.target.value]?.rubros[0]?.id ?? null)}>
        <option value="">Por clasificar</option>
        {Object.entries(DESTINOS_XUBIO).map(([k, d]) => <option key={k} value={k}>{d.nombre}</option>)}
      </select>
      {rubros.length > 0 && (
        <select value={rubro ?? ''} onChange={(e) => onCambio(area, e.target.value)}>
          {rubros.map((r) => <option key={r.id} value={r.id}>{r.nombre}</option>)}
        </select>
      )}
    </span>
  );
}

// Compras traídas de Xubio: actualizar, clasificar por producto y revisar renglón por renglón.
function ComprasXubio() {
  const [compras, setCompras] = useState(null);
  const [mapeo, setMapeo] = useState([]);
  const [sync, setSync] = useState(null);
  const [borradores, setBorradores] = useState({});
  const [actualizando, setActualizando] = useState(false);
  const [error, setError] = useState('');

  async function cargar() {
    try {
      const [c, m, s] = await Promise.all([db.leerComprasXubio(), db.leerMapeoXubio(), db.leerReferencia('xubio_sync')]);
      setCompras(c);
      setMapeo(m);
      setSync(s);
    } catch (e) {
      setError(e.message);
    }
  }
  useEffect(() => { cargar(); }, []);

  async function actualizar() {
    setActualizando(true);
    setError('');
    try {
      await db.sincronizarXubio();
      await cargar();
    } catch (e) {
      setError(e.message);
    } finally {
      setActualizando(false);
    }
  }

  async function clasificarProducto(producto, area, rubro) {
    try {
      await db.guardarMapeoXubio(producto, area, rubro);
      setBorradores(({ [producto]: _, ...resto }) => resto);
      await cargar();
    } catch (e) {
      setError(e.message);
    }
  }

  async function clasificarRenglon(id, area, rubro) {
    try {
      await db.clasificarCompraXubio(id, area, rubro);
      await cargar();
    } catch (e) {
      setError(e.message);
    }
  }

  if (!compras) return <section className="tarjeta">{error ? <p className="aviso error">Error: {error}</p> : 'Cargando compras de Xubio…'}</section>;

  // Productos sin clasificar, agrupados.
  const pendientes = Object.values(compras.filter((c) => !c.area).reduce((acc, c) => {
    const p = (acc[c.producto_base] ??= { producto: c.producto_base, cantidad: 0, total: 0, proveedores: new Set() });
    p.cantidad += 1;
    p.total += c.importe_ars;
    p.proveedores.add(c.proveedor);
    return acc;
  }, {}));

  return (
    <>
      <section className="tarjeta">
        <div className="ventana-cabeza">
          <div className="overline">Compras de Xubio · centro de costo del proyecto</div>
          <button type="button" onClick={actualizar} disabled={actualizando}>{actualizando ? 'Actualizando…' : 'Actualizar desde Xubio'}</button>
        </div>
        <p className="ayuda">
          {sync
            ? <>Última actualización: {hora.format(new Date(sync.at))}{sync.ok
              ? ` · ${sync.facturas} facturas desde ${fecha(sync.desde)}, ${sync.renglones} renglones de ${sync.centroDeCosto}${sync.porClasificar ? ` · ${sync.porClasificar} por clasificar` : ''}.`
              : <span className="error"> · Error: {sync.error}</span>}</>
            : 'Todavía no se actualizó.'}
          {' '}Se actualiza solo todos los días a las 8:00. Los montos son sin IVA. Cada factura se da por pagada a los 30 días, salvo que cargues otra fecha en su módulo.
        </p>
        {error && <p className="aviso error">Error: {error}</p>}
      </section>

      {pendientes.length > 0 && (
        <section className="tarjeta">
          <div className="overline">Por clasificar</div>
          <p className="ayuda">Elegí a qué módulo y rubro va cada producto. Se recuerda para las próximas facturas con ese producto.</p>
          <div className="tabla-scroll">
            <table className="tabla-ajuste">
              <thead><tr><th>Producto</th><th>Proveedores</th><th className="n">Renglones</th><th className="n">Total sin IVA</th><th>Destino</th><th /></tr></thead>
              <tbody>
                {pendientes.map((p) => {
                  const b = borradores[p.producto] ?? { area: null, rubro: null };
                  return (
                    <tr key={p.producto}>
                      <td>{p.producto || '(sin producto)'}</td>
                      <td className="ayuda">{[...p.proveedores].join(', ')}</td>
                      <td className="n mono">{p.cantidad}</td>
                      <td className="n mono">{pesos(p.total)}</td>
                      <td><SelectorDestino area={b.area} rubro={b.rubro} onCambio={(area, rubro) => setBorradores({ ...borradores, [p.producto]: { area, rubro } })} /></td>
                      <td><button type="button" className="chico" disabled={!b.area} onClick={() => clasificarProducto(p.producto, b.area, b.rubro)}>Guardar</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {mapeo.length > 0 && (
        <details className="tarjeta">
          <summary>Clasificación por producto ({mapeo.length})</summary>
          <div className="tabla-scroll">
            <table className="tabla-ajuste">
              <thead><tr><th>Producto</th><th>Destino</th></tr></thead>
              <tbody>
                {mapeo.map((m) => (
                  <tr key={m.producto_base}>
                    <td>{m.producto_base}</td>
                    <td><SelectorDestino area={m.area} rubro={m.rubro} onCambio={(area, rubro) => area && clasificarProducto(m.producto_base, area, rubro)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}

      <details className="tarjeta">
        <summary>Renglones importados ({compras.length})</summary>
        <p className="ayuda">Para mandar un renglón puntual a otro módulo o rubro, cambialo acá; queda fijo aunque cambie la clasificación del producto.</p>
        <div className="tabla-scroll">
          <table className="tabla-sueldos gastos tabla-tarjetas">
            <thead><tr><th>Fecha</th><th>Factura</th><th>Proveedor</th><th>Producto · descripción</th><th className="n">Sin IVA</th><th>Destino</th></tr></thead>
            <tbody>
              {[...compras].reverse().map((c) => (
                <tr key={c.id}>
                  <td data-label="Fecha" className="mono">{fecha(c.fecha)}</td>
                  <td data-label="Factura" className="mono">{c.numero}</td>
                  <td data-label="Proveedor">{c.proveedor}</td>
                  <td data-label="Producto · descripción">{c.producto}{c.descripcion && <span className="ayuda"> · {c.descripcion}</span>}</td>
                  <td data-label="Sin IVA" className="n mono">{pesos(c.importe_ars)}{c.cotizacion && <div className="ayuda">{c.moneda} · TC {dec(Number(c.cotizacion))}</div>}</td>
                  <td data-label="Destino">
                    <SelectorDestino area={c.area} rubro={c.rubro} onCambio={(area, rubro) => clasificarRenglon(c.id, area, rubro)} />
                    {c.manual && <span className="ayuda"> (a mano)</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}

// ─── Dashboards ──────────────────────────────────────────────────────────────

// Colores por rol (validados para daltonismo en este orden; ver app.css .viz).
const SERIE = (n) => `var(--serie-${n})`;
const mill = (x) => `$ ${dec(x / 1e6, 1)} M`;
const pct = (x) => (x === null || x === undefined ? '—' : `${dec(x * 100, 1)} %`);
const mesCorto = (mes) => `${MESES[Number(mes.slice(5, 7)) - 1].slice(0, 3)} ${mes.slice(2, 4)}`;

// Escala "linda" para el eje Y: 4-5 marcas redondas que cubren [min, max].
function escalaY(min, max) {
  const lo = Math.min(0, min);
  const hi = Math.max(0, max) || 1;
  const paso0 = (hi - lo) / 4;
  const mag = 10 ** Math.floor(Math.log10(paso0));
  const paso = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((p) => p >= paso0);
  const desde = Math.floor(lo / paso) * paso;
  const hasta = Math.ceil(hi / paso) * paso;
  const marcas = [];
  for (let v = desde; v <= hasta + paso / 2; v += paso) marcas.push(Math.round(v / paso) * paso);
  return { desde, hasta, marcas };
}

/**
 * Gráfico mensual con un solo eje: barras agrupadas y/o líneas por mes, con crosshair y tooltip.
 * series: [{ id, nombre, color, tipo: 'barra' | 'linea', valores: number[] }]; atenuar[i]: mes proyectado.
 */
// Ancho real del contenedor, para dibujar en píxeles (el texto no se achica en los gráficos angostos).
function useAncho(inicial = 720) {
  const ref = useRef(null);
  const [ancho, setAncho] = useState(inicial);
  useEffect(() => {
    if (!ref.current) return undefined;
    const ro = new ResizeObserver(([e]) => setAncho(Math.max(Math.round(e.contentRect.width), 280)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, ancho];
}

function GraficoMensual({ meses, series, formato, atenuar = [], umbral, alto = 260 }) {
  const [hover, setHover] = useState(null);
  const [ref, W] = useAncho();
  const H = alto;
  const m = { t: 12, r: 12, b: 28, l: 64 };
  const valores = series.flatMap((s) => s.valores).filter((v) => v !== null && Number.isFinite(v));
  if (umbral) valores.push(umbral.valor);
  const { desde, hasta, marcas } = escalaY(Math.min(...valores, 0), Math.max(...valores, 0));
  const x0 = m.l;
  const ancho = W - m.l - m.r;
  // (ancho del área de datos; las marcas del eje X se espacian según él)
  const paso = ancho / Math.max(meses.length, 1);
  const y = (v) => m.t + (H - m.t - m.b) * (1 - (v - desde) / (hasta - desde || 1));
  const barras = series.filter((s) => s.tipo === 'barra');
  const lineas = series.filter((s) => s.tipo === 'linea');
  const anchoBarra = Math.max(Math.min((paso * 0.7) / Math.max(barras.length, 1) - 2, 22), 2);
  const cx = (i) => x0 + paso * (i + 0.5);
  const cadaN = Math.ceil(meses.length / Math.max(Math.floor(ancho / 64), 2));
  const elegir = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const i = Math.floor((((e.clientX - r.left) / r.width) * W - x0) / paso);
    setHover(i >= 0 && i < meses.length ? i : null);
  };

  return (
    <div className="viz-grafico" ref={ref} onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={series.map((s) => s.nombre).join(', ')}
        // Puntero: mouse al pasar y dedo al tocar (en pantallas táctiles no hay hover).
        onPointerMove={(e) => elegir(e)} onPointerDown={(e) => elegir(e)}>
        {marcas.map((v) => (
          <g key={v}>
            <line x1={x0} x2={W - m.r} y1={y(v)} y2={y(v)} className={v === 0 ? 'viz-base' : 'viz-grilla'} />
            <text x={x0 - 8} y={y(v) + 4} textAnchor="end" className="viz-eje">{formato(v)}</text>
          </g>
        ))}
        {umbral && (
          <g>
            <line x1={x0} x2={W - m.r} y1={y(umbral.valor)} y2={y(umbral.valor)} className="viz-umbral" />
            <text x={W - m.r} y={y(umbral.valor) + 14} textAnchor="end" className="viz-eje">{umbral.nombre}</text>
          </g>
        )}
        {hover !== null && <rect x={x0 + paso * hover} y={m.t} width={paso} height={H - m.t - m.b} className="viz-hover" />}
        {barras.map((s, k) => s.valores.map((v, i) => {
          if (v === null || !v) return null;
          const bx = cx(i) - (barras.length * (anchoBarra + 2)) / 2 + k * (anchoBarra + 2) + 1;
          const y1 = y(Math.max(v, 0));
          const h = Math.max(Math.abs(y(v) - y(0)), 1);
          return <rect key={`${s.id}-${i}`} x={bx} y={y1} width={anchoBarra} height={h} rx={Math.min(3, anchoBarra / 2)} fill={s.color} opacity={atenuar[i] ? 0.4 : 1} />;
        }))}
        {lineas.map((s) => {
          const pts = s.valores.map((v, i) => (v === null ? null : [cx(i), y(v)]));
          const d = pts.reduce((acc, p, i) => (p ? `${acc}${acc && pts[i - 1] ? 'L' : 'M'}${p[0]},${p[1]}` : acc), '');
          return (
            <g key={s.id}>
              <path d={d} fill="none" stroke={s.color} strokeWidth="2" strokeDasharray={s.punteada ? '5 4' : undefined} strokeLinejoin="round" />
              {/* Con pocos meses, cada punto se marca (una línea de un solo punto no se vería). */}
              {meses.length <= 6 && pts.map((p, i) => p && i !== hover && <circle key={i} cx={p[0]} cy={p[1]} r="4" fill={s.color} className="viz-punto" />)}
              {hover !== null && pts[hover] && <circle cx={pts[hover][0]} cy={pts[hover][1]} r="4.5" fill={s.color} className="viz-punto" />}
            </g>
          );
        })}
        {meses.map((mes, i) => (i % cadaN === 0 ? <text key={mes} x={cx(i)} y={H - 8} textAnchor="middle" className="viz-eje">{mesCorto(mes)}</text> : null))}
      </svg>
      {hover !== null && (
        <div className="viz-tooltip" style={{ left: `${Math.min(Math.max((cx(hover) / W) * 100, 12), 78)}%` }}>
          <div className="viz-tooltip-titulo">{nombreMes(meses[hover])}{atenuar[hover] ? ' · proyectado' : ''}</div>
          {series.map((s) => (
            <div key={s.id} className="viz-tooltip-fila">
              <span className="viz-muestra" style={{ background: s.color }} />{s.nombre}<span className="mono">{s.valores[hover] === null ? '—' : formato(s.valores[hover])}</span>
            </div>
          ))}
        </div>
      )}
      <Leyenda items={series.map((s) => ({ nombre: s.nombre, color: s.color, punteada: s.punteada }))} extra={atenuar.some(Boolean) ? 'Barras claras: proyectado' : null} />
    </div>
  );
}

function Leyenda({ items, extra }) {
  if (items.length < 2 && !extra) return null;
  return (
    <div className="viz-leyenda">
      {items.length > 1 && items.map((it) => <span key={it.nombre}><span className={`viz-muestra ${it.punteada ? 'punteada' : ''}`} style={{ background: it.color }} />{it.nombre}</span>)}
      {extra && <span className="ayuda">{extra}</span>}
    </div>
  );
}

// Barra horizontal partida en segmentos (con 2px de separación) y tooltip por segmento.
function BarraSegmentos({ segmentos, formato }) {
  const total = segmentos.reduce((s, x) => s + Math.max(x.valor, 0), 0);
  const [hover, setHover] = useState(null);
  return (
    <div className="viz-segmentos" onMouseLeave={() => setHover(null)}>
      <div className="viz-segmentos-barra">
        {segmentos.filter((s) => s.valor > 0).map((s) => (
          <div key={s.nombre} style={{ flexGrow: s.valor, background: s.color }} onMouseEnter={() => setHover(s)} title={`${s.nombre}: ${formato(s.valor)}`} />
        ))}
        {total === 0 && <div className="viz-vacio">Sin datos</div>}
      </div>
      {hover && <div className="ayuda">{hover.nombre}: <span className="mono">{formato(hover.valor)}</span> ({pct(hover.valor / total)})</div>}
    </div>
  );
}

function Kpi({ titulo, valor, detalle, estado }) {
  return (
    <div className={`viz-kpi ${estado ?? ''}`}>
      <div className="viz-kpi-titulo">{titulo}</div>
      <div className="viz-kpi-valor">{valor}</div>
      {detalle && <div className="viz-kpi-detalle">{detalle}</div>}
    </div>
  );
}

const ESTADO_FACTURA = {
  cobrada: { texto: 'Cobrada', icono: '✓', clase: 'bien' },
  a_vencer: { texto: 'A vencer', icono: '○', clase: 'atencion' },
  vencida: { texto: 'Vencida', icono: '!', clase: 'critico' },
};

function Dashboards() {
  const { datos, error } = useContrato();
  const [anio, setAnio] = useState('total');
  const [series, setSeries] = useState(null);
  const hoy = hoyIso();

  // Índices para el gráfico del ajuste: desde el inicio del contrato hasta hoy (IPC con n-2).
  useEffect(() => {
    const meses = [];
    for (let mes = CONTRATO_VMOS.inicioComputo; mes <= hoy.slice(0, 7); mes = mesMenos(mes, -1)) meses.push(mes);
    db.leerSeriesRango(meses, meses.map((m) => mesMenos(m, 2)))
      .then((s) => setSeries({ meses, ...s }))
      .catch(() => setSeries({ meses, ipc: {}, usd: {} }));
  }, [hoy]);

  if (!datos) return <main>{error ? <p className="aviso error">Error: {error}</p> : 'Cargando…'}</main>;

  const anios = [...new Set(datos.filas.map((f) => f.mes.slice(0, 4)))];
  const enAnio = (f) => anio === 'total' || f.mes.startsWith(anio);
  const filas = datos.filas.filter(enAnio);
  const proy = datos.filasProyeccion.filter(enAnio);
  const meses = filas.map((f) => f.mes);
  const atenuar = filas.map((f) => !f.real);
  const t = totalesPnl(filas);
  const tReal = totalesPnl(filas.filter((f) => f.real));
  const cob = cobranza(datos.filas, hoy);
  const esperados = cobrosEsperados(datos.filas).filter((e) => e.cobro >= hoy).slice(0, 6);

  // Operación por rubro: cargado a mano y traído de Xubio, en los meses del filtro.
  const gastosOp = datos.mesesOperacion.filter((m) => anio === 'total' || m.mes.startsWith(anio)).flatMap((m) => m.gastos).filter((g) => !g.reembolsable);
  const rubrosOp = RUBROS.map((r) => {
    const gs = gastosOp.filter((g) => g.rubro === r.id);
    const xubio = gs.filter((g) => g.origen === 'xubio').reduce((s, g) => s + montoArs(g), 0);
    const manual = gs.filter((g) => g.origen !== 'xubio').reduce((s, g) => s + montoArs(g), 0);
    return { ...r, xubio, manual, total: xubio + manual };
  }).filter((r) => r.total > 0).sort((a, b) => b.total - a.total);
  const maxRubro = Math.max(...rubrosOp.map((r) => r.total), 1);

  // Composición de costos por año (o del año elegido).
  const costosAnio = porAnio(filas, CATEGORIAS_COSTO.map(([k]) => k));

  // Ajuste: variación acumulada de IPC y dólar contra la base del contrato.
  const base = CONTRATO_VMOS.ajuste.base;
  const varIpc = series ? series.meses.map((m) => (series.ipc[mesMenos(m, 2)] ? series.ipc[mesMenos(m, 2)].valor / base.ipc - 1 : null)) : [];
  const varUsd = series ? series.meses.map((m) => (series.usd[m] ? series.usd[m].valor / base.usd - 1 : null)) : [];

  return (
    <main className="viz">
      <section className="encabezado">
        <div>
          <h1>Dashboards.</h1>
          <div className="filete" />
          <p className="aviso">Lo facturado es real; el resto es la proyección del Resultado. Importes en pesos; la cobranza, con IVA.</p>
        </div>
        <div className="filtros">
          <div className="segmentado">
            {anios.map((a) => <button key={a} type="button" className={anio === a ? 'activo' : ''} onClick={() => setAnio(a)}>{a}</button>)}
            <button type="button" className={anio === 'total' ? 'activo' : ''} onClick={() => setAnio('total')}>Total</button>
          </div>
        </div>
      </section>

      <section className="tarjeta">
        <div className="overline">Facturación y cobranza · al {fecha(hoy)}</div>
        <div className="viz-kpis">
          <Kpi titulo="Facturado" valor={mill(cob.facturado)} detalle={`${cob.facturas.length} factura${cob.facturas.length === 1 ? '' : 's'}`} />
          <Kpi titulo="Cobrado" valor={mill(cob.cobrado)} detalle={cob.facturado ? `${pct(cob.cobrado / cob.facturado)} de lo facturado` : null} />
          <Kpi titulo="Pendiente de cobro" valor={mill(cob.pendiente)} detalle={`A vencer ${mill(cob.aVencer)}`} />
          <Kpi titulo="Vencido (past due)" valor={mill(cob.vencido)} estado={cob.vencido > 0 ? 'critico' : 'bien'}
            detalle={cob.vencido > 0 ? `${cob.facturas.filter((f) => f.estado === 'vencida').length} factura(s) vencida(s)` : 'Nada vencido'} />
          <Kpi titulo="Días promedio de cobro" valor={cob.diasPromedioCobro === null ? '—' : dec(cob.diasPromedioCobro, 0)} detalle="desde la factura (plazo: 30)" />
        </div>
        <div className="viz-fila">
          <div>
            <div className="viz-subtitulo">Antigüedad de lo pendiente</div>
            <BarraSegmentos formato={mill} segmentos={[
              { nombre: 'A vencer', valor: cob.aVencer, color: 'var(--estado-bien)' },
              ...cob.tramos.map((tr, i) => ({ nombre: `Vencido ${tr.nombre}`, valor: tr.monto, color: ['var(--estado-atencion)', 'var(--estado-serio)', 'var(--estado-critico)'][i] })),
            ]} />
            <div className="tabla-scroll">
            <table className="tabla-ajuste viz-tabla">
              <tbody>
                <tr><td>A vencer</td><td className="n mono">{mill(cob.aVencer)}</td></tr>
                {cob.tramos.map((tr) => <tr key={tr.id}><td>Vencido {tr.nombre}</td><td className="n mono">{mill(tr.monto)}{tr.cantidad ? ` · ${tr.cantidad}` : ''}</td></tr>)}
              </tbody>
            </table>
            </div>
          </div>
          <div>
            <div className="viz-subtitulo">Próximos cobros esperados</div>
            <div className="tabla-scroll">
            <table className="tabla-ajuste viz-tabla">
              <thead><tr><th>Mes</th><th>Factura aprox.</th><th>Cobro aprox.</th><th className="n">Con IVA</th></tr></thead>
              <tbody>
                {cob.facturas.filter((f) => f.estado === 'a_vencer').map((f) => (
                  <tr key={f.mes}><td className="capitalizar">{f.nombre}</td><td className="mono">{fecha(f.emitida)}</td><td className="mono">{fecha(f.vence)}</td><td className="n mono">{mill(f.conIva)}</td></tr>
                ))}
                {esperados.map((e) => (
                  <tr key={e.mes} className="proyectado"><td className="capitalizar">{e.nombre}</td><td className="mono">{fecha(e.factura)}</td><td className="mono">{fecha(e.cobro)}</td><td className="n mono">{mill(e.conIva)}</td></tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>
        </div>
        <div className="viz-subtitulo">Facturas emitidas</div>
        <div className="tabla-scroll">
          <table className="tabla-ajuste viz-tabla">
            <thead><tr><th>Mes</th><th>Factura</th><th>Emitida</th><th>Vence</th><th>Cobrada</th><th className="n">Con IVA</th><th>Estado</th></tr></thead>
            <tbody>
              {cob.facturas.length === 0 && <tr><td colSpan={7} className="aviso">Todavía no hay facturas emitidas.</td></tr>}
              {cob.facturas.map((f) => {
                const e = ESTADO_FACTURA[f.estado];
                return (
                  <tr key={f.mes}>
                    <td className="capitalizar">{f.nombre}</td><td className="mono">{f.numero ?? '—'}</td><td className="mono">{fecha(f.emitida)}</td>
                    <td className="mono">{fecha(f.vence)}</td><td className="mono">{f.cobrada ? fecha(f.cobrada) : '—'}</td><td className="n mono">{mill(f.conIva)}</td>
                    <td><span className={`viz-estado ${e.clase}`}><span aria-hidden="true">{e.icono}</span> {e.texto}{f.atraso ? ` · ${f.atraso} días` : ''}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="tarjeta">
        <div className="overline">Indicadores {anio === 'total' ? 'del contrato' : anio}</div>
        <div className="viz-kpis">
          <Kpi titulo="Ingresos" valor={mill(t.ingreso)} detalle={`Real ${mill(tReal.ingreso)}`} />
          <Kpi titulo="Resultado bruto" valor={mill(t.bruto)} detalle={`Real ${mill(tReal.bruto)}`} />
          <Kpi titulo="Margen" valor={pct(margen(t.bruto, t.ingreso))} detalle={`Real ${pct(margen(tReal.bruto, tReal.ingreso))}`} />
          <Kpi titulo="Generación TM" valor={mill(t.generacion)} detalle={`Real ${mill(tReal.generacion)}`} />
          <Kpi titulo="Participación de Sergio" valor={mill(t.participacion)} detalle="provisión (se paga al cierre del balance)" />
        </div>
      </section>

      <section className="tarjeta">
        <div className="overline">Resultado mes a mes</div>
        <GraficoMensual meses={meses} atenuar={atenuar} formato={mill} series={[
          { id: 'ing', nombre: 'Ingresos', color: SERIE(1), tipo: 'barra', valores: filas.map((f) => f.ingreso) },
          { id: 'cos', nombre: 'Costos', color: SERIE(2), tipo: 'barra', valores: filas.map((f) => f.ingreso - f.bruto) },
          { id: 'res', nombre: 'Resultado bruto', color: 'var(--viz-tinta)', tipo: 'linea', valores: filas.map((f) => f.bruto) },
        ]} />
      </section>

      <div className="viz-fila">
        <section className="tarjeta">
          <div className="overline">Margen mensual</div>
          <GraficoMensual meses={meses} formato={pct} alto={220} series={[
            { id: 'mg', nombre: 'Margen (resultado bruto / ingresos)', color: SERIE(1), tipo: 'linea', valores: filas.map((f) => margen(f.bruto, f.ingreso)) },
          ]} />
        </section>
        <section className="tarjeta">
          <div className="overline">Real contra proyectado · generación acumulada</div>
          <GraficoMensual meses={meses} formato={mill} alto={220} series={[
            { id: 'act', nombre: 'Actual (real + proyectado)', color: SERIE(1), tipo: 'linea', valores: acumulado(filas, 'generacion').map((x) => x.valor) },
            { id: 'pro', nombre: 'Proyección original', color: SERIE(2), tipo: 'linea', punteada: true, valores: acumulado(proy, 'generacion').map((x) => x.valor) },
          ]} />
        </section>
      </div>

      <section className="tarjeta">
        <div className="overline">En qué se va la plata · costos por año</div>
        {Object.entries(costosAnio).map(([a, c]) => (
          <div key={a} className="viz-anio">
            <div className="viz-anio-nombre">{a}</div>
            <BarraSegmentos formato={mill} segmentos={CATEGORIAS_COSTO.map(([k, n], i) => ({ nombre: n, valor: c[k], color: SERIE(i + 1) }))} />
          </div>
        ))}
        <Leyenda items={CATEGORIAS_COSTO.map(([, n], i) => ({ nombre: n, color: SERIE(i + 1) }))} />
        <div className="tabla-scroll">
          <table className="tabla-ajuste viz-tabla">
            <thead><tr><th>Año</th>{CATEGORIAS_COSTO.map(([k, n]) => <th key={k} className="n">{n}</th>)}</tr></thead>
            <tbody>
              {Object.entries(costosAnio).map(([a, c]) => (
                <tr key={a}><td>{a}</td>{CATEGORIAS_COSTO.map(([k]) => <td key={k} className="n mono">{mill(c[k])}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="viz-fila">
        <section className="tarjeta">
          <div className="overline">Operación por rubro · sin reembolsables</div>
          {rubrosOp.length === 0 && <p className="aviso">Todavía no hay gastos de operación cargados {anio === 'total' ? '' : `en ${anio}`}.</p>}
          {rubrosOp.map((r) => (
            <div key={r.id} className="viz-rubro">
              <div className="viz-rubro-nombre">{r.nombre}</div>
              <div className="viz-rubro-barra" title={`Xubio ${mill(r.xubio)} · cargado a mano ${mill(r.manual)}`}>
                {r.xubio > 0 && <div style={{ width: `${(r.xubio / maxRubro) * 100}%`, background: SERIE(1) }} />}
                {r.manual > 0 && <div style={{ width: `${(r.manual / maxRubro) * 100}%`, background: SERIE(3) }} />}
              </div>
              <div className="viz-rubro-valor mono">{mill(r.total)}</div>
            </div>
          ))}
          {rubrosOp.length > 0 && <Leyenda items={[{ nombre: 'Traído de Xubio', color: SERIE(1) }, { nombre: 'Cargado a mano', color: SERIE(3) }]} />}
        </section>
        <section className="tarjeta">
          <div className="overline">Ajuste de precios · variación contra la base</div>
          {series ? (
            <GraficoMensual meses={series.meses} formato={pct} alto={220}
              umbral={{ valor: CONTRATO_VMOS.ajuste.disparadores.ipcAcumulado, nombre: 'Disparador 15 %' }}
              series={[
                { id: 'ipc', nombre: 'IPC (n-2)', color: SERIE(1), tipo: 'linea', valores: varIpc },
                { id: 'usd', nombre: 'Dólar BNA', color: SERIE(2), tipo: 'linea', valores: varUsd },
              ]} />
          ) : 'Cargando índices…'}
          <p className="ayuda">Base del contrato: IPC de agosto 2026 y dólar del 01/10/2026. Superar el 15 % habilita pedir el ajuste en la ventana del 1 al 10.</p>
        </section>
      </div>
    </main>
  );
}

// ─── Xubio: ventas (presupuesto de la proforma) ──────────────────────────────

// Ítems del contrato que se facturan (cada uno necesita su producto de venta en Xubio).
// El ítem 1 tiene además un producto para los días con servicio reducido (75 %): el presupuesto lo
// separa en su propio renglón para seguir en Xubio cuánto se facturó en cada régimen.
const ITEMS_XUBIO = CONTRATO_VMOS.items.flatMap(({ codigo, descripcion }) => (codigo === '1'
  ? [{ codigo, descripcion }, { codigo: '1-75', descripcion: 'Servicio mensual CO&C al 75 % (servicio reducido)' }]
  : [{ codigo, descripcion }]));
const ITEMS_VENTA = ITEMS_XUBIO.map((i) => ({ codigo: i.codigo, nombre: `${i.codigo} · ${i.descripcion}` }));

// Qué falta para poder crear el presupuesto en Xubio (el producto se exige por ítem al enviar).
const faltanVentas = (cfg) => [
  !cfg?.cliente?.id && 'cliente',
  !cfg?.puntoVenta?.id && 'punto de venta',
  !cfg?.centroDeCosto?.id && 'centro de costo',
  !cfg?.productos?.['1']?.id && 'producto del ítem 1',
].filter(Boolean);

function ConfigVentasXubio() {
  const [cfg, setCfg] = useState(null);
  const [opciones, setOpciones] = useState(null);
  const [cargando, setCargando] = useState(false);
  const [aviso, setAviso] = useState('');

  useEffect(() => {
    db.leerReferencia('xubio_ventas').then((v) => setCfg(v ?? { productos: {}, mail: { para: '', cc: '' } })).catch((e) => setAviso(`Error: ${e.message}`));
  }, []);

  async function traerOpciones() {
    setCargando(true);
    setAviso('');
    try {
      const o = await db.opcionesVentasXubio();
      setOpciones(o);
      // Sugerencias si todavía no se eligió: punto de venta 00001 y centro de costo del proyecto.
      setCfg((c) => ({
        ...c,
        puntoVenta: c.puntoVenta ?? o.puntosDeVenta.find((p) => p.nombre.includes('00001')) ?? null,
        centroDeCosto: c.centroDeCosto ?? o.centrosDeCosto.find((x) => x.nombre === 'Proyecto VMOS') ?? null,
        cliente: c.cliente ?? o.clientes.find((x) => /vmos/i.test(x.nombre)) ?? null,
      }));
    } catch (e) {
      setAviso(`Error: ${e.message}`);
    } finally {
      setCargando(false);
    }
  }

  async function guardar() {
    setAviso('');
    try {
      await db.guardarReferencia('xubio_ventas', cfg);
      setAviso('Guardado');
    } catch (e) {
      setAviso(`Error: ${e.message}`);
    }
  }

  if (!cfg) return null;
  const faltan = faltanVentas(cfg);
  const elegir = (lista, valor, onCambio, vacio = '— elegir —') => (
    <select value={valor?.id ?? ''} onChange={(e) => onCambio(lista.find((x) => String(x.id) === e.target.value) ?? null)}>
      <option value="">{vacio}</option>
      {lista.map((x) => <option key={x.id} value={x.id}>{x.nombre}{x.cuit ? ` · ${x.cuit}` : ''}</option>)}
    </select>
  );
  const fijo = (x) => <span className="mono">{x?.nombre ?? '—'}</span>;

  return (
    <section className="tarjeta">
      <div className="ventana-cabeza">
        <div className="overline">Ventas · presupuesto de la proforma</div>
        <button type="button" className="secundario" onClick={traerOpciones} disabled={cargando}>{cargando ? 'Consultando Xubio…' : 'Cargar opciones de Xubio'}</button>
      </div>
      <p className="ayuda">
        {faltan.length
          ? <>Para enviar proformas a Xubio falta: <strong>{faltan.join(', ')}</strong>. Si el cliente o los productos no aparecen, hay que darlos de alta en Xubio y volver a cargar las opciones.</>
          : 'Listo: las proformas se pueden enviar a Xubio como presupuesto.'}
      </p>
      <div className="tabla-scroll">
        <table className="tabla-ajuste">
          <tbody>
            <tr><td>Cliente</td><td>{opciones ? elegir(opciones.clientes, cfg.cliente, (v) => setCfg({ ...cfg, cliente: v })) : fijo(cfg.cliente)}</td></tr>
            <tr><td>Punto de venta</td><td>{opciones ? elegir(opciones.puntosDeVenta, cfg.puntoVenta, (v) => setCfg({ ...cfg, puntoVenta: v })) : fijo(cfg.puntoVenta)}</td></tr>
            <tr><td>Centro de costo</td><td>{opciones ? elegir(opciones.centrosDeCosto, cfg.centroDeCosto, (v) => setCfg({ ...cfg, centroDeCosto: v })) : fijo(cfg.centroDeCosto)}</td></tr>
            {ITEMS_VENTA.map((it) => (
              <tr key={it.codigo}>
                <td>Producto · {it.nombre}</td>
                <td>{opciones
                  ? elegir(opciones.productos, cfg.productos?.[it.codigo], (v) => setCfg({ ...cfg, productos: { ...cfg.productos, [it.codigo]: v } }))
                  : fijo(cfg.productos?.[it.codigo])}</td>
              </tr>
            ))}
            <tr><td>Mail a VMOS · para</td><td><input className="ancho-mail" value={cfg.mail?.para ?? ''} placeholder="separados por coma" onChange={(e) => setCfg({ ...cfg, mail: { ...cfg.mail, para: e.target.value } })} /></td></tr>
            <tr><td>Mail a VMOS · con copia</td><td><input className="ancho-mail" value={cfg.mail?.cc ?? ''} placeholder="separados por coma" onChange={(e) => setCfg({ ...cfg, mail: { ...cfg.mail, cc: e.target.value } })} /></td></tr>
          </tbody>
        </table>
      </div>
      <div className="acciones">
        <button type="button" onClick={guardar}>Guardar</button>
        {aviso && <span className={`ayuda ${aviso.startsWith('Error') ? 'error' : ''}`}>{aviso}</span>}
      </div>
      {cfg.alta && (!cfg.cliente?.id || ITEMS_VENTA.some((it) => !cfg.productos?.[it.codigo]?.id)) && (
        <AltaVentasXubio onListo={() => db.leerReferencia('xubio_ventas').then(setCfg)} />
      )}
    </section>
  );
}

// Alta en Xubio del cliente y los productos de venta: primero la vista previa, después crear.
function AltaVentasXubio({ onListo }) {
  const [previa, setPrevia] = useState(null);
  const [ocupado, setOcupado] = useState('');
  const [aviso, setAviso] = useState('');
  const items = ITEMS_XUBIO;

  async function hacer(nombre, fn) {
    setOcupado(nombre);
    setAviso('');
    try {
      await fn();
    } catch (e) {
      setAviso(`Error: ${e.message}`);
    } finally {
      setOcupado('');
    }
  }

  const ver = (modelo = previa?.modeloProductoId ?? null) => hacer('ver', async () => setPrevia(await db.altaVentasXubio(items, false, modelo)));
  const crear = () => hacer('crear', async () => {
    const n = (previa.cliente.estado === 'a crear' ? 1 : 0) + previa.productos.filter((p) => p.estado === 'a crear').length;
    if (n && !confirm(`Se van a crear ${n} registros en Xubio (cliente y productos de venta). ¿Seguir?`)) return;
    const r = await db.altaVentasXubio(items, true, previa.modeloProductoId);
    setPrevia(null);
    setAviso(`Listo: ${r.cliente.nombre} y ${r.productos.length} productos quedaron elegidos.`);
    await onListo();
  });

  const aCrear = previa && (previa.cliente.estado === 'a crear' || previa.productos.some((p) => p.estado === 'a crear'));
  return (
    <div className="alta-xubio">
      <div className="overline">Alta de VMOS en Xubio</div>
      <p className="ayuda">Crea el cliente y un producto de venta por ítem del contrato, copiando la categoría fiscal, las cuentas y el IVA de un cliente y un producto que ya existen en Xubio. Primero se ve qué se va a crear.</p>
      {previa?.modelos?.length > 0 && previa.productos.some((p) => p.estado === 'a crear') && (
        <label className="ancho modelo-alta">
          <span>Copiar IVA y cuenta contable de los productos de</span>
          <select value={previa.modeloProductoId ?? ''} disabled={!!ocupado} onChange={(e) => ver(e.target.value)}>
            {previa.modelos.map((m) => <option key={m.id} value={m.id}>{m.nombre} · IVA {m.iva ?? '—'} · {m.cuenta ?? 'sin cuenta'}</option>)}
          </select>
        </label>
      )}
      {previa && (
        <div className="tabla-scroll">
          <table className="tabla-ajuste">
            <thead><tr><th>Qué</th><th>Nombre</th><th>Estado</th><th>Datos copiados</th></tr></thead>
            <tbody>
              <tr>
                <td>Cliente</td>
                <td>{previa.cliente.nombre} <span className="ayuda mono">{previa.cliente.cuit}</span></td>
                <td>{previa.cliente.estado}</td>
                <td className="ayuda">{previa.cliente.modelo ? `de ${previa.cliente.modelo} · ${previa.cliente.categoriaFiscal ?? '—'} · cuenta ${previa.cliente.cuentaVenta ?? '—'}` : '—'}</td>
              </tr>
              {previa.productos.map((p) => (
                <tr key={p.item}>
                  <td>Producto <span className="mono">{p.codigo}</span></td>
                  <td>{p.nombre}</td>
                  <td>{p.estado}</td>
                  <td className="ayuda">{p.estado === 'a crear' ? `de ${previa.modeloProducto} · IVA ${p.iva ?? '—'} · cuenta ${p.cuenta ?? '—'}` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="acciones">
        <button type="button" className="secundario" disabled={!!ocupado} onClick={() => ver()}>{ocupado === 'ver' ? 'Consultando Xubio…' : 'Ver qué se va a crear'}</button>
        {previa && (aCrear
          ? <button type="button" disabled={!!ocupado} onClick={crear}>{ocupado === 'crear' ? 'Creando…' : 'Crear en Xubio'}</button>
          : <button type="button" disabled={!!ocupado} onClick={crear}>Usar los que ya existen</button>)}
        {aviso && <span className={`ayuda ${aviso.startsWith('Error') ? 'error' : ''}`}>{aviso}</span>}
      </div>
    </div>
  );
}

// Descarga un archivo (Blob) con su nombre.
function descargar(nombre, blob) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: nombre });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// Descarga un PDF que vino en base64.
function descargarBase64(nombre, base64) {
  descargar(nombre, new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: 'application/pdf' }));
}

// PDF de la proforma guardado en Supabase; si todavía no está, se genera y se guarda.
async function pdfProforma(p) {
  const ruta = `${carpetaProforma(p.id)}/${archivoProforma(p.numero)}`;
  try {
    return await db.bajarDocumento(ruta);
  } catch {
    await db.guardarPdfProforma(p.id);
    return db.bajarDocumento(ruta);
  }
}

function BotonPdfProforma({ proforma: p }) {
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState('');
  async function bajar() {
    setOcupado(true);
    setError('');
    try {
      descargar(archivoProforma(p.numero), await pdfProforma(p));
    } catch (e) {
      // Sin PDF guardado, queda la impresión del navegador.
      setError(`No se pudo generar el PDF (${e.message}); se abre la impresión.`);
      imprimir(p.datos);
    } finally {
      setOcupado(false);
    }
  }
  return (
    <>
      <button type="button" className="secundario chico" disabled={ocupado} onClick={bajar}>{ocupado ? 'Generando…' : 'PDF proforma'}</button>
      {error && <span className="ayuda error">{error}</span>}
    </>
  );
}

// Acciones de Xubio de una proforma: enviar el presupuesto, bajar su PDF y preparar el mail.
function XubioProforma({ proforma: p, vinculo, cfg, onCambio }) {
  const [ocupado, setOcupado] = useState('');
  const [error, setError] = useState('');
  const [nota, setNota] = useState('');
  if (!cfg || !['emitida', 'enviada'].includes(p.estado)) return null;
  const faltan = faltanVentas(cfg);

  async function hacer(nombre, fn) {
    setOcupado(nombre);
    setError('');
    setNota('');
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setOcupado('');
    }
  }

  const enviar = () => hacer('enviar', async () => {
    const texto = vinculo
      ? `Se va a actualizar el presupuesto ${vinculo.numero || vinculo.transaccion_id} en Xubio con esta proforma (${pesos(Number(p.total))} con IVA). ¿Seguir?`
      : `Se va a crear un presupuesto en Xubio para VMOS por ${pesos(Number(p.total))} con IVA. ¿Seguir?`;
    if (!confirm(texto)) return;
    const r = await db.enviarPresupuestoXubio(p.id);
    if (r.total && Math.abs(Number(r.total) - Number(p.total)) > 0.05) {
      setError(`Atención: Xubio calculó ${pesos(Number(r.total))} y la proforma dice ${pesos(Number(p.total))}. Revisá el presupuesto en Xubio.`);
    }
    await onCambio();
  });

  const bajarPdf = () => hacer('pdf', async () => {
    const r = await db.pdfPresupuestoXubio(p.id);
    descargarBase64(r.nombre, r.base64);
  });

  // Baja los dos PDF (presupuesto de Xubio y detalle de la app) y abre el mail con todo completo.
  const prepararMail = () => hacer('mail', async () => {
    const r = await db.pdfPresupuestoXubio(p.id);
    descargarBase64(r.nombre, r.base64);
    descargar(archivoProforma(p.numero), await pdfProforma(p));
    setNota('Los dos PDF quedaron en Descargas (y guardados en la app): arrastralos al mail.');
    const per = p.datos.certificacion.periodo;
    const asunto = `Proforma ${p.numero} · Servicio CO&C · ${fecha(per.desde)} al ${fecha(per.hasta)} · Terra Mare`;
    const cuerpo = [
      'Estimados:',
      '',
      `Adjuntamos la proforma ${p.numero} (presupuesto ${vinculo.numero || vinculo.transaccion_id}) por el servicio de Capitán Operativo y Carga del período ${fecha(per.desde)} al ${fecha(per.hasta)}, por un total de ${pesos(Number(p.total))} IVA incluido, junto con el detalle diario de la certificación.`,
      '',
      'Quedamos a disposición por cualquier consulta.',
      '',
      'Saludos,',
    ].join('\n');
    const cc = cfg.mail?.cc ? `&cc=${encodeURIComponent(cfg.mail.cc)}` : '';
    window.location.href = `mailto:${encodeURIComponent(cfg.mail?.para ?? '')}?subject=${encodeURIComponent(asunto)}${cc}&body=${encodeURIComponent(cuerpo)}`;
  });

  return (
    <div className="xubio-proforma">
      {vinculo ? (
        <>
          <span className="ayuda">Xubio: presupuesto <span className="mono">{vinculo.numero || vinculo.transaccion_id}</span></span>
          <button type="button" className="secundario chico" disabled={!!ocupado} onClick={bajarPdf}>{ocupado === 'pdf' ? 'Bajando…' : 'PDF Xubio'}</button>
          <button type="button" className="chico" disabled={!!ocupado} onClick={prepararMail}>{ocupado === 'mail' ? 'Preparando…' : 'Preparar mail'}</button>
          {p.estado === 'emitida' && <button type="button" className="terciario chico" disabled={!!ocupado} onClick={enviar}>Actualizar en Xubio</button>}
        </>
      ) : faltan.length ? (
        <span className="ayuda" title={`Falta: ${faltan.join(', ')}`}>Xubio: falta configurar (cajita Xubio)</span>
      ) : (
        <button type="button" className="secundario chico" disabled={!!ocupado} onClick={enviar}>{ocupado === 'enviar' ? 'Enviando…' : 'Enviar a Xubio'}</button>
      )}
      {nota && <span className="ayuda">{nota}</span>}
      {error && <span className="ayuda error">{error}</span>}
    </div>
  );
}
