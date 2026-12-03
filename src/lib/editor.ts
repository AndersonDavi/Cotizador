import {
  type Cotizacion,
  type Cliente,
  type Item,
  type Estado,
  ESTADOS,
  ESTADO_LABELS,
  estadoDe,
  loadDraft,
  saveDraft,
  loadBranding,
  saveBranding,
  loadSaved,
  persistSaved,
  deleteSaved,
  nuevaCotizacion,
  nextNumero,
  makeId,
  totalReal,
  formatCOP,
  totales,
  valorItem,
  cantidadDe,
  unidadDe,
  grupoDe,
  gruposItems,
  logoClase,
  filasDesglose,
  validaHasta,
  ivaGeneral,
  today,
  esCuenta,
  esEmpresa,
  conOpciones,
  totalesOpcion,
  valoresHitos,
  errorHitos,
  PERIODOS,
  NOTA_TERCEROS,
  type ParteCobro,
  type Hito,
  type Periodo,
  numeroVisible,
  numeroCuenta,
  nextNumeroCuenta,
  nuevaCuenta,
  valorCobro,
  valorCalculadoCobro,
  valorDoc,
  masUnMes,
  clienteCobro,
  sumaDetalle,
  type FilaDetalle,
} from './state';
import { getAllIconKeys, getIconLabel, getIconSearchText, buildIconDataUrl, ICON_CATEGORIES, type IconKey } from './icons';
import { DISENOS, PALETAS, coloresDe, disenoDe, buildTheme, contrast, contrastReport, readableOn, type DisenoId, type Colores } from './theme';
import { cuentaDesdeCotizacion, parseFecha } from './doc';
import {
  cotizacionHtml, cuentaHtml, loadIntoFrame, exportPdf, exportPng, exportJson, exportMarkdown,
  importJsonFromFile, printCuentaCobro, pdfCuentaCobro, sharePng, saveTextFile, pdfParaCompartir,
} from './export';
import { startTour, TOURS, type TourId } from './tour';
import { moneyField, dateField, maskMoneyText, parseMoney, formatMoney } from './inputs';
import { openColorPicker } from './colorpicker';
import { abrirModal, cerrarModal, confirmar, animarSalida, pedirTexto, elegir } from './ui';
import {
  driveDisponible, driveInfo, prepararDrive, conectarDrive, subirRespaldo, bajarRespaldo,
  desconectarDrive, driveTokenVigente, DriveAuthError,
} from './drive';

let state: Cotizacion;
let saveTimer: number | null = null;
let renderTimer: number | null = null;

const ESTADO_COLOR: Record<Estado, string> = {
  borrador: '#8b93a1',
  enviada: '#5aa9ff',
  aprobada: '#4ec47e',
  cobrada: '#f2a93b',
  pagada: '#2fd5c4',
  descartada: '#ef6767',
};

// Estado de UI de ítems (no afecta el documento)
const collapsedItems = new Set<string>();
type SortField = 'precio' | 'titulo' | 'tipo';
let sortField: SortField | null = null;
let sortDir: 'asc' | 'desc' = 'asc';
let savedFilter: Estado | 'todas' | 'cuentas' = 'todas';

// ── Helpers ──────────────────────────────────────────────────────────────────

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`No #${id}`);
  return el;
}
const $in = (id: string) => $(id) as HTMLInputElement;

function escapeHtml(s: string): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

let toastTimer = 0;
function toast(msg: string, kind: 'ok' | 'err' = 'ok', action?: { label: string; run: () => void }) {
  const el = $('toast');
  el.textContent = msg;
  if (action) {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'toast-action', textContent: action.label });
    b.addEventListener('click', () => { action.run(); el.className = 'toast'; });
    el.appendChild(b);
  }
  el.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { el.className = 'toast'; }, action ? 5000 : 2600);
}

/** dd-mm-aaaa ⇄ aaaa-mm-dd (inputs type=date) */
function toIso(s?: string): string {
  const f = parseFecha(s ?? '');
  return f ? `${f.y}-${String(f.m).padStart(2, '0')}-${String(f.d).padStart(2, '0')}` : '';
}
function fromIso(s: string): string {
  const f = parseFecha(s);
  return f ? `${String(f.d).padStart(2, '0')}-${String(f.m).padStart(2, '0')}-${f.y}` : '';
}

/** Lee la imagen y la reduce (máx. `max` px) para no llenar localStorage. Los SVG se dejan igual. */
function imageToDataUrl(file: File, max = 900): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = reject;
    r.onload = () => {
      const src = String(r.result);
      if (file.type === 'image/svg+xml') return resolve(src);
      const img = new Image();
      img.onerror = () => resolve(src);
      img.onload = () => {
        const k = Math.min(1, max / Math.max(img.width, img.height));
        if (k === 1 && file.size < 400_000) return resolve(src);
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * k);
        c.height = Math.round(img.height * k);
        c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/png'));
      };
      img.src = src;
    };
    r.readAsDataURL(file);
  });
}

/** Completa campos de cotizaciones guardadas con versiones anteriores. */
function normalize(c: Cotizacion): Cotizacion {
  c.items ??= [];
  c.terminos ??= [];
  c.coloresOverride ??= {};
  c.cliente ??= { nombre: '', nit: '' };
  c.cobro ??= {};
  c.titulo ??= 'Propuesta económica';
  c.estado = estadoDe(c);
  c.diseno = disenoDe(c);
  c.branding.contacto ??= { web: '', email: '', cel: '', ciudad: '', pais: '' };
  c.branding.representante ??= { nombre: '', cedula: '' };
  return c;
}

// ── Guardado y vista previa ──────────────────────────────────────────────────

let marcaVista: string | null = null; // la marca tal como se cargó o se guardó por última vez

function scheduleAutosave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    try {
      const marca = JSON.stringify({ ...state.branding, actualizado: undefined });
      if (marcaVista !== null && marca !== marcaVista) state.branding.actualizado = new Date().toISOString();
      marcaVista = marca;
      saveDraft(state);
      if (!marcaPropia) guardarEnPerfil();
      programarRespaldo();
    } catch {
      toast('El navegador no tiene espacio para guardar. Usa imágenes más livianas.', 'err');
    }
  }, 400);
}

let costoMoney: { paint: () => void } | null = null;
let renderSeq = 0;
/** 'width' = ocupa el ancho disponible, 'page' = documento completo a la vista, número = zoom fijo. */
// Zoom de la vista previa: en PC arranca en "Página" (el documento completo a lo alto), en el
// celular en "Ancho" (a página completa quedaría diminuto). Se recuerda la última elección.
const ZOOM_KEY = 'cotizador:zoom';
let zoomMode: 'width' | 'page' | number = (() => {
  try { const z = localStorage.getItem(ZOOM_KEY); if (z === 'width' || z === 'page') return z; } catch { /* sin storage */ }
  return matchMedia('(max-width: 860px)').matches ? 'width' : 'page';
})();
const recordarZoom = (z: 'width' | 'page') => { try { localStorage.setItem(ZOOM_KEY, z); } catch { /* sin storage */ } };
let zoomK = 1;
let docSize = { width: 1080, height: 1400 };
const HOJA = 1056; // alto de una hoja carta en px CSS (cuenta de cobro)

function frames() {
  const stage = $('previewStage');
  return {
    stage,
    front: stage.querySelector('.pv-frame.front') as HTMLIFrameElement,
    back: stage.querySelector('.pv-frame.back') as HTMLIFrameElement,
  };
}

function applyZoom() {
  const { stage, front } = frames();
  const scroll = $('previewScroll');
  const pad = parseFloat(getComputedStyle(scroll).paddingLeft) * 2;
  const avail = scroll.clientWidth - pad;
  if (avail <= 0) return; // vista previa oculta (modo celular): se ajusta al mostrarla
  const availH = scroll.clientHeight - pad;
  // En "Página" una cuenta de varias hojas se ajusta a una hoja (las demás se ven bajando)
  const altoPagina = muestraCuenta() ? Math.min(docSize.height, HOJA) : docSize.height;
  const k = zoomMode === 'width' ? Math.min(1.6, avail / docSize.width)
    : zoomMode === 'page' ? Math.min(avail / docSize.width, availH / altoPagina)
    : zoomMode;
  zoomK = k;
  $('zoomLabel').textContent = `${Math.round(k * 100)}%`;
  $('zoomWidth').classList.toggle('active', zoomMode === 'width');
  $('zoomPage').classList.toggle('active', zoomMode === 'page');
  stage.style.width = `${docSize.width * k}px`;
  stage.style.height = `${docSize.height * k}px`;
  // El borde del documento escalado cae entre píxeles y se mezcla con el fondo blanco del
  // contenedor (línea clara junto a bordes oscuros). Se dibuja 1 px más grande por lado y
  // el contenedor (overflow: hidden) lo recorta.
  const kx = (docSize.width * k + 2) / docSize.width;
  const ky = (docSize.height * k + 2) / docSize.height;
  for (const f of [front, stage.querySelector('.pv-frame.back') as HTMLIFrameElement]) {
    f.style.transform = `translate(-1px, -1px) scale(${kx}, ${ky})`;
  }
  front.style.height = `${docSize.height}px`;
  // Corte entre hojas de la cuenta de cobro (solo en pantalla: el PDF ya va en hojas separadas)
  stage.querySelectorAll('.pv-corte').forEach((x) => x.remove());
  if (muestraCuenta()) {
    for (let i = 1; i < Math.round(docSize.height / HOJA); i++) {
      const c = Object.assign(document.createElement('div'), { className: 'pv-corte', textContent: `Hoja ${i + 1}` });
      c.style.top = `${i * HOJA * k}px`;
      stage.appendChild(c);
    }
  }
}

/** La vista previa muestra la cuenta de cobro en la pestaña Cobro y en las cuentas sueltas. */
const muestraCuenta = () => esCuenta(state) || tabActual === 'cobro';

/** Etiqueta del estado: en una cuenta suelta "cobrada" es "Por pagar". */
const etiquetaEstado = (c: Cotizacion) => (esCuenta(c) && estadoDe(c) === 'cobrada' ? 'Por pagar' : ESTADO_LABELS[estadoDe(c)]);

/** Renderiza en el iframe oculto y lo intercambia al terminar (sin parpadeo). */
async function renderPreview() {
  const seq = ++renderSeq;
  const { stage, front, back } = frames();
  // Skeleton solo si el render tarda (cambio de diseño, imágenes grandes); al escribir no parpadea
  const skel = window.setTimeout(() => stage.classList.add('loading'), 160);
  try {
    const cuentaVista = muestraCuenta();
    const size = await loadIntoFrame(back, cuentaVista ? cuentaHtml(state) : cotizacionHtml(state));
    if (seq !== renderSeq) return;
    clearTimeout(skel);
    stage.classList.remove('loading');
    docSize = size;
    back.style.height = `${size.height}px`;
    back.classList.replace('back', 'front');
    front.classList.replace('front', 'back');
    back.removeAttribute('aria-hidden');
    back.title = cuentaVista ? 'Vista previa de la cuenta de cobro' : 'Vista previa de la cotización';
    front.setAttribute('aria-hidden', 'true');
    front.title = '';
    applyZoom();
  } catch (e) {
    console.error(e);
  }
}

function schedulePreview() {
  if (renderTimer) clearTimeout(renderTimer);
  renderTimer = window.setTimeout(renderPreview, 120);
}

/** Refresca todo lo derivado del estado (total, etiquetas, vista previa, guardado). */
function refresh() {
  if (state.costoTotalAuto) state.costoTotal = totalReal(state);
  const total = formatCOP(totalReal(state));
  $('totalBig').textContent = total;
  $('previewTotal').textContent = `${muestraCuenta() ? formatCOP(valorCobro(state)) : total} COP`;
  $('docLabel').textContent = `${esCuenta(state) ? 'Cuenta de cobro' : 'Cotización'} ${numeroVisible(state)}${state.cliente?.nombre ? ' · ' + state.cliente.nombre : ''}`;
  $('itemsCount').textContent = String(state.items.length);
  const n = state.items.length;
  $('itemsSummary').textContent = `${n} ${n === 1 ? 'ítem' : 'ítems'}`;
  const sum = $('itemsTotal');
  if (sum.textContent !== total) { sum.textContent = total; pulse(sum); pulse($('totalBig')); }
  $('totalHint').textContent = state.costoTotalAuto ? `Suma de ${n} ${n === 1 ? 'ítem' : 'ítems'}` : 'Valor escrito a mano';
  ($('costoManualWrap') as HTMLElement).hidden = state.costoTotalAuto;
  const est = estadoDe(state);
  const badge = $('previewEstado');
  badge.textContent = etiquetaEstado(state);
  badge.style.setProperty('--dot', ESTADO_COLOR[est]);
  renderCobroResumen();
  renderValorCobro();
  renderExtras();
  schedulePreview();
  scheduleAutosave();
}

// ── Pestañas ─────────────────────────────────────────────────────────────────

// Pestañas visitadas, para que el gesto atrás vuelva a la anterior
const pilaTabs: string[] = [];
let tabActual = '';
let volviendoTab = false;

const TABS_COTIZACION = ['cotizacion', 'items', 'diseno'];

function showTab(tab: string) {
  if (esCuenta(state) && TABS_COTIZACION.includes(tab)) tab = 'cobro'; // una cuenta suelta no tiene esas pestañas
  if (tabActual && tabActual !== tab && !volviendoTab) { pilaTabs.push(tabActual); if (pilaTabs.length > 20) pilaTabs.shift(); }
  const cuentaAntes = muestraCuenta();
  tabActual = tab;
  if (cuentaAntes !== muestraCuenta()) refresh(); // la vista previa pasa de la cotización a la cuenta o al revés
  document.querySelectorAll<HTMLElement>('.tab').forEach((t) => {
    const on = t.dataset.tab === tab;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll<HTMLElement>('.pane').forEach((p) => p.classList.toggle('active', p.dataset.pane === tab));
  document.querySelector('.panes')!.scrollTop = 0;
  requestAnimationFrame(() => document.querySelectorAll<HTMLTextAreaElement>('.pane.active textarea.auto').forEach(autosize));
  try { localStorage.setItem('cotizador:tab', tab); } catch { /* sin storage */ }
  if (tab === 'guardadas') renderSavedList();
  if (tab === 'diseno') renderDesign();
  ($('tab-' + tab) as HTMLElement).scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// ── Estado ───────────────────────────────────────────────────────────────────

function renderEstado() {
  const wrap = $('estadoGroup');
  const cur = estadoDe(state);
  document.querySelectorAll<HTMLElement>('#cobroEstado [data-estado]').forEach((b) => {
    const on = b.dataset.estado === cur;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  });
  wrap.innerHTML = ESTADOS.map((e) =>
    `<button type="button" role="radio" aria-checked="${e === cur}" class="${e === cur ? 'active' : ''}" data-estado="${e}" style="--dot:${ESTADO_COLOR[e]}">${ESTADO_LABELS[e]}</button>`
  ).join('');
}

// ── Ítems ────────────────────────────────────────────────────────────────────

/** Categorías del selector; los íconos que no estén en ninguna van a "Otros". */
function iconGroups(): { nombre: string; keys: IconKey[] }[] {
  const all = new Set(getAllIconKeys() as string[]);
  const groups = ICON_CATEGORIES.map((c) => ({ nombre: c.nombre, keys: c.keys.filter((k) => all.has(k)) as IconKey[] }));
  const used = new Set(groups.flatMap((g) => g.keys as string[]));
  const rest = [...all].filter((k) => !used.has(k)) as IconKey[];
  if (rest.length) groups.push({ nombre: 'Otros', keys: rest });
  return groups;
}

/** Selector de íconos: popover con buscador (hoja inferior en celular). */
let closeIconPicker: (() => void) | null = null;

function openIconPicker(anchor: HTMLElement, selected: IconKey, onPick: (k: IconKey) => void) {
  closeIconPicker?.();
  const pop = document.createElement('div');
  pop.className = 'ip';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Elegir ícono');
  pop.innerHTML = `
    <div class="ip-head"><input class="ip-search" type="search" placeholder="Buscar ícono: diseño, web, datos…" aria-label="Buscar ícono" /><button type="button" class="ip-x" aria-label="Cerrar">✕</button></div>
    <div class="ip-body">${iconGroups().map((g) => `
      <section class="ip-group"><h4>${g.nombre}</h4><div class="ip-grid">${g.keys.map((k) => `
        <button type="button" class="ip-item${k === selected ? ' active' : ''}" data-key="${k}" data-search="${escapeHtml(getIconSearchText(k))}">
          <img src="${buildIconDataUrl(k, k === selected ? '#1a1a10' : '#e8eaee')}" alt="" /><span>${escapeHtml(getIconLabel(k))}</span>
        </button>`).join('')}</div></section>`).join('')}
      <p class="ip-empty" hidden>Ningún ícono coincide. Prueba con otra palabra.</p></div>`;
  document.body.appendChild(pop);
  const mobile = window.matchMedia('(max-width: 860px)').matches;
  if (mobile) pop.classList.add('sheet');
  else {
    const r = anchor.getBoundingClientRect();
    const w = pop.offsetWidth, h = pop.offsetHeight;
    pop.style.left = `${Math.min(window.innerWidth - w - 12, Math.max(12, r.left))}px`;
    pop.style.top = `${r.bottom + 8 + h > window.innerHeight - 12 ? Math.max(12, r.top - h - 8) : r.bottom + 8}px`;
  }
  void pop.offsetWidth; // fuerza el estilo inicial para que la transición de entrada se vea
  pop.classList.add('on');
  const search = pop.querySelector('.ip-search') as HTMLInputElement;
  search.addEventListener('input', () => {
    const q = search.value.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
    let any = false;
    pop.querySelectorAll<HTMLElement>('.ip-group').forEach((g) => {
      let n = 0;
      g.querySelectorAll<HTMLElement>('.ip-item').forEach((b) => {
        const hit = !q || q.split(/s+/).every((w) => (b.dataset.search ?? '').includes(w));
        b.hidden = !hit;
        if (hit) n++;
      });
      g.hidden = !n;
      any ||= n > 0;
    });
    (pop.querySelector('.ip-empty') as HTMLElement).hidden = any;
  });
  const close = () => {
    pop.remove();
    document.removeEventListener('pointerdown', onDoc, true);
    document.removeEventListener('keydown', onKey);
    if (closeIconPicker === close) closeIconPicker = null;
  };
  const onDoc = (ev: Event) => { if (!pop.contains(ev.target as Node) && !anchor.contains(ev.target as Node)) close(); };
  const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { close(); anchor.focus(); } };
  pop.addEventListener('click', (ev) => {
    if ((ev.target as HTMLElement).closest('.ip-x')) { close(); return; }
    const k = (ev.target as HTMLElement).closest<HTMLElement>('[data-key]')?.dataset.key as IconKey | undefined;
    if (!k) return;
    close();
    onPick(k);
    anchor.focus();
  });
  document.addEventListener('pointerdown', onDoc, true);
  document.addEventListener('keydown', onKey);
  closeIconPicker = close;
  if (!mobile) search.focus();
}

function updateSortButtons() {
  const labels: Record<SortField, string> = { precio: 'Precio', titulo: 'Título', tipo: 'Tipo' };
  (Object.keys(labels) as SortField[]).forEach((f) => {
    const btn = $(`sort-${f}`);
    btn.classList.toggle('sort-active', sortField === f);
    btn.textContent = labels[f] + (sortField === f ? (sortDir === 'asc' ? ' ↑' : ' ↓') : '');
  });
}

function applySort(field: SortField) {
  if (sortField === field) sortDir = sortDir === 'asc' ? 'desc' : 'asc';
  else { sortField = field; sortDir = 'asc'; }
  const before = cardRects();
  // Con grupos se ordena dentro de cada uno; los grupos quedan donde estaban
  const orden = new Map<string, number>();
  state.items.forEach((it) => { if (!orden.has(grupoDe(it))) orden.set(grupoDe(it), orden.size); });
  state.items.sort((a, b) => {
    const og = orden.get(grupoDe(a))! - orden.get(grupoDe(b))!;
    if (og) return og;
    let cmp = 0;
    if (field === 'precio') cmp = valorItem(a) - valorItem(b);
    else if (field === 'titulo') cmp = (a.titulo || '').localeCompare(b.titulo || '', 'es', { sensitivity: 'base' });
    else cmp = getIconLabel(a.iconKey).localeCompare(getIconLabel(b.iconKey), 'es', { sensitivity: 'base' });
    return sortDir === 'asc' ? cmp : -cmp;
  });
  updateSortButtons();
  renderItems();
  flip(before);
  refresh();
}

const svgI = (d: string) => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICONS: Record<string, string> = {
  up: svgI('<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>'),
  down: svgI('<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>'),
  copy: svgI('<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'),
  collapse: svgI('<path d="m18 15-6-6-6 6"/>'),
  expand: svgI('<path d="m6 9 6 6 6-6"/>'),
  bookmark: svgI('<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/>'),
  trash: svgI('<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>'),
};

// ── Animaciones de la lista (FLIP: las tarjetas se deslizan a su nueva posición) ──
function cardRects(): Map<string, DOMRect> {
  const m = new Map<string, DOMRect>();
  $('items').querySelectorAll<HTMLElement>('.item-card').forEach((c) => m.set(c.dataset.id!, c.getBoundingClientRect()));
  return m;
}

function flip(before: Map<string, DOMRect>, enterId?: string) {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  $('items').querySelectorAll<HTMLElement>('.item-card').forEach((c) => {
    const old = before.get(c.dataset.id!);
    if (c.dataset.id === enterId || !old) {
      if (c.dataset.id === enterId) c.classList.add('enter');
      return;
    }
    const dy = old.top - c.getBoundingClientRect().top;
    if (!dy || reduce) return;
    c.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 280, easing: 'cubic-bezier(.2,.8,.2,1)' });
  });
}

export function autosize(el: HTMLTextAreaElement) {
  if (!el.offsetParent) return; // oculto: se ajusta al mostrar la pestaña
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight + 2, 420)}px`;
  el.toggleAttribute('data-long', el.scrollHeight > 126); // descripciones largas se ven recortadas hasta editarlas
}

/** El campo Grupo solo se ve con "Separar por fases o secciones" (se prende solo si la cotización ya tiene grupos). */
let verGrupos = false;

function renderItems() {
  const wrap = $('items');
  wrap.innerHTML = '';
  wrap.classList.toggle('con-grupos', verGrupos);
  $in('agruparItems').checked = verGrupos;
  const allCollapsed = state.items.length > 0 && state.items.every((it) => collapsedItems.has(it.id));
  $('toggleAllItems').textContent = allCollapsed ? 'Expandir todo' : 'Colapsar todo';

  state.items.forEach((it, idx) => {
    if (it.unidad && !unidadDe(it)) it.unidad = undefined; // un número en Unidad (p. ej. "-1") era un error de digitación
    const collapsed = collapsedItems.has(it.id);
    const card = document.createElement('div');
    card.className = 'item-card' + (collapsed ? ' item-collapsed' : '');
    card.dataset.id = it.id;
    const btn = (action: string, label: string, icon: string, extra = '') =>
      `<button type="button" class="icon-btn${action === 'remove' ? ' danger' : ''}" data-action="${action}" title="${label}" aria-label="${label}" ${extra}>${ICONS[icon]}</button>`;
    const iconBtn = `<button type="button" class="ic-icon" data-action="icon" title="Ícono: ${escapeHtml(getIconLabel(it.iconKey))} (cambiar)" aria-label="Cambiar ícono, actual: ${escapeHtml(getIconLabel(it.iconKey))}"><img src="${buildIconDataUrl(it.iconKey, '#e8eaee')}" alt="" /></button>`;
    if (collapsed) {
      card.innerHTML = `<div class="ic-top ic-compact" data-action="toggle" title="Mostrar detalles">
        ${iconBtn}
        <span class="ic-ctitle">${escapeHtml(it.titulo || 'Ítem sin título')}</span>
        <span class="ic-cval">${formatCOP(valorItem(it))}</span>
        ${btn('toggle', 'Mostrar detalles', 'expand')}</div>`;
    } else {
      card.innerHTML = `
        <div class="ic-top">
          ${iconBtn}
          <input class="ic-title" type="text" data-action="titulo" value="${escapeHtml(it.titulo)}" placeholder="Nombre del servicio" aria-label="Título del ítem ${idx + 1}" />
          ${btn('toggle', 'Ocultar detalles', 'collapse')}
        </div>
        <textarea class="ic-desc auto" data-action="descripcion" rows="2" placeholder="Qué incluye: entregables, alcance, número de revisiones…" aria-label="Descripción del ítem ${idx + 1}">${escapeHtml(it.descripcion)}</textarea>
        <label class="ic-group"><span>Grupo</span><input type="text" list="gruposItems" data-action="grupo" value="${escapeHtml(it.grupo ?? '')}" placeholder="Ej.: Fase 1, Etapa 2, Materiales…" aria-label="Grupo del ítem ${idx + 1}" /></label>
        <div class="ic-price">
          <label class="ic-qty"><span>Cantidad</span><input type="text" inputmode="decimal" data-action="cantidad" value="${String(cantidadDe(it)).replace('.', ',')}" aria-label="Cantidad del ítem ${idx + 1}" /></label>
          <label class="ic-unit"><span>Unidad</span><input type="text" list="unidades" data-action="unidad" value="${escapeHtml(it.unidad ?? '')}" placeholder="und" aria-label="Unidad del ítem ${idx + 1}" /></label>
          <span class="ic-x" aria-hidden="true">×</span>
          <label class="ic-unitprice"><span>Precio unitario</span><input class="valor-slot" aria-label="Precio unitario del ítem ${idx + 1}" /></label>
          ${(state.impuestos?.ivaModo ?? 'ninguno') === 'ninguno' ? '' : `<label class="ic-iva"><span>IVA</span><select data-action="iva" aria-label="IVA del ítem ${idx + 1}">
            <option value=""${it.ivaTasa == null ? ' selected' : ''}>General (${ivaGeneral(state)}%)</option>
            ${[19, 5, 0].map((t) => `<option value="${t}"${it.ivaTasa === t ? ' selected' : ''}>${t ? t + '%' : 'Exento (0%)'}</option>`).join('')}
          </select></label>`}
        </div>
        <div class="ic-bottom">
          <div class="ic-actions">
            <span class="ic-num">#${idx + 1}</span>
            ${btn('up', 'Subir', 'up', idx === 0 ? 'disabled' : '')}${btn('down', 'Bajar', 'down', idx === state.items.length - 1 ? 'disabled' : '')}${btn('dup', 'Duplicar', 'copy')}${btn('cat', 'Guardar en el catálogo', 'bookmark')}${btn('remove', 'Eliminar', 'trash')}
          </div>
          <span class="ic-sub">Valor del ítem <b data-sub>${formatCOP(valorItem(it))}</b></span>
        </div>`;
      moneyField(card.querySelector('.valor-slot') as HTMLInputElement, () => it.valor, (v) => { it.valor = v; updSub(); refresh(); });
    }
    const updSub = () => {
      const el = card.querySelector<HTMLElement>('[data-sub]');
      if (el && el.textContent !== formatCOP(valorItem(it))) { el.textContent = formatCOP(valorItem(it)); pulse(el); }
      if (grupoDe(it)) pintarGrupos();
    };
    card.addEventListener('input', (ev) => {
      const t = ev.target as HTMLInputElement | HTMLTextAreaElement;
      if (t.dataset.action === 'titulo') it.titulo = t.value;
      else if (t.dataset.action === 'descripcion') { it.descripcion = t.value; autosize(t as HTMLTextAreaElement); }
      else if (t.dataset.action === 'cantidad') {
        t.value = t.value.replace(/[^\d,]/g, '').replace(/,(?=.*,)/g, '');
        const q = parseFloat(t.value.replace(',', '.'));
        it.cantidad = Number.isFinite(q) && q > 0 ? q : 1;
        updSub();
      } else if (t.dataset.action === 'unidad') {
        const u = t.value.trim();
        const numero = /^[-+\d.,\s]+$/.test(u) && u !== '';
        t.classList.toggle('invalid', numero);
        t.title = numero ? 'La unidad es un texto (und, m, hora…). La cantidad va en el campo Cantidad.' : '';
        it.unidad = u && !numero ? u : undefined;
      }
      else if (t.dataset.action === 'iva') it.ivaTasa = t.value === '' ? undefined : Number(t.value);
      else if (t.dataset.action === 'grupo') { it.grupo = t.value.trim() ? t.value : undefined; pintarGrupos(); }
      else return;
      refresh();
    });
    card.addEventListener('change', (ev) => {
      if ((ev.target as HTMLElement).dataset.action === 'grupo') acomodarEnGrupo(it);
    });
    card.addEventListener('click', (ev) => {
      const el = (ev.target as HTMLElement).closest<HTMLElement>('[data-action]');
      const action = el?.dataset.action;
      if (!action || el?.hasAttribute('disabled')) return;
      if (action === 'icon') {
        ev.stopPropagation();
        openIconPicker(el!, it.iconKey, (k) => { it.iconKey = k; renderItems(); refresh(); flash(it.id); });
        return;
      }
      if (action === 'remove') { removeItem(it.id); return; }
      if (action === 'cat') { guardarEnCatalogo(it); pulse(el!); return; }
      const before = cardRects();
      let enter: string | undefined;
      if (action === 'dup') {
        const copy = { ...it, id: makeId() };
        state.items.splice(idx + 1, 0, copy);
        state.opciones?.forEach((o) => { if (o.items.includes(it.id)) o.items.push(copy.id); });
        enter = copy.id;
        toast('Ítem duplicado');
      } else if ((action === 'up' && idx > 0) || (action === 'down' && idx < state.items.length - 1)) {
        const j = action === 'up' ? idx - 1 : idx + 1;
        const vecino = state.items[j];
        // En el borde de un grupo, subir o bajar lo pasa al grupo vecino (el encabezado se corre)
        if (verGrupos && grupoDe(vecino) !== grupoDe(it)) {
          it.grupo = grupoDe(vecino) ? vecino.grupo : undefined;
          toast(`"${it.titulo || 'Ítem'}" pasó a ${grupoDe(it) || 'los ítems sin grupo'}`);
        } else [state.items[j], state.items[idx]] = [state.items[idx], state.items[j]];
      } else if (action === 'toggle') {
        if (collapsedItems.has(it.id)) collapsedItems.delete(it.id); else collapsedItems.add(it.id);
        renderItems();
        flip(before);
        return;
      } else return;
      renderItems();
      flip(before, enter);
      refresh();
      if (enter) wrap.querySelector<HTMLElement>(`[data-id="${enter}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      // Mantiene el foco en el botón que se usó (para mover varias veces con teclado)
      wrap.querySelector<HTMLElement>(`[data-id="${it.id}"] [data-action="${action}"]`)?.focus({ preventScroll: true });
    });
    wrap.appendChild(card);
  });
  pintarGrupos();
  renderOpciones();
  requestAnimationFrame(() => wrap.querySelectorAll<HTMLTextAreaElement>('textarea.auto').forEach(autosize));
}

/**
 * Al escribir el grupo de un ítem: si ese grupo ya existe, el ítem se va junto a los demás;
 * si es nuevo y quedó partiendo otro grupo en dos, pasa al final de ese grupo.
 */
function acomodarEnGrupo(it: Item) {
  const idx = state.items.indexOf(it);
  const g = grupoDe(it);
  const resto = state.items.filter((x) => x !== it).map(grupoDe);
  let dest = idx;
  let msg = '';
  const ult = g ? resto.lastIndexOf(g) : -1;
  if (ult >= 0) {
    if (idx >= resto.indexOf(g) && idx <= ult + 1) return; // ya está con su grupo
    dest = ult + 1;
    msg = `Moví "${it.titulo || 'el ítem'}" junto a los demás de ${g}`;
  } else {
    const otro = resto[idx - 1];
    if (idx === 0 || idx >= resto.length || otro !== resto[idx] || otro === g) return;
    while (dest < resto.length && resto[dest] === otro) dest++;
    msg = `Moví "${it.titulo || 'el ítem'}" después de ${otro || 'los ítems sin grupo'}`;
  }
  const before = cardRects();
  state.items.splice(idx, 1);
  state.items.splice(dest, 0, it);
  renderItems();
  flip(before);
  refresh();
  flash(it.id);
  $('items').querySelector<HTMLElement>(`[data-id="${it.id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  toast(msg);
}

/** Encabezados de grupo entre las tarjetas; se rehacen solos (sin tocar las tarjetas, así no se pierde el foco). */
function pintarGrupos() {
  const wrap = $('items');
  wrap.querySelectorAll('.items-grp').forEach((x) => x.remove());
  const grupos = gruposItems(state.items);
  state.items.forEach((it, i) => {
    const g = grupos[i];
    if (!g) return;
    const h = document.createElement('div');
    h.className = 'items-grp';
    h.innerHTML = `<span>${escapeHtml(g.nombre)}</span><small>${g.cantidad} ${g.cantidad === 1 ? 'ítem' : 'ítems'} · <b>${formatCOP(g.subtotal)}</b></small>`;
    wrap.querySelector(`.item-card[data-id="${it.id}"]`)?.before(h);
  });
  $('gruposItems').innerHTML = [...new Set(state.items.map(grupoDe).filter(Boolean))].map((g) => `<option value="${escapeHtml(g)}"></option>`).join('');
}

function flash(id: string) {
  const c = $('items').querySelector<HTMLElement>(`[data-id="${id}"]`);
  c?.classList.remove('enter');
  void c?.offsetWidth;
  c?.classList.add('enter');
}

/** Elimina con animación y ofrece deshacer (sin ventana de confirmación). */
function removeItem(id: string) {
  const idx = state.items.findIndex((x) => x.id === id);
  if (idx < 0) return;
  const card = $('items').querySelector<HTMLElement>(`[data-id="${id}"]`);
  const doRemove = () => {
    const before = cardRects();
    const [removed] = state.items.splice(idx, 1);
    collapsedItems.delete(id);
    if (!state.items.length) state.items.push({ id: makeId(), iconKey: 'code', titulo: '', descripcion: '', valor: 0 });
    renderItems();
    flip(before);
    refresh();
    toast(`Eliminaste "${removed.titulo || 'ítem sin título'}"`, 'ok', {
      label: 'Deshacer',
      run: () => {
        const b = cardRects();
        if (state.items.length === 1 && !state.items[0].titulo && !state.items[0].descripcion && !state.items[0].valor) state.items = [];
        state.items.splice(Math.min(idx, state.items.length), 0, removed);
        renderItems();
        flip(b, removed.id);
        refresh();
      },
    });
  };
  if (!card || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { doRemove(); return; }
  const h = card.offsetHeight;
  card.animate([
    { opacity: 1, transform: 'none', height: `${h}px` },
    { opacity: 0, transform: 'translateX(-24px) scale(.98)', height: `${h}px`, offset: 0.6 },
    { opacity: 0, transform: 'translateX(-24px) scale(.98)', height: '0px', marginTop: `-${parseFloat(getComputedStyle($('items')).rowGap) || 10}px`, paddingTop: '0', paddingBottom: '0' },
  ], { duration: 320, easing: 'ease-in' }).onfinish = doRemove;
}

// ── Diseño ───────────────────────────────────────────────────────────────────

/** Miniatura esquemática de cada diseño, pintada con los colores actuales. */
function thumb(id: DisenoId, p: string, s: string): string {
  const t = buildTheme({ primary: p, secondary: s });
  const g = (x: number, y: number, w: number, h: number, bg: string, extra = '') =>
    `<i style="left:${x}%;top:${y}%;width:${w}%;height:${h}%;background:${bg};${extra}"></i>`;
  const lines = (x: number, y: number, n: number, gap = 7, w = 60, c = '#d5d8de') =>
    Array.from({ length: n }, (_, i) => g(x, y + i * gap, w - (i % 2) * 12, 2.2, c, 'border-radius:2px')).join('');
  switch (id) {
    case 'clasica': return g(0, 0, 100, 30, `linear-gradient(111deg,${p},${t.pDeep})`) + g(8, 6, 50, 5, t.onP) + g(62, 6, 18, 5, s) + g(8, 26, 84, 18, '#fff', 'border:1px solid #e3e3e3') + g(8, 44, 84, 18, '#fff', 'border:1px solid #e3e3e3') + g(8, 62, 84, 18, '#fff', 'border:1px solid #e3e3e3') + g(8, 86, 84, 6, '#eee');
    case 'bloque': return g(0, 0, 100, 100, t.pSofter) + g(0, 0, 58, 22, p) + g(58, 0, 42, 22, s) + g(6, 6, 40, 5, s) + g(6, 34, 88, 5, s) + g(74, 34, 20, 5, p) + lines(8, 44, 5, 6, 80) + g(56, 78, 38, 6, s) + g(0, 93, 100, 7, p);
    case 'noche': return g(0, 0, 100, 100, p) + g(-30, -24, 60, 46, 'transparent', `border:5px solid ${s};border-radius:50%`) + g(70, 80, 60, 46, 'transparent', `border:5px solid ${s};border-radius:50%`) + g(56, 14, 34, 4, s) + lines(10, 36, 6, 7, 80, 'rgba(255,255,255,.35)') + g(64, 80, 26, 5, '#fff');
    case 'diagonal': return g(8, 7, 50, 6, t.pDeep) + g(0, 20, 50, 6, p, 'clip-path:polygon(0 0,100% 0,85% 100%,0 100%)') + g(46, 20, 54, 6, s, 'clip-path:polygon(10% 0,100% 0,100% 100%,0 100%)') + g(8, 40, 84, 5, t.pDeep) + g(8, 45, 8, 30, p) + lines(20, 48, 4, 7, 70) + g(78, 72, 14, 4, s) + g(0, 86, 42, 14, p) + g(42, 86, 58, 14, s);
    case 'estudio': return g(0, 0, 100, 4, p) + g(0, 0, 12, 9, s, 'clip-path:polygon(0 0,100% 0,0 100%)') + g(8, 10, 50, 7, '#1c1d21') + g(8, 36, 84, 5, s) + lines(10, 44, 5, 6, 78) + g(0, 76, 100, 6, p) + g(0, 96, 100, 4, p) + g(88, 91, 12, 9, s, 'clip-path:polygon(100% 0,100% 100%,0 100%)');
    case 'editorial': return g(10, 8, 34, 9, p) + g(62, 9, 28, 4, '#555') + g(10, 32, 80, 3, p) + lines(10, 42, 6, 6, 80) + g(62, 80, 28, 4, p) + g(10, 88, 80, 1.5, p);
    case 'redonda': return g(8, 6, 30, 5, p) + g(0, 18, 100, 22, p) + g(52, 12, 40, 14, '#fff', 'border-radius:0 0 12px 12px') + g(58, 17, 28, 4, s) + g(6, 34, 88, 46, '#fff', 'border-radius:12px 12px 0 0') + lines(12, 42, 5, 7, 76) + g(0, 82, 46, 10, p) + g(0, 96, 100, 4, s);
    case 'panel': return g(0, 0, 100, 34, p) + g(8, 8, 46, 6, t.onP) + g(8, 19, 12, 4, s, 'border-radius:4px') + g(22, 19, 12, 4, s, 'border-radius:4px') + g(6, 27, 42, 13, '#fff', 'border-radius:4px;box-shadow:0 1px 3px rgba(0,0,0,.25)') + g(52, 27, 42, 13, '#fff', 'border-radius:4px;box-shadow:0 1px 3px rgba(0,0,0,.25)') + Array.from({ length: 3 }, (_, i) => g(6, 46 + i * 11, 88, 9, t.pSofter, 'border-radius:4px') + g(8, 47.5 + i * 11, 6, 6, p, 'border-radius:2px')).join('') + g(56, 82, 38, 7, p, 'border-radius:4px') + g(0, 94, 100, 6, p);
    case 'corporativa': return g(0, 0, 100, 3, p) + g(0, 3, 100, 1.5, s) + g(8, 10, 16, 7, p, 'border-radius:2px') + g(60, 10, 32, 4, t.pDeep) + g(72, 16, 20, 2.5, '#c9cdd4') + g(8, 25, 84, 11, '#fff', 'border:1px solid #dfe2e6') + g(8, 42, 84, 5, p) + Array.from({ length: 4 }, (_, i) => g(8, 47 + i * 6, 84, 6, i % 2 ? t.pSofter : '#fff')).join('') + g(62, 76, 30, 1, p) + g(70, 79, 22, 4, t.pDeep) + g(0, 95, 100, 0.8, '#d5d8de');
    case 'mosaico': return g(0, 0, 100, 100, t.pSofter) + g(66, 0, 34, 30, p) + g(6, 9, 46, 8, t.pDeep) + g(6, 21, 30, 3, '#b9bec6') + Array.from({ length: 3 }, (_, i) => g(6 + (i % 2) * 45, 35 + Math.floor(i / 2) * 25, 42, 21, '#fff', `border-radius:5px;border-top:3px solid ${s}`) + g(9 + (i % 2) * 45, 39 + Math.floor(i / 2) * 25, 8, 6, s, 'border-radius:50%')).join('') + g(51, 60, 42, 21, p, 'border-radius:5px') + g(0, 92, 100, 8, p);
    case 'lateral': return g(0, 0, 32, 100, p) + g(6, 6, 20, 10, '#fff', 'border-radius:4px') + g(6, 40, 18, 4, s) + g(40, 8, 48, 6, t.pDeep) + Array.from({ length: 4 }, (_, i) => g(40, 22 + i * 17, 52, 13, '#fff', `border:1px solid #dfe2e6;border-left:3px solid ${s};border-radius:4px`)).join('');
  }
}

function renderDesign() {
  const { primary, secondary } = coloresDe(state);
  const cur = disenoDe(state);
  $('designGallery').innerHTML = DISENOS.map((d) => `
    <button type="button" class="design${d.id === cur ? ' active' : ''}" data-diseno="${d.id}" aria-pressed="${d.id === cur}" title="${d.descripcion}">
      <div class="thumb">${thumb(d.id, primary, secondary)}</div>
      <div><b>${d.nombre}</b><small>${d.descripcion}</small></div>
    </button>`).join('');
  renderContrast(primary, secondary);
  $('colorPrimarySw').style.background = primary;
  $('colorSecondarySw').style.background = secondary;
  $('colorPrimaryHex').textContent = primary.toUpperCase();
  $('colorSecondaryHex').textContent = secondary.toUpperCase();
  const same = (p: { primary: string; secondary: string }) =>
    p.primary.toLowerCase() === primary.toLowerCase() && p.secondary.toLowerCase() === secondary.toLowerCase();
  const chip = (p: { primary: string; secondary: string; nombre?: string }, attr: string, del = '') =>
    `<span class="palette-wrap"><button type="button" class="palette${same(p) ? ' active' : ''}" ${attr} title="${p.nombre ?? `${p.primary} · ${p.secondary}`}"><i style="background:${p.primary}"></i><i style="background:${p.secondary}"></i></button>${del}</span>`;
  $('paletteRow').innerHTML = PALETAS.map((p, i) => chip(p, `data-paleta="${i}"`)).join('');
  const mine = misPaletas();
  $('myPalettes').innerHTML = mine.length
    ? mine.map((p, i) => chip(p, `data-mia="${i}"`, `<button type="button" class="palette-del" data-del="${i}" title="Quitar paleta" aria-label="Quitar paleta">×</button>`)).join('')
    : '<span class="hint">Guarda aquí los colores de tu marca o de tus clientes.</span>';
  const save = $('savePalette') as HTMLButtonElement;
  const yaMia = mine.some(same), rapida = PALETAS.some(same);
  save.disabled = yaMia || rapida;
  save.textContent = yaMia ? '✓ Guardada en tus paletas' : rapida ? '✓ Es una paleta rápida' : '＋ Guardar mis colores';
  save.title = save.disabled ? '' : 'Guarda el principal y el secundario actuales para usarlos en otras cotizaciones';
}

/** Medidor de contraste entre principal y secundario, con arreglos de un clic. */
function renderContrast(primary: string, secondary: string) {
  const r = contrastReport({ primary, secondary });
  const ratio = r.ratio.toFixed(1).replace('.', ',');
  const box = $('contrastBox');
  box.className = `contrast ${r.level}`;
  const sample = `<span class="contrast-sample" style="background:${primary};color:${secondary}" aria-hidden="true">Aa</span>`;
  if (r.level === 'bien') {
    box.innerHTML = `${sample}<div><b>Buen contraste (${ratio}:1)</b><span>El secundario se lee bien sobre el principal.</span></div>`;
    return;
  }
  const fixed = readableOn(secondary, primary, 4.5);
  box.innerHTML = `${sample}<div><b>${r.level === 'justo' ? `Contraste justo (${ratio}:1)` : `Poco contraste (${ratio}:1)`}</b>
    <span>${r.level === 'justo' ? 'Se lee en títulos grandes, pero los textos pequeños pueden costar.' : 'El secundario casi no se ve sobre el principal. En el documento lo ajustamos solo a un tono legible, pero puedes elegirlo tú:'}</span>
    <div class="contrast-fixes">
      <button type="button" data-fix="${fixed}"><i style="background:${fixed}"></i>Usar tono legible</button>
      <button type="button" data-fix="swap">Intercambiar</button>
      <button type="button" data-fix="suggest">Colores sugeridos</button>
    </div></div>`;
}

// Paletas propias en localStorage
/** Animación tipo burbuja: la paleta entra con rebote o se encoge y desaparece. */
function burbuja(el: Element | null, entra: boolean): Promise<void> {
  if (!el || matchMedia('(prefers-reduced-motion: reduce)').matches) return Promise.resolve();
  const kf = entra
    ? [{ transform: 'scale(0)', opacity: 0 }, { transform: 'scale(1.22)', opacity: 1, offset: 0.55 }, { transform: 'scale(.92)', offset: 0.78 }, { transform: 'scale(1)', opacity: 1 }]
    : [{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(1.18)', opacity: 1, offset: 0.35 }, { transform: 'scale(0)', opacity: 0 }];
  const anim = el.animate(kf, { duration: entra ? 520 : 320, easing: entra ? 'cubic-bezier(.2,.8,.2,1)' : 'ease-in', fill: entra ? 'none' : 'forwards' });
  // La salida se queda en escala 0 hasta que quien llama esconde o reemplaza el elemento; después se cancela
  // para que el mismo elemento (logo, firma) vuelva a verse cuando se cargue otro.
  return anim.finished.then(() => { if (!entra) setTimeout(() => anim.cancel(), 60); }, () => undefined);
}

const PALETAS_KEY = 'cotizador:paletas';
function misPaletas(): { primary: string; secondary: string }[] {
  try { return JSON.parse(localStorage.getItem(PALETAS_KEY) || '[]'); } catch { return []; }
}
function guardarPaletas(list: { primary: string; secondary: string }[]) {
  try { localStorage.setItem(PALETAS_KEY, JSON.stringify(list.slice(0, 24))); programarRespaldo(); } catch { toast('No se pudo guardar la paleta', 'err'); }
}

function setColores(primary: string, secondary: string) {
  state.colores = { primary: primary.toUpperCase(), secondary: secondary.toUpperCase() };
  state.coloresOverride = {};
  renderDesign();
  refresh();
  guardarEstiloEnPerfil();
}

/** Persona natural o empresa: qué campos y etiquetas muestra Mi marca y el aviso de Cobro. */
function aplicarTipoPersona() {
  const emp = esEmpresa(state.branding);
  document.querySelectorAll<HTMLElement>('#tipoPersona [data-tipo]').forEach((b) => {
    const on = (b.dataset.tipo === 'empresa') === emp;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  });
  ($('empresaCampos') as HTMLElement).hidden = !emp;
  ($('cargoWrap') as HTMLElement).hidden = !emp;
  ($('nombreLegalWrap') as HTMLElement).hidden = emp; // en una empresa es la razón social
  ($('cobroAvisoEmpresa') as HTMLElement).hidden = !emp;
  $('repNombreLbl').textContent = emp ? 'Nombre de quien firma' : 'Nombre';
  $('repCedulaLbl').textContent = emp ? 'Su cédula' : 'Cédula / NIT';
  $('cobroEmNombreLbl').textContent = emp ? 'Razón social' : 'Nombre completo';
  $('cobroEmCedulaLbl').textContent = emp ? 'NIT' : 'Cédula';
  $('tipoHint').textContent = emp
    ? 'Los documentos muestran la razón social y el NIT; bajo la firma va el nombre, el cargo y la empresa.'
    : 'Los documentos muestran tu nombre y tu cédula. Si cotizas a nombre de una empresa, elige Empresa.';
}

// ── Marca: logo y firma ──────────────────────────────────────────────────────

function paintImages() {
  const logo = state.branding.logoDataUrl;
  ($('logoPreview') as HTMLImageElement).src = logo || '';
  $('logoArea').classList.toggle('has-img', !!logo);
  ($('logoClear') as HTMLElement).hidden = !logo;
  // Estilo del logo: solo tiene sentido con logo; la vista previa de Mi marca lo refleja
  const estilo = state.branding.logoEstilo ?? 'original';
  ($('logoEstiloWrap') as HTMLElement).hidden = !logo;
  $('logoPreview').className = logoClase(state.branding).trim();
  const col = coloresDe(state);
  $('logoTinteUi').setAttribute('flood-color', estilo === 'secundario' ? col.secondary : col.primary);
  // Cada punto muestra el color que aplica (los dos últimos, los colores de la cotización)
  const puntos: Record<string, string> = {
    original: 'conic-gradient(#e8623a 0 33%, #4fd1c5 0 66%, #f2d22b 0)', fondo: 'radial-gradient(circle, #555 0 34%, #fff 36%)',
    blanco: '#ffffff', negro: '#111111', primario: col.primary, secundario: col.secondary,
  };
  document.querySelectorAll<HTMLElement>('#logoEstilo [data-logo]').forEach((b) => {
    b.style.setProperty('--dot', puntos[b.dataset.logo!] ?? 'var(--accent)');
    const on = b.dataset.logo === estilo;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  });
  const firma = state.branding.representante.firmaDataUrl;
  ($('firmaPreview') as HTMLImageElement).src = firma || '';
  $('firmaArea').classList.toggle('has-img', !!firma);
  ($('firmaClear') as HTMLElement).hidden = !firma;
}

function setupDrop(areaId: string, inputId: string, onFile: (f: File) => Promise<void>) {
  const area = $(areaId);
  const input = $in(inputId);
  area.addEventListener('click', () => input.click());
  area.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); input.click(); } });
  input.addEventListener('change', async () => {
    const f = input.files?.[0];
    if (f) await onFile(f);
    input.value = '';
  });
  area.addEventListener('dragover', (ev) => { ev.preventDefault(); area.classList.add('dragover'); });
  area.addEventListener('dragleave', () => area.classList.remove('dragover'));
  area.addEventListener('drop', async (ev) => {
    ev.preventDefault();
    area.classList.remove('dragover');
    const f = ev.dataTransfer?.files?.[0];
    if (f && f.type.startsWith('image/')) await onFile(f);
  });
}

// ── Cobro ────────────────────────────────────────────────────────────────────

function faltantesCobro(): string[] {
  const f: string[] = [];
  const sola = esCuenta(state);
  const donde = sola ? 'arriba' : 'pestaña Cotización';
  const cl = clienteCobro(state);
  if (!cl.nombre?.trim()) f.push(`Nombre del cliente (${sola ? 'arriba' : 'arriba o en la pestaña Cotización'})`);
  if (!cl.nit?.trim()) f.push(`NIT del cliente (${sola ? 'arriba' : 'arriba o en la pestaña Cotización'})`);
  if (sola && !(valorCobro(state) > 0)) f.push('Valor a cobrar');
  // En una cuenta suelta el período es opcional; si se escribe, tiene que estar completo
  const d = state.cobro?.desde?.trim() ?? '', h = state.cobro?.hasta?.trim() ?? '';
  if ((d || h) && (!parseFecha(d) || !parseFecha(h))) f.push('Período del trabajo completo (desde y hasta, dd-mm-aaaa)');
  if (!state.branding.banco && !state.cobro?.banco?.trim()) f.push('Cuenta bancaria (pestaña Mi marca o "Tus datos en esta cuenta")');
  if (!state.branding.contacto?.ciudad?.trim() && !state.cobro?.ciudad?.trim()) f.push('Ciudad (aquí abajo o en Mi marca → Contacto)');
  if (!state.branding.representante.nombre && !state.branding.nombreLegal) f.push('Tu nombre (pestaña Mi marca)');
  return f;
}

function renderCobroResumen() {
  const falt = faltantesCobro();
  const w = $('cobroFaltan');
  w.hidden = !falt.length;
  w.innerHTML = falt.length ? `Falta completar:<ul>${falt.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul>` : '';
  const cc = cuentaDesdeCotizacion(state, today());
  $('cobroResumen').innerHTML = `<b>${escapeHtml(cc.cliente.nombre || 'Cliente')}</b> debe a <b>${escapeHtml(cc.emisor.nombre || 'ti')}</b> la suma de <b>${formatCOP(cc.valor)}</b>.<br>${escapeHtml(cc.concepto)}`;
}

let cobroMoney: { paint: () => void } | null = null;

/** ¿La cuenta tiene datos cambiados respecto a la cotización? */
const cobroCambiado = () => {
  const k = state.cobro ?? {};
  return !esCuenta(state) && (k.cliente != null || k.valor != null || !!k.banco?.trim() || !!k.concepto?.trim()
    || Object.values(k.emisor ?? {}).some((v) => v?.trim()));
};

/** Valor a cobrar: el campo muestra el calculado o el escrito; si es escrito, ofrece volver al calculado. */
function renderValorCobro() {
  const sola = esCuenta(state);
  const marca = state.branding;
  $in('cobroBanco').placeholder = marca.banco || 'Cuenta de Ahorros BANCO No. …';
  $in('cobroEmNombre').placeholder = marca.nombreLegal?.trim() || marca.representante.nombre || 'Tu nombre';
  $in('cobroEmCedula').placeholder = marca.representante.cedula || '';
  $in('cobroEmDir').placeholder = marca.direccion || '';
  $in('cobroEmTel').placeholder = (marca.contacto.cel || '').replace(/^\+57\s*/, '');
  $in('cobroCiudad').placeholder = marca.contacto.ciudad?.trim() || 'Ciudad';
  // Desde una cotización, el concepto vacío usa el alcance: se muestra tal cual como sugerencia
  if (!sola) ($('cobroConcepto') as HTMLTextAreaElement).placeholder = state.alcance.trim() ? `Por actividades de desarrollo correspondientes a ${state.alcance.trim()}` : 'Por actividades de desarrollo correspondientes a…';
  if (!sola) {
    $('cobroOrigenTxt').textContent = cobroCambiado()
      ? `Sale de la cotización ${state.numero}, con cambios tuyos. La cotización no se modifica.`
      : `Sale de la cotización ${state.numero}. Cambia lo que quieras: la cotización no se modifica.`;
    ($('cobroRecargar') as HTMLElement).hidden = !cobroCambiado();
  }
  if (document.activeElement !== $('cobroValor')) cobroMoney?.paint();
  const b = $('cobroValorAuto') as HTMLButtonElement;
  const calc = valorCalculadoCobro(state);
  const manual = state.cobro?.valor != null && state.cobro.valor !== calc && (!sola || calc > 0);
  b.hidden = !manual;
  if (manual) b.textContent = sola ? `Usar la suma del detalle (${formatCOP(calc)})` : `Usar el valor de la cotización (${formatCOP(calc)})`;
  // Desde una cotización el valor no sale del detalle, pero se puede cobrar su suma con un toque
  const suma = sumaDetalle(state);
  const ds = $('detalleSuma');
  ds.hidden = sola || !(suma > 0) || valorCobro(state) === suma;
  if (!ds.hidden) ds.textContent = `Cobrar la suma del detalle (${formatCOP(suma)})`;
  $('cobroConceptoHint').textContent = state.cobro?.conPeriodo === false ? 'va tal cual lo escribes (puedes usar varias líneas)' : 'el período se agrega solo';
}

/** Cambia la interfaz entre cotización y cuenta de cobro suelta. */
function aplicarModo() {
  const sola = esCuenta(state);
  document.body.classList.toggle('modo-cuenta', sola);
  for (const t of TABS_COTIZACION) ($('tab-' + t) as HTMLElement).hidden = sola;
  ($('cuentaSolaFila') as HTMLElement).hidden = !sola;
  ($('cobroOrigen') as HTMLElement).hidden = sola;
  ($('cobroOrigenSola') as HTMLElement).hidden = !sola;
  ($('cobroCelWrap') as HTMLElement).hidden = !sola;
  $('cuentaCardTitulo').textContent = sola ? 'Cuenta de cobro' : 'A quién le cobras';
  ($('cobroMarcarWrap') as HTMLElement).hidden = sola;
  ($('cuentaRepetir') as HTMLElement).hidden = !sola;
  $('cobroIntro').textContent = sola
    ? 'Cuenta de cobro sin cotización: a quién le cobras, cuánto y por qué. Se guarda en Guardadas con su número al generarla.'
    : 'Genera la cuenta de cobro de esta cotización con el total, tus datos y los del cliente. A la derecha ves cómo queda.';
  $('cobroValorHint').textContent = sola ? 'en pesos' : 'sale de la cotización; puedes cambiarlo';
  $('cobroDesdeLbl').textContent = 'Período desde (opcional)';
  ($('cobroConcepto') as HTMLTextAreaElement).placeholder = sola ? 'Por servicios de asesoría contable…' : 'Por actividades de desarrollo correspondientes a…';
  // Lo que solo tiene sentido con una cotización
  for (const id of ['shareBtn', 'pngBtn', 'pdfPrintBtn', 'cuentaMenuBtn', 'exportMdBtn']) ($(id) as HTMLElement).hidden = sola;
  $('pdfBtn').title = sola ? 'Descargar la cuenta de cobro en PDF' : 'Descargar PDF';
  if (sola && TABS_COTIZACION.includes(tabActual)) showTab('cobro');
}

/** Siguiente cuenta: misma persona, valor y concepto; el período corre un mes. */
function repetirCuenta(base: Cotizacion) {
  if (base === state) persistSaved(state); // la actual queda guardada antes de pasar a la siguiente
  const c = structuredClone(base);
  c.numero = nextNumeroCuenta();
  c.fecha = today();
  c.estado = 'cobrada';
  c.actualizado = undefined;
  const cobro = c.cobro ?? {};
  c.cobro = {
    ...cobro,
    fecha: undefined,
    detalle: undefined, // las filas son de ese mes
    desde: cobro.desde ? masUnMes(cobro.desde) : cobro.desde,
    hasta: cobro.hasta ? masUnMes(cobro.hasta) : cobro.hasta,
  };
  const perfil = perfilDe(c.perfilId);
  if (perfil) { c.branding = copiaMarca(perfil.branding); c.perfilId = perfil.id; }
  load(c, `Cuenta ${numeroVisible(c)} lista${cobro.desde ? ': el período pasó al mes siguiente' : ''}`);
  showTab('cobro');
  renderSavedList();
}

// ── Detalle de la cuenta de cobro ────────────────────────────────────────────
// Filas bajo el concepto (un domicilio, una visita…): fecha libre, descripción y valor opcional.

const filasDetalle = (): FilaDetalle[] => state.cobro?.detalle ?? [];
function setDetalle(l: FilaDetalle[]) { state.cobro = { ...state.cobro, detalle: l.length ? l : undefined }; }

function renderDetalle(enfocar?: string) {
  const l = filasDetalle();
  $('detalleList').innerHTML = l.map((f) => `<div class="det-row" data-id="${escapeHtml(f.id)}">
    <input class="det-fecha" type="text" value="${escapeHtml(f.fecha ?? '')}" placeholder="06-10" aria-label="Fecha" />
    <input class="det-texto" type="text" value="${escapeHtml(f.texto ?? '')}" placeholder="Calle 45 #12-30" aria-label="Descripción" />
    <input class="det-valor" type="text" inputmode="numeric" value="${f.valor ? formatMoney(f.valor) : ''}" placeholder="$ valor" aria-label="Valor" />
    <button type="button" class="det-del" title="Quitar fila" aria-label="Quitar fila">✕</button>
  </div>`).join('');
  ($('detalleBorrar') as HTMLElement).hidden = l.length < 2;
  if (enfocar) $('detalleList').querySelector<HTMLInputElement>(`[data-id="${enfocar}"] .det-fecha`)?.focus();
}

/** Convierte texto pegado (una fila por línea; columnas de Excel o "06-10 Calle 45 #12-30 15.000") en filas. */
function filasDesdeTexto(txt: string): FilaDetalle[] {
  const esFecha = (x: string) => /^\d{1,2}[-/.]\d{1,2}([-/.]\d{2,4})?$/.test(x);
  const esValor = (x: string) => /^\$?\s?[\d.,]+$/.test(x) && parseMoney(x) > 0;
  return txt.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
    let fecha: string | undefined;
    let valor: number | undefined;
    let texto = l;
    const cols = l.split('\t').map((x) => x.trim()).filter(Boolean);
    if (cols.length >= 2) {
      if (esFecha(cols[0])) fecha = cols.shift();
      if (cols.length > 1 && esValor(cols[cols.length - 1])) valor = parseMoney(cols.pop()!);
      texto = cols.join(' ');
    } else {
      const mf = texto.match(/^(\d{1,2}[-/.]\d{1,2}(?:[-/.]\d{2,4})?)\s+(.+)$/);
      if (mf) { fecha = mf[1]; texto = mf[2]; }
      // Valor al final: con $, con puntos de miles o de 4 cifras o más (no confunde "#12-30")
      const mv = texto.match(/^(.+?)\s+(\$\s?[\d.,]+|\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d{4,})$/);
      if (mv) { valor = parseMoney(mv[2]); texto = mv[1]; }
    }
    texto = texto.replace(/^[-•*]\s*/, '').replace(/\s*[-–—:|]\s*$/, '').trim();
    return { id: makeId(), fecha, texto, valor: valor || undefined };
  });
}

function initDetalle() {
  const list = $('detalleList');
  list.addEventListener('input', (ev) => {
    const el = ev.target as HTMLInputElement;
    const f = filasDetalle().find((x) => x.id === el.closest<HTMLElement>('.det-row')?.dataset.id);
    if (!f) return;
    if (el.classList.contains('det-fecha')) f.fecha = el.value;
    else if (el.classList.contains('det-texto')) f.texto = el.value;
    else if (el.classList.contains('det-valor')) {
      const { text, caret } = maskMoneyText(el.value, el.selectionStart ?? el.value.length);
      el.value = text;
      el.setSelectionRange(caret, caret);
      f.valor = parseMoney(text) || undefined;
    }
    refresh();
  });
  // Enter en una fila agrega la siguiente: para escribir muchas seguidas
  list.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter') return;
    const row = (ev.target as HTMLElement).closest<HTMLElement>('.det-row');
    if (!row) return;
    ev.preventDefault();
    const l = filasDetalle();
    const i = l.findIndex((x) => x.id === row.dataset.id);
    const nueva: FilaDetalle = { id: makeId(), texto: '' };
    l.splice(i + 1, 0, nueva);
    setDetalle(l);
    renderDetalle(nueva.id);
    refresh();
  });
  list.addEventListener('click', async (ev) => {
    const row = (ev.target as HTMLElement).closest('.det-del')?.closest<HTMLElement>('.det-row');
    if (!row) return;
    await animarSalida(row);
    setDetalle(filasDetalle().filter((x) => x.id !== row.dataset.id));
    renderDetalle();
    refresh();
  });
  $('detalleAdd').addEventListener('click', () => {
    const nueva: FilaDetalle = { id: makeId(), texto: '' };
    setDetalle([...filasDetalle(), nueva]);
    renderDetalle(nueva.id);
    refresh();
  });
  $('detallePegar').addEventListener('click', async () => {
    const txt = await pedirTexto({
      titulo: 'Pegar varias filas',
      mensaje: 'Una fila por línea: fecha, descripción y valor (los dos últimos opcionales). Sirve copiar de Excel o de una nota.',
      placeholder: '06-10 Calle 45 #12-30 15.000\n07-10 Cra 8 #20-11 15.000\n08-10 Av. 3 #50-20',
      aceptar: 'Agregar filas',
      multilinea: true,
    });
    if (!txt) return;
    const nuevas = filasDesdeTexto(txt);
    if (!nuevas.length) return;
    setDetalle([...filasDetalle().filter((x) => x.texto.trim() || x.fecha?.trim() || x.valor), ...nuevas]);
    renderDetalle();
    refresh();
    toast(`${nuevas.length} ${nuevas.length === 1 ? 'fila agregada' : 'filas agregadas'}`);
  });
  $('detalleBorrar').addEventListener('click', async () => {
    if (!(await confirmar({ titulo: '¿Quitar todas las filas del detalle?', mensaje: `Son ${filasDetalle().length} filas. El resto de la cuenta no cambia.`, aceptar: 'Quitar todas', peligro: true }))) return;
    setDetalle([]);
    renderDetalle();
    refresh();
  });
  $('detalleSuma').addEventListener('click', () => {
    state.cobro = { ...state.cobro, valor: sumaDetalle(state) };
    refresh();
    cobroMoney?.paint();
    pulse($in('cobroValor'));
  });
  $in('cobroConPeriodo').addEventListener('change', () => {
    state.cobro = { ...state.cobro, conPeriodo: $in('cobroConPeriodo').checked ? undefined : false };
    refresh();
  });
}

// ── Guardadas ────────────────────────────────────────────────────────────────

function renderSavedList() {
  renderDashboard();
  const q = ($in('savedSearch').value || '').toLowerCase().trim();
  const all = loadSaved();
  const counts = new Map<string, number>();
  all.forEach((c) => counts.set(estadoDe(c), (counts.get(estadoDe(c)) ?? 0) + 1));
  const nCuentas = all.filter(esCuenta).length;
  $('savedFilters').innerHTML = [`<button class="chip${savedFilter === 'todas' ? ' active' : ''}" data-filter="todas">Todas (${all.length})</button>`]
    .concat(nCuentas ? [`<button class="chip${savedFilter === 'cuentas' ? ' active' : ''}" data-filter="cuentas">Cuentas de cobro (${nCuentas})</button>`] : [])
    .concat(ESTADOS.filter((e) => counts.get(e)).map((e) =>
      `<button class="chip${savedFilter === e ? ' active' : ''}" data-filter="${e}">${ESTADO_LABELS[e]} (${counts.get(e)})</button>`)).join('');

  const list = all
    .filter((c) => savedFilter === 'todas' || (savedFilter === 'cuentas' ? esCuenta(c) : estadoDe(c) === savedFilter))
    .filter((c) => !q || [c.numero, c.cliente?.nombre, c.alcance, c.cobro?.concepto].join(' ').toLowerCase().includes(q))
    // Lo último que se guardó primero (cotizaciones y cuentas tienen numeraciones distintas)
    .sort((a, b) => (b.actualizado ?? '').localeCompare(a.actualizado ?? '') || b.numero.localeCompare(a.numero));
  const wrap = $('savedList');
  if (!list.length) {
    wrap.innerHTML = `<div class="empty">${all.length ? 'Nada coincide con la búsqueda.' : 'Aún no tienes cotizaciones guardadas.<br>Usa “Guardar” para tenerlas aquí.'}</div>`;
    return;
  }
  wrap.innerHTML = list.map((c) => {
    const e = estadoDe(c);
    const cta = esCuenta(c);
    const detalle = cta ? c.cobro?.concepto?.trim() : c.alcance;
    return `<div class="saved-row${c.numero === state.numero ? ' current' : ''}">
      <div class="top"><span class="id">${escapeHtml(numeroVisible(c))}</span>${cta ? '<span class="tipo-tag">Cuenta</span>' : ''}<span class="badge" style="--dot:${ESTADO_COLOR[e]}">${etiquetaEstado(c)}</span>
        <span class="who">${escapeHtml(c.cliente?.nombre || detalle || '—')}</span>${cta ? '' : venceBadge(c)}</div>
      <div class="meta">${formatCOP(valorDoc(c))} · ${escapeHtml(cta ? c.cobro?.fecha || c.fecha : c.fecha)}${perfiles().length > 1 && perfilDe(c.perfilId) ? ' · ' + escapeHtml(perfilDe(c.perfilId)!.nombre) : ''}${c.cliente?.nombre && detalle ? ' · ' + escapeHtml(detalle) : ''}</div>
      <div class="acts">
        <button data-num="${escapeHtml(c.numero)}" data-act="load">Abrir</button>
        ${cta
          ? `<button data-num="${escapeHtml(c.numero)}" data-act="rep" title="Repetir el próximo mes" aria-label="Repetir el próximo mes">↻</button>`
          : `<button data-num="${escapeHtml(c.numero)}" data-act="dup" title="Duplicar como nueva">⧉</button>`}
        <button data-num="${escapeHtml(c.numero)}" data-act="del" class="del" title="Eliminar">✕</button>
      </div></div>`;
  }).join('');
}

// ── Impuestos, descuento, anticipo y vigencia ────────────────────────────────

const parseNum = (v: string): number | undefined => {
  const n = parseFloat((v || '').replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
};
const fmtNum = (n?: number) => (n == null ? '' : String(n).replace('.', ','));

function setImp(patch: Partial<NonNullable<Cotizacion['impuestos']>>) {
  state.impuestos = { ...state.impuestos, ...patch };
}

/** Pinta los controles de impuestos, el desglose, la vigencia y la parte a cobrar. */
function renderExtras() {
  const t = totales(state);
  const modo = state.impuestos?.ivaModo ?? 'ninguno';
  document.querySelectorAll<HTMLElement>('#ivaSeg [data-iva]').forEach((b) => {
    const on = b.dataset.iva === modo;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  });
  ($('ivaTasaWrap') as HTMLElement).hidden = modo === 'ninguno';
  $('descTipo').textContent = state.impuestos?.descuentoTipo === 'valor' ? '$' : '%';
  const dl = $('desglose');
  dl.hidden = !t.conDesglose;
  dl.innerHTML = t.conDesglose
    ? filasDesglose(t).map((r) => r.tipo === 'nota'
      ? `<dd class="nota">${escapeHtml(r.label)}</dd>`
      : `<dt${r.tipo === 'total' ? ' class="tot"' : ''}>${escapeHtml(r.label)}</dt><dd${r.tipo === 'total' ? ' class="tot"' : ''}>${r.value}</dd>`).join('')
    : '';
  const hasta = validaHasta(state);
  $('validaHint').textContent = hasta ? `Hasta el ${hasta}` : 'Sin fecha de vencimiento';
  // Qué se cobra: total, anticipo y saldo, o cada hito del plan de pagos
  const hitos = valoresHitos(state);
  ($('cobroParteWrap') as HTMLElement).hidden = esCuenta(state) || !(t.anticipoPct > 0 || hitos.length);
  document.querySelectorAll<HTMLElement>('#cobroParte [data-parte=anticipo], #cobroParte [data-parte=saldo]').forEach((b) => { b.hidden = !(t.anticipoPct > 0); });
  const cont = $('cobroParte');
  cont.querySelectorAll('[data-parte^="hito:"]').forEach((b) => b.remove());
  cont.insertAdjacentHTML('beforeend', hitos.map((v) => `<button type="button" data-parte="hito:${escapeHtml(v.hito.id)}" style="--dot:#c084fc">${escapeHtml(v.hito.nombre || 'Pago')} · ${String(Math.round(v.pct * 100) / 100).replace('.', ',')} %</button>`).join(''));
  pintarTotalesOpciones();
  pintarHitos();
  const parte = state.cobro?.parte ?? 'total';
  document.querySelectorAll<HTMLElement>('#cobroParte [data-parte]').forEach((b) => b.classList.toggle('active', b.dataset.parte === parte));
}

// ── Opciones, plan de pagos y costos de terceros ─────────────────────────────

/** "24", "24,5", "4.000" o "1.500.000" → número (vacío = undefined). */
function numero(s: string): number | undefined {
  const t = s.trim().replace(/[$\s%]/g, '');
  if (!t) return undefined;
  const n = parseFloat(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : /^\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, '') : t);
  return Number.isFinite(n) ? n : undefined;
}
const numTxt = (n?: number) => (n == null ? '' : String(n).replace('.', ','));

/** Fases seguidas (como en el documento); los ítems sin fase del principio van sueltos. */
function tramosItems(): { nombre: string | null; items: Item[] }[] {
  const g = gruposItems(state.items);
  const runs: { nombre: string | null; items: Item[] }[] = [];
  let run: { nombre: string | null; items: Item[] } | null = null;
  state.items.forEach((it, i) => {
    if (g[i]) { run = { nombre: g[i]!.nombre, items: [] }; runs.push(run); }
    if (run) run.items.push(it);
    else runs.push({ nombre: null, items: [it] });
  });
  return runs;
}

/** Un ítem nuevo entra a las opciones que ya tienen todos los demás de su fase. */
function sumarAOpciones(it: Item) {
  for (const o of state.opciones ?? []) {
    const hermanos = state.items.filter((x) => x !== it && grupoDe(x) === grupoDe(it));
    const base = hermanos.length ? hermanos : state.items.filter((x) => x !== it);
    if (base.every((x) => o.items.includes(x.id))) o.items.push(it.id);
  }
}

const opAbiertas = new Set<string>(); // "opción:tramo" con los ítems a la vista

function renderOpciones() {
  const ops = state.opciones ?? [];
  const auto = state.costoTotalAuto;
  ($('opcionesAviso') as HTMLElement).hidden = auto;
  ($('opcionAdd') as HTMLElement).hidden = ops.length >= 3 || !auto;
  $('opcionAdd').textContent = ops.length ? '＋ Agregar opción' : '＋ Comparar opciones';
  ($('opcionesHint') as HTMLElement).hidden = ops.length > 0;
  const runs = tramosItems();
  const fila = (o: (typeof ops)[number], it: Item) =>
    `<label class="op-i"><input type="checkbox" data-op-i="${escapeHtml(it.id)}"${o.items.includes(it.id) ? ' checked' : ''} /><span>${escapeHtml(it.titulo || 'Ítem sin título')}</span><small>${formatCOP(valorItem(it))}</small></label>`;
  $('opcionesList').innerHTML = ops.map((o, i) => {
    const rec = o.recomendada ?? false;
    const cuerpo = runs.map((r, ri) => {
      if (r.nombre == null) return fila(o, r.items[0]);
      const k = r.items.filter((it) => o.items.includes(it.id)).length;
      const abierta = opAbiertas.has(`${o.id}:${ri}`) || (k > 0 && k < r.items.length);
      return `<div class="op-g${abierta ? ' open' : ''}"><div class="op-gh"><label><input type="checkbox" data-op-g="${ri}"${k === r.items.length ? ' checked' : ''} data-parcial="${k > 0 && k < r.items.length}" /><b>${escapeHtml(r.nombre)}</b></label><button type="button" class="op-ver" data-op-a="ver" data-run="${ri}">${k} de ${r.items.length} ${abierta ? '▴' : '▾'}</button></div><div class="op-gi">${r.items.map((it) => fila(o, it)).join('')}</div></div>`;
    }).join('');
    return `<div class="op-card${rec ? ' rec' : ''}" data-op="${i}">
      <div class="op-top"><input type="text" class="op-nombre" data-op-f="nombre" value="${escapeHtml(o.nombre)}" placeholder="Nombre de la opción" aria-label="Nombre de la opción ${i + 1}" />
        <button type="button" class="op-rec${rec ? ' on' : ''}" data-op-a="rec" aria-pressed="${rec}">${rec ? '★ Recomendada' : '☆ Recomendar'}</button>
        <button type="button" class="icon-btn danger" data-op-a="quitar" title="Quitar opción" aria-label="Quitar opción">${ICONS.trash}</button></div>
      <input type="text" data-op-f="descripcion" value="${escapeHtml(o.descripcion ?? '')}" placeholder="Descripción corta (opcional)" aria-label="Descripción de la opción ${i + 1}" />
      <div class="op-items">${cuerpo}</div>
      <div class="op-total"><span>Total de esta opción</span><b data-op-total="${i}">${formatCOP(totalesOpcion(state, o).total)}</b></div>
    </div>`;
  }).join('');
  $('opcionesList').querySelectorAll<HTMLInputElement>('[data-parcial="true"]').forEach((x) => { x.indeterminate = true; });
  if (ops.length === 1) $('opcionesList').insertAdjacentHTML('beforeend', '<p class="hint">Agrega otra opción para que el documento muestre la comparación.</p>');
}

function pintarTotalesOpciones() {
  (state.opciones ?? []).forEach((o, i) => {
    const el = document.querySelector(`[data-op-total="${i}"]`);
    if (el) el.textContent = formatCOP(totalesOpcion(state, o).total);
  });
}

function initOpciones() {
  const list = $('opcionesList');
  $('opcionAdd').addEventListener('click', () => {
    const todos = state.items.map((it) => it.id);
    const ops = (state.opciones ??= []);
    if (!ops.length) ops.push({ id: makeId(), nombre: 'Opción A', recomendada: true, items: [...todos] }, { id: makeId(), nombre: 'Opción B', items: [...todos] });
    else ops.push({ id: makeId(), nombre: `Opción ${'ABC'[ops.length]}`, items: [...todos] });
    renderOpciones();
    refresh();
    toast('Marca en cada opción qué incluye; el total del documento es el de la recomendada');
  });
  list.addEventListener('input', (ev) => {
    const t = ev.target as HTMLInputElement;
    const o = state.opciones?.[Number(t.closest<HTMLElement>('[data-op]')?.dataset.op)];
    if (!o || !t.dataset.opF) return;
    if (t.dataset.opF === 'nombre') o.nombre = t.value;
    else o.descripcion = t.value.trim() ? t.value : undefined;
    refresh();
  });
  list.addEventListener('change', (ev) => {
    const t = ev.target as HTMLInputElement;
    const o = state.opciones?.[Number(t.closest<HTMLElement>('[data-op]')?.dataset.op)];
    if (!o) return;
    const ids = t.dataset.opI != null ? [t.dataset.opI] : t.dataset.opG != null ? tramosItems()[Number(t.dataset.opG)].items.map((it) => it.id) : [];
    if (!ids.length) return;
    o.items = o.items.filter((x) => !ids.includes(x));
    if (t.checked) o.items.push(...ids);
    o.items = state.items.map((it) => it.id).filter((x) => o.items.includes(x)); // en el orden de los ítems
    renderOpciones();
    refresh();
  });
  list.addEventListener('click', (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>('[data-op-a]');
    const i = Number(b?.closest<HTMLElement>('[data-op]')?.dataset.op);
    const ops = state.opciones;
    if (!b || !ops?.[i]) return;
    if (b.dataset.opA === 'rec') ops.forEach((o, j) => { o.recomendada = j === i || undefined; });
    else if (b.dataset.opA === 'quitar') {
      const [quitada] = ops.splice(i, 1);
      if (quitada.recomendada && ops[0]) ops[0].recomendada = true;
      if (!ops.length) state.opciones = undefined;
      toast(`Quitaste «${quitada.nombre}»`, 'ok', { label: 'Deshacer', run: () => { (state.opciones ??= []).splice(i, 0, quitada); if (quitada.recomendada) state.opciones.forEach((o) => { o.recomendada = o === quitada || undefined; }); renderOpciones(); refresh(); } });
    } else if (b.dataset.opA === 'ver') {
      const k = `${ops[i].id}:${b.dataset.run}`;
      const g = b.closest('.op-g')!;
      if (g.classList.toggle('open')) opAbiertas.add(k); else opAbiertas.delete(k);
      return;
    }
    renderOpciones();
    refresh();
  });
}

function renderHitos() {
  const l = state.hitos ?? [];
  const porValor = l.some((h) => h.valor != null && h.pct == null);
  const grupos = [...new Set(state.items.map(grupoDe).filter(Boolean))];
  $('hitosList').innerHTML = l.map((h, i) => `<div class="hito-row" data-hito="${i}">
    <input type="text" data-h="nombre" value="${escapeHtml(h.nombre)}" placeholder="Nombre del pago" aria-label="Nombre del pago ${i + 1}" />
    <span class="with-suffix hito-cant"><input type="text" inputmode="decimal" data-h="${porValor ? 'valor' : 'pct'}" value="${porValor ? (h.valor != null ? formatMoney(h.valor) : '') : numTxt(h.pct)}" placeholder="0" aria-label="${porValor ? 'Valor' : 'Porcentaje'} del pago ${i + 1}" /><i>${porValor ? 'COP' : '%'}</i></span>
    <input type="text" data-h="condicion" value="${escapeHtml(h.condicion ?? '')}" placeholder="Cuándo: al iniciar la Fase 1, al salir en vivo…" aria-label="Cuándo se paga el pago ${i + 1}" />
    <select data-h="grupo" aria-label="Fase del pago ${i + 1}"${grupos.length ? '' : ' hidden'}><option value="">Sin fase</option>${grupos.map((g) => `<option${h.grupo === g ? ' selected' : ''}>${escapeHtml(g)}</option>`).join('')}</select>
    <button type="button" class="det-del" data-h-a="quitar" title="Quitar pago" aria-label="Quitar pago ${i + 1}">×</button>
  </div>`).join('');
  ($('hitosTipo') as HTMLElement).hidden = !l.length;
  $('hitosTipo').textContent = porValor ? 'Usar porcentajes' : 'Usar valores en pesos';
  pintarHitos();
}

/** Suma del plan de pagos (o qué está mal). */
function pintarHitos() {
  const l = state.hitos ?? [];
  const err = errorHitos(state);
  const el = $('hitosSuma');
  el.hidden = !l.length || modoPago !== 'hitos';
  el.classList.toggle('err', !!err);
  el.textContent = err ? `Revisa: ${err}.` : `${valoresHitos(state).map((v) => formatCOP(v.valor)).join(' + ')} = ${formatCOP(totales(state).total)}`;
}

// ── Forma de pago: anticipo y saldo, todo contra entrega, por hitos o sin indicar ──
// "Contra entrega" se guarda como un solo hito del 100 %, así el documento y Cobro
// lo muestran sin cambiar el modelo de datos.

type ModoPago = 'anticipo' | 'entrega' | 'hitos' | 'ninguno';
let modoPago: ModoPago = 'ninguno';
/** Lo último que tenía cada forma, para volver a ella sin perder lo escrito. */
const memoPago: { anticipo?: number; hitos?: Hito[]; entrega?: string } = {};
const PAGO_HINTS: Record<ModoPago, string> = {
  anticipo: 'Bajo el total salen el anticipo y el saldo. En Cobro eliges cuál cobrar.',
  entrega: 'El documento dice que el 100 % se paga en ese momento, sin anticipo.',
  hitos: 'Divide el pago en partes ligadas a entregas (por ejemplo 30 % al iniciar, 40 % al entregar en pruebas y 30 % al salir en vivo). Deben sumar 100 %; en Cobro puedes cobrar cada una.',
  ninguno: 'El documento no dice cómo se paga. Si quieres, explícalo en los términos.',
};

function modoPagoDe(c: Cotizacion): ModoPago {
  const n = c.hitos?.length ?? 0;
  if (n === 1 && (c.hitos![0].pct === 100 || c.hitos![0].valor != null)) return 'entrega';
  if (n) return 'hitos';
  return (Number(c.impuestos?.anticipo) || 0) > 0 ? 'anticipo' : 'ninguno';
}

function renderPago() {
  document.querySelectorAll<HTMLElement>('#pagoSeg [data-pago]').forEach((b) => {
    const on = b.dataset.pago === modoPago;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  });
  ($('anticipoWrap') as HTMLElement).hidden = modoPago !== 'anticipo';
  ($('entregaWrap') as HTMLElement).hidden = modoPago !== 'entrega';
  ($('hitosWrap') as HTMLElement).hidden = modoPago !== 'hitos';
  if (modoPago === 'entrega') $in('entregaCuando').value = state.hitos?.[0]?.condicion ?? '';
  $('pagoHint').textContent = PAGO_HINTS[modoPago];
  renderHitos();
}

function cambiarModoPago(m: ModoPago) {
  if (m === modoPago) return;
  // Guardar lo de la forma que se deja
  if (modoPago === 'anticipo' && state.impuestos?.anticipo) memoPago.anticipo = state.impuestos.anticipo;
  if (modoPago === 'hitos' && state.hitos?.length) memoPago.hitos = structuredClone(state.hitos);
  if (modoPago === 'entrega' && state.hitos?.[0]?.condicion) memoPago.entrega = state.hitos[0].condicion;
  const antes = Number(state.impuestos?.anticipo) || memoPago.anticipo || 50;
  setImp({ anticipo: undefined });
  state.hitos = undefined;
  if (m === 'anticipo') setImp({ anticipo: memoPago.anticipo ?? 50 });
  else if (m === 'entrega') state.hitos = [{ id: makeId(), nombre: 'Pago total', pct: 100, condicion: memoPago.entrega ?? 'Al entregar el proyecto funcionando' }];
  else if (m === 'hitos') {
    const a = Math.min(99, Math.max(1, antes));
    state.hitos = memoPago.hitos ? structuredClone(memoPago.hitos) : [
      { id: makeId(), nombre: 'Anticipo', pct: a, condicion: 'Al iniciar' },
      { id: makeId(), nombre: 'Entrega', pct: 100 - a, condicion: 'Al entregar' },
    ];
  }
  // Lo que se iba a cobrar puede no existir ya
  const p = state.cobro?.parte;
  if (p && p !== 'total' && !(p.startsWith('hito:') && state.hitos?.some((h) => `hito:${h.id}` === p))) state.cobro!.parte = undefined;
  modoPago = m;
  $in('anticipo').value = fmtNum(state.impuestos?.anticipo);
  renderPago();
  refresh();
  if (m === 'anticipo') $in('anticipo').focus();
  else if (m === 'entrega') $in('entregaCuando').focus();
}

function initPago() {
  $('pagoSeg').addEventListener('click', (ev) => {
    const m = (ev.target as HTMLElement).closest<HTMLElement>('[data-pago]')?.dataset.pago as ModoPago | undefined;
    if (m) cambiarModoPago(m);
  });
  $in('entregaCuando').addEventListener('input', () => {
    const h = state.hitos?.[0];
    if (!h) return;
    const v = $in('entregaCuando').value;
    h.condicion = v.trim() ? v : undefined;
    refresh();
  });
}

function initHitos() {
  const list = $('hitosList');
  $('hitoAdd').addEventListener('click', () => {
    const l = (state.hitos ??= []);
    if (!l.length) {
      const a = Math.min(100, Math.max(0, Number(state.impuestos?.anticipo) || 50));
      l.push({ id: makeId(), nombre: 'Anticipo', pct: a, condicion: 'Al iniciar' });
      if (a < 100) l.push({ id: makeId(), nombre: 'Entrega', pct: 100 - a, condicion: 'Al entregar' });
    } else {
      const porValor = l.some((h) => h.valor != null && h.pct == null);
      const usado = l.reduce((s, h) => s + (Number(porValor ? h.valor : h.pct) || 0), 0);
      const resta = (porValor ? totales(state).total : 100) - usado;
      l.push({ id: makeId(), nombre: '', ...(porValor ? { valor: resta > 0 ? resta : undefined } : { pct: resta > 0 ? Math.round(resta * 100) / 100 : undefined }) });
    }
    renderHitos();
    refresh();
    list.querySelector<HTMLInputElement>(`[data-hito="${l.length - 1}"] [data-h=nombre]`)?.focus();
  });
  $('hitosTipo').addEventListener('click', () => {
    const l = state.hitos ?? [];
    const porValor = l.some((h) => h.valor != null && h.pct == null);
    const v = valoresHitos(state);
    l.forEach((h, i) => {
      if (porValor) { h.pct = Math.round(v[i].pct * 100) / 100; delete h.valor; } else { h.valor = v[i].valor; delete h.pct; }
    });
    if (porValor && l.length) l[l.length - 1].pct = Math.round((100 - l.slice(0, -1).reduce((s, h) => s + (h.pct ?? 0), 0)) * 100) / 100;
    renderHitos();
    refresh();
  });
  const leer = (ev: Event) => {
    const t = ev.target as HTMLInputElement | HTMLSelectElement;
    const h = state.hitos?.[Number(t.closest<HTMLElement>('[data-hito]')?.dataset.hito)];
    if (!h || !t.dataset.h) return;
    const k = t.dataset.h;
    if (k === 'nombre') h.nombre = t.value;
    else if (k === 'condicion') h.condicion = t.value.trim() ? t.value : undefined;
    else if (k === 'grupo') h.grupo = t.value || undefined;
    else if (k === 'pct') h.pct = numero(t.value);
    else if (k === 'valor') h.valor = numero(t.value);
    refresh();
  };
  list.addEventListener('input', leer);
  list.addEventListener('change', (ev) => { if ((ev.target as HTMLElement).tagName === 'SELECT') leer(ev); });
  list.addEventListener('click', (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>('[data-h-a=quitar]');
    const i = Number(b?.closest<HTMLElement>('[data-hito]')?.dataset.hito);
    if (!b || !state.hitos?.[i]) return;
    const [quitado] = state.hitos.splice(i, 1);
    if (!state.hitos.length) state.hitos = undefined;
    if (state.cobro?.parte === `hito:${quitado.id}`) state.cobro.parte = undefined;
    renderHitos();
    refresh();
    toast(`Quitaste el pago «${quitado.nombre || 'sin nombre'}»`, 'ok', { label: 'Deshacer', run: () => { (state.hitos ??= []).splice(i, 0, quitado); renderHitos(); refresh(); } });
  });
}

function renderTerceros() {
  const l = state.costosTerceros ?? [];
  const per = Object.entries(PERIODOS) as [Periodo, string][];
  $('tercerosList').innerHTML = l.map((x, i) => {
    const usd = x.moneda === 'USD';
    const v = (n?: number) => (n == null ? '' : usd ? numTxt(n) : formatMoney(n));
    return `<div class="terc-row" data-terc="${i}">
      <input type="text" data-t="concepto" value="${escapeHtml(x.concepto)}" placeholder="Concepto: servidor, dominio, pasarela…" aria-label="Concepto del costo ${i + 1}" />
      <input type="text" data-t="proveedor" value="${escapeHtml(x.proveedor ?? '')}" placeholder="Proveedor" aria-label="Proveedor del costo ${i + 1}" />
      <select data-t="periodo" aria-label="Periodicidad del costo ${i + 1}"><option value="">Periodicidad</option>${per.map(([k, lbl]) => `<option value="${k}"${x.periodo === k ? ' selected' : ''}>${lbl}</option>`).join('')}</select>
      <div class="terc-valor"><select data-t="moneda" aria-label="Moneda del costo ${i + 1}"><option${usd ? '' : ' selected'}>COP</option><option${usd ? ' selected' : ''}>USD</option></select>
        <input type="text" inputmode="decimal" data-t="valor" value="${v(x.valor)}" placeholder="Valor" aria-label="Valor del costo ${i + 1}" /><span>–</span>
        <input type="text" inputmode="decimal" data-t="valorHasta" value="${v(x.valorHasta)}" placeholder="Hasta (opcional)" aria-label="Valor máximo del costo ${i + 1}" /></div>
      <input type="text" data-t="nota" value="${escapeHtml(x.nota ?? '')}" placeholder="Nota: 2,65 % + $700 + IVA por transacción" aria-label="Nota del costo ${i + 1}" />
      <button type="button" class="det-del" data-t-a="quitar" title="Quitar costo" aria-label="Quitar costo ${i + 1}">×</button>
    </div>`;
  }).join('');
  ($('trmWrap') as HTMLElement).hidden = !l.some((x) => x.moneda === 'USD');
  ($('notaTercerosWrap') as HTMLElement).hidden = !l.length;
  ($('tercerosHint') as HTMLElement).hidden = l.length > 0;
}

function initTerceros() {
  const list = $('tercerosList');
  $('terceroAdd').addEventListener('click', () => {
    (state.costosTerceros ??= []).push({ concepto: '', moneda: 'COP', periodo: 'mensual' });
    renderTerceros();
    refresh();
    list.querySelector<HTMLInputElement>(`[data-terc="${state.costosTerceros.length - 1}"] [data-t=concepto]`)?.focus();
  });
  const leer = (ev: Event) => {
    const t = ev.target as HTMLInputElement | HTMLSelectElement;
    const x = state.costosTerceros?.[Number(t.closest<HTMLElement>('[data-terc]')?.dataset.terc)];
    if (!x || !t.dataset.t) return;
    const k = t.dataset.t;
    if (k === 'concepto') x.concepto = t.value;
    else if (k === 'proveedor' || k === 'nota') x[k] = t.value.trim() ? t.value : undefined;
    else if (k === 'periodo') x.periodo = (t.value || undefined) as Periodo | undefined;
    else if (k === 'moneda') { x.moneda = t.value === 'USD' ? 'USD' : 'COP'; renderTerceros(); }
    else if (k === 'valor' || k === 'valorHasta') x[k] = numero(t.value);
    refresh();
  };
  list.addEventListener('input', (ev) => { if ((ev.target as HTMLElement).tagName === 'INPUT') leer(ev); });
  list.addEventListener('change', (ev) => { if ((ev.target as HTMLElement).tagName === 'SELECT') leer(ev); });
  list.addEventListener('click', (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>('[data-t-a=quitar]');
    const i = Number(b?.closest<HTMLElement>('[data-terc]')?.dataset.terc);
    if (!b || !state.costosTerceros?.[i]) return;
    const [quitado] = state.costosTerceros.splice(i, 1);
    if (!state.costosTerceros.length) state.costosTerceros = undefined;
    renderTerceros();
    refresh();
    toast(`Quitaste «${quitado.concepto || 'el costo'}»`, 'ok', { label: 'Deshacer', run: () => { (state.costosTerceros ??= []).splice(i, 0, quitado); renderTerceros(); refresh(); } });
  });
}

// ── Catálogo de servicios ────────────────────────────────────────────────────

type CatItem = Omit<Item, 'id'>;
const CAT_KEY = 'cotizador:catalogo';
const loadJson = <T,>(k: string, def: T): T => { try { return JSON.parse(localStorage.getItem(k) || '') as T; } catch { return def; } };
const saveJson = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); programarRespaldo(); } catch { toast('El navegador no tiene espacio para guardar', 'err'); } };
const catalogo = () => loadJson<CatItem[]>(CAT_KEY, []);

function guardarEnCatalogo(it: Item) {
  const { id: _id, grupo: _g, ...rest } = it;
  const list = catalogo().filter((x) => x.titulo.trim().toLowerCase() !== it.titulo.trim().toLowerCase());
  saveJson(CAT_KEY, [rest, ...list].slice(0, 200));
  toast(`"${it.titulo || 'Ítem'}" quedó en tu catálogo`);
}

function openCatalog(anchor: HTMLElement) {
  closeIconPicker?.();
  const pop = document.createElement('div');
  pop.className = 'ip cat';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Catálogo de servicios');
  const paint = (q = '') => {
    const list = catalogo();
    const n = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    const rows = list.map((x, i) => ({ x, i })).filter(({ x }) => !q || n(`${x.titulo} ${x.descripcion}`).includes(n(q)));
    (pop.querySelector('.cat-list') as HTMLElement).innerHTML = !list.length
      ? '<p class="ip-empty">Tu catálogo está vacío. En cualquier ítem usa el botón <b>Guardar en el catálogo</b> para reutilizarlo después.</p>'
      : !rows.length ? '<p class="ip-empty">Nada coincide con la búsqueda.</p>'
      : rows.map(({ x, i }) => `<div class="cat-row">
          <button type="button" class="cat-add" data-add="${i}"><img src="${buildIconDataUrl(x.iconKey, '#e8eaee')}" alt="" />
            <span><b>${escapeHtml(x.titulo || 'Sin título')}</b><small>${escapeHtml(x.descripcion || '')}</small></span>
            <em>${formatCOP(x.valor)}${unidadDe(x) ? ' / ' + escapeHtml(unidadDe(x)) : ''}</em></button>
          <button type="button" class="icon-btn danger" data-del="${i}" title="Quitar del catálogo" aria-label="Quitar del catálogo">${ICONS.trash}</button>
        </div>`).join('');
  };
  pop.innerHTML = `<div class="ip-head"><input class="ip-search" type="search" placeholder="Buscar en tu catálogo" aria-label="Buscar en el catálogo" /><button type="button" class="ip-x" aria-label="Cerrar">✕</button></div><div class="cat-list"></div>`;
  document.body.appendChild(pop);
  paint();
  const mobile = window.matchMedia('(max-width: 860px)').matches;
  if (mobile) pop.classList.add('sheet');
  else {
    const r = anchor.getBoundingClientRect();
    pop.style.left = `${Math.max(12, Math.min(window.innerWidth - pop.offsetWidth - 12, r.left))}px`;
    pop.style.top = `${Math.max(12, r.top - pop.offsetHeight - 8)}px`;
  }
  void pop.offsetWidth;
  pop.classList.add('on');
  const search = pop.querySelector('.ip-search') as HTMLInputElement;
  search.addEventListener('input', () => paint(search.value));
  const close = () => { pop.remove(); document.removeEventListener('pointerdown', onDoc, true); document.removeEventListener('keydown', onKey); if (closeIconPicker === close) closeIconPicker = null; };
  const onDoc = (ev: Event) => { if (!pop.contains(ev.target as Node) && !anchor.contains(ev.target as Node)) close(); };
  const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape') close(); };
  pop.addEventListener('click', (ev) => {
    const t = ev.target as HTMLElement;
    if (t.closest('.ip-x')) { close(); return; }
    const del = t.closest<HTMLElement>('[data-del]')?.dataset.del;
    if (del != null) { const l = catalogo(); l.splice(Number(del), 1); saveJson(CAT_KEY, l); paint(search.value); return; }
    const add = t.closest<HTMLElement>('[data-add]')?.dataset.add;
    if (add == null) return;
    const x = catalogo()[Number(add)];
    if (!x) return;
    const before = cardRects();
    const nuevo: Item = { ...x, id: makeId(), ...(grupoDe(state.items.at(-1) ?? {}) ? { grupo: state.items.at(-1)!.grupo } : {}) };
    // Si solo hay un ítem vacío, lo reemplaza
    if (state.items.length === 1 && !state.items[0].titulo && !state.items[0].descripcion && !state.items[0].valor) state.items = [];
    state.items.push(nuevo);
    sumarAOpciones(nuevo);
    renderItems();
    flip(before, nuevo.id);
    refresh();
    toast(`Agregaste "${x.titulo}"`);
    close();
    $('items').querySelector<HTMLElement>(`[data-id="${nuevo.id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });
  document.addEventListener('pointerdown', onDoc, true);
  document.addEventListener('keydown', onKey);
  closeIconPicker = close;
  if (!mobile) search.focus();
}

// ── Clientes guardados ───────────────────────────────────────────────────────

const CLI_KEY = 'cotizador:clientes';
const clientes = () => loadJson<Cliente[]>(CLI_KEY, []);

function recordarCliente(c: Cliente | undefined) {
  if (!c?.nombre?.trim()) return;
  const list = clientes().filter((x) => x.nombre.trim().toLowerCase() !== c.nombre.trim().toLowerCase());
  saveJson(CLI_KEY, [{ nombre: c.nombre.trim(), nit: c.nit ?? '', cel: c.cel ?? '' }, ...list].slice(0, 300));
  renderClientes();
}

function renderClientes() {
  $('clientesList').innerHTML = clientes().map((c) => `<option value="${escapeHtml(c.nombre)}">${escapeHtml(c.nit)}</option>`).join('');
}

/** Al elegir un cliente guardado, completa NIT y celular. */
function autocompletarCliente([idNombre, idNit, idCel] = ['clienteNombre', 'clienteNit', 'clienteCel']) {
  const nombre = $in(idNombre).value.trim().toLowerCase();
  const c = clientes().find((x) => x.nombre.trim().toLowerCase() === nombre);
  if (!c) return;
  if (idNombre === 'cobroCliente') setClienteCobro({ nombre: c.nombre, nit: c.nit, cel: c.cel });
  else state.cliente = { nombre: c.nombre, nit: c.nit, cel: c.cel };
  $in(idNit).value = c.nit;
  $in(idCel).value = c.cel ?? '';
  pulse($in(idNit));
  refresh();
}

// ── Tablero de Guardadas ─────────────────────────────────────────────────────

/** Días que faltan para que venza la oferta (negativo = vencida), o null. */
function diasParaVencer(c: Cotizacion): number | null {
  const f = parseFecha(validaHasta(c));
  if (!f) return null;
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  return Math.round((new Date(f.y, f.m - 1, f.d).getTime() - hoy.getTime()) / 86400000);
}

function venceBadge(c: Cotizacion): string {
  if (estadoDe(c) !== 'enviada' && estadoDe(c) !== 'borrador') return '';
  const d = diasParaVencer(c);
  if (d == null) return '';
  if (d < 0) return '<span class="vence late">Vencida</span>';
  if (d <= 3) return `<span class="vence soon">${d === 0 ? 'Vence hoy' : `Vence en ${d} ${d === 1 ? 'día' : 'días'}`}</span>`;
  return '';
}

function renderDashboard() {
  const all = loadSaved();
  const sum = (e: Estado) => all.filter((c) => estadoDe(c) === e).reduce((a, c) => a + valorDoc(c), 0);
  const count = (e: Estado) => all.filter((c) => estadoDe(c) === e).length;
  const [uno, varios] = all.some(esCuenta) ? ['documento', 'documentos'] : ['cotización', 'cotizaciones'];
  const card = (e: Estado, label: string, hint: string) => `
    <button type="button" class="dash-card" data-filter="${e}" style="--dot:${ESTADO_COLOR[e]}">
      <span>${label}</span><b>${formatCOP(sum(e))}</b><small>${count(e)} ${count(e) === 1 ? uno : varios} · ${hint}</small>
    </button>`;
  $('dashboard').innerHTML = all.length ? card('enviada', 'Por aprobar', 'enviadas') + card('aprobada', 'Por cobrar', 'aprobadas') + card('cobrada', 'Esperando pago', 'cobradas') + card('pagada', 'Pagado', 'pagadas') : '';
}

// ── Compartir ────────────────────────────────────────────────────────────────

function mensajeCliente(): string {
  const t = totales(state);
  const hasta = validaHasta(state);
  const nombre = state.cliente?.nombre?.trim();
  if (esCuenta(state)) {
    return [
      `Hola${nombre ? ' ' + nombre : ''}, te comparto la cuenta de cobro N.º ${numeroVisible(state)} por ${formatCOP(valorCobro(state))}.`,
      state.branding.banco ? `Puedes consignar en la ${state.branding.banco}.` : '',
      '¡Muchas gracias!',
      state.branding.empresa || state.branding.representante.nombre || '',
    ].filter(Boolean).join('\n');
  }
  return [
    `Hola${nombre ? ' ' + nombre : ''}, te comparto la ${(state.titulo || 'propuesta económica').toLowerCase()} N.º ${state.numero}`,
    state.alcance?.trim() ? `para: ${state.alcance.trim()}` : '',
    `Total: ${formatCOP(t.total)} COP${t.ivaModo === 'incluido' ? ' (IVA incluido)' : ''}.`,
    t.anticipoPct ? `Anticipo del ${t.anticipoPct}%: ${formatCOP(t.anticipo)}.` : '',
    hasta ? `La oferta es válida hasta el ${hasta}.` : '',
    '¡Quedo atento a tus comentarios!',
    state.branding.empresa || state.branding.representante.nombre || '',
  ].filter(Boolean).join('\n');
}

/**
 * Celular: comparte el PDF con el mensaje desde el menú del sistema (se elige WhatsApp y el chat).
 * PC: wa.me solo lleva texto, así que abre el chat con el mensaje y descarga el PDF para adjuntarlo.
 */
async function abrirWhatsApp() {
  const texto = mensajeCliente();
  const dig = (state.cliente?.cel ?? '').replace(/\D/g, '');
  const tel = dig.length === 10 && dig.startsWith('3') ? '57' + dig : dig;
  const movil = matchMedia('(pointer: coarse)').matches && typeof navigator.canShare === 'function';
  // La ventana se abre ya (dentro del clic); si se abre después de generar el PDF, el navegador la bloquea
  // (sin 'noopener': con él window.open devuelve null siempre y no sabríamos si la bloquearon)
  const chat = movil ? null : window.open(`https://wa.me/${tel}?text=${encodeURIComponent(texto)}`, '_blank');
  if (chat) chat.opener = null;
  toast('Preparando el PDF…');
  let pdf: File;
  try { pdf = await (esCuenta(state) ? pdfCuentaCobro(state) : pdfParaCompartir(state)); } catch (e) { console.error(e); toast('No se pudo crear el PDF', 'err'); return; }
  if (movil && navigator.canShare({ files: [pdf] })) {
    // Por si WhatsApp no pega el texto junto al archivo
    navigator.clipboard?.writeText(texto).catch(() => { /* sin permiso */ });
    try {
      await navigator.share({ files: [pdf], text: texto, title: `${esCuenta(state) ? 'Cuenta de cobro' : 'Cotización'} ${numeroVisible(state)}` });
      toast('Listo. El mensaje también quedó copiado por si hace falta pegarlo.');
    } catch { /* canceló */ }
    return;
  }
  const url = URL.createObjectURL(pdf);
  const a = Object.assign(document.createElement('a'), { href: url, download: pdf.name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  if (!chat && !movil) toast('Tu navegador bloqueó la ventana de WhatsApp. El PDF se descargó.', 'err');
  else toast(`${pdf.name} descargado: arrástralo al chat de WhatsApp${tel ? '' : ' (agrega el celular del cliente para abrir su chat directo)'}`);
}

// ── Respaldo completo ────────────────────────────────────────────────────────

type Borrada = { numero: string; fecha: string };
type Respaldo = {
  app: 'cotizador'; version: 1; fecha: string;
  guardadas: Cotizacion[]; borrador: Cotizacion; marca: Cotizacion['branding'];
  catalogo: CatItem[]; clientes: Cliente[]; paletas: unknown[];
  /** Cotizaciones eliminadas (para que otro equipo no las reviva al combinar). */
  borradas?: Borrada[];
  perfiles?: Perfil[];
  perfilActivo?: string;
};

const BORRADAS_KEY = 'cotizador:borradas';
const borradas = (): Borrada[] => loadJson<Borrada[]>(BORRADAS_KEY, []);
function anotarBorrada(numero: string) {
  const hace90 = new Date(Date.now() - 90 * 864e5).toISOString();
  saveJson(BORRADAS_KEY, [...borradas().filter((b) => b.numero !== numero && b.fecha > hace90), { numero, fecha: new Date().toISOString() }]);
}

function armarRespaldo(): Respaldo {
  return {
    app: 'cotizador', version: 1, fecha: new Date().toISOString(),
    guardadas: loadSaved(), borrador: state, marca: perfilDe()?.branding ?? state.branding,
    catalogo: catalogo(), clientes: clientes(), paletas: loadJson<unknown[]>('cotizador:paletas', []),
    borradas: borradas(), perfiles: perfiles(), perfilActivo: perfilActivoId(),
  };
}

const esRespaldo = (d: any): d is Respaldo => d?.app === 'cotizador' && Array.isArray(d.guardadas);
const resumenRespaldo = (d: Respaldo) => `${d.guardadas.length} cotizaciones, ${d.catalogo?.length ?? 0} servicios y ${d.clientes?.length ?? 0} clientes`;

async function respaldar() {
  const data = armarRespaldo();
  const f = new Date();
  const name = `cotizador-respaldo-${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}.json`;
  await saveTextFile(JSON.stringify(data), name);
  toast(`Respaldo listo: ${resumenRespaldo(data)}`);
}

function restaurar(file: File) {
  const r = new FileReader();
  r.onload = async () => {
    let data: Respaldo;
    try { data = JSON.parse(String(r.result)); } catch { toast('El archivo no es un respaldo válido', 'err'); return; }
    if (!esRespaldo(data)) { toast('El archivo no es un respaldo del Cotizador', 'err'); return; }
    if (!(await confirmar({ titulo: 'Restaurar respaldo', mensaje: `Trae ${resumenRespaldo(data)}. Se combinan con lo que ya tienes; si una cotización está en los dos, queda la que se guardó más recientemente.`, aceptar: 'Restaurar', icono: 'restore' }))) return;
    aplicarRespaldo(data);
    toast('Respaldo restaurado');
    await ofrecerBorrador(data);
  };
  r.readAsText(file);
}

/**
 * Combina un respaldo con lo que hay en el navegador. Cotizaciones: gana la guardada más
 * recientemente; las eliminadas en cualquier equipo no vuelven. Marca: gana la más reciente.
 */
function aplicarRespaldo(data: Respaldo) {
  const byNum = new Map(loadSaved().map((c) => [c.numero, c]));
  data.guardadas.forEach((r) => {
    const l = byNum.get(r.numero);
    if (!l || (r.actualizado ?? '') >= (l.actualizado ?? '')) byNum.set(r.numero, r);
  });
  const tumbas = new Map<string, string>();
  [...borradas(), ...(data.borradas ?? [])].forEach((b) => { if ((tumbas.get(b.numero) ?? '') < b.fecha) tumbas.set(b.numero, b.fecha); });
  tumbas.forEach((fecha, num) => { const c = byNum.get(num); if (c && (c.actualizado ?? '') <= fecha) byNum.delete(num); });
  saveJson(BORRADAS_KEY, [...tumbas].map(([numero, fecha]) => ({ numero, fecha })));
  saveJson('cotizador:saved', [...byNum.values()]);
  const mergeBy = <T,>(a: T[], b: T[], key: (x: T) => string) => { const m = new Map(a.map((x) => [key(x), x])); b.forEach((x) => m.set(key(x), x)); return [...m.values()]; };
  saveJson(CAT_KEY, mergeBy(catalogo(), data.catalogo ?? [], (x) => x.titulo.toLowerCase()));
  saveJson(CLI_KEY, mergeBy(clientes(), data.clientes ?? [], (x) => x.nombre.toLowerCase()));
  if (Array.isArray(data.paletas)) saveJson('cotizador:paletas', mergeBy(loadJson<{ primary: string; secondary: string }[]>('cotizador:paletas', []), data.paletas as { primary: string; secondary: string }[], (x) => x.primary + x.secondary));
  combinarPerfiles(data);
  renderClientes();
  renderSavedList();
  refresh();
}

// ── Respaldo en Google Drive ─────────────────────────────────────────────────

function hace(iso?: string): string {
  if (!iso) return '';
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 1) return 'hace un momento';
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `hace ${h} h`;
  return `el ${new Date(iso).toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

const cloud = (extra = '') => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>${extra}</svg>`;
const DRIVE_ICON = {
  off: cloud('<path d="M12 11v5"/><path d="M9.5 13.5h5"/>'),
  ok: cloud('<path d="m9.5 14 2 2 3.5-3.5"/>'),
  subiendo: cloud('<path d="M12 17v-5"/><path d="m9.5 14 2.5-2.5 2.5 2.5"/>'),
  pendiente: cloud('<path d="M12 11.5v2.5"/><path d="M12 17h.01"/>'),
  pausado: cloud('<path d="M10.5 11.5v5"/><path d="M13.5 11.5v5"/>'),
};

/** off: sin conectar · ok: al día · subiendo · pendiente: falló · pausado: venció el permiso de Google (1 hora). */
type DriveEstado = keyof typeof DRIVE_ICON;
let driveEstado: DriveEstado = 'off';
let driveSugerido = false;
const lsNum = (k: string) => { try { return Number(localStorage.getItem(k) || 0); } catch { return 0; } };
const NUDGE_KEY = 'cotizador:driveNudge';

function setDriveEstado(e: DriveEstado) { driveEstado = e; renderDrive(); }

function renderDrive() {
  if (!driveDisponible()) return;
  const info = driveInfo();
  if (!info.conectado) driveEstado = 'off';
  else if (driveEstado === 'off') driveEstado = 'ok';

  const chip = $('driveChip');
  chip.hidden = false;
  chip.dataset.state = driveEstado;
  chip.querySelector('.drive-ic')!.innerHTML = DRIVE_ICON[driveEstado];
  chip.querySelector('.drive-label')!.textContent =
    { off: 'Respaldar', ok: 'En Drive', subiendo: 'Subiendo…', pendiente: 'Sin respaldar', pausado: 'Reanudar' }[driveEstado];
  chip.title = {
    off: 'Respalda tus cotizaciones en Google Drive',
    ok: `Respaldado en Google Drive ${hace(info.ultimo)}`,
    subiendo: 'Subiendo el respaldo a Google Drive…',
    pendiente: 'Hay cambios sin respaldar. Toca para respaldar ahora.',
    pausado: 'El permiso de Google dura 1 hora y venció. Toca para seguir respaldando solo.',
  }[driveEstado];

  $('driveStatus').innerHTML = info.conectado
    ? `<b>Conectado.</b> ${info.ultimo ? `Último respaldo ${hace(info.ultimo)}.` : 'Todavía no hay respaldo.'}${driveEstado === 'pendiente' ? ' Hay cambios sin respaldar.' : driveEstado === 'pausado' ? ' El respaldo automático está en pausa: el permiso de Google venció.' : ''}`
    : 'No conectado. Tus cotizaciones solo están en este navegador.';
  $('driveStatus').classList.toggle('on', info.conectado);
  ($('driveConnect') as HTMLElement).hidden = info.conectado;
  for (const id of ['driveSync', 'driveRestore', 'driveDisconnect']) ($(id) as HTMLElement).hidden = !info.conectado;
  $('driveBtn').textContent = info.conectado ? 'Google Drive: conectado' : 'Respaldo en Google Drive…';

  // Aviso en Guardadas: solo si hay algo que perder y no lo pospuso hace poco
  const n = loadSaved().length;
  const pospuesto = lsNum(NUDGE_KEY) > Date.now() - 14 * 864e5;
  $('driveNudge').hidden = info.conectado || n === 0 || pospuesto;
  $('driveNudgeTitle').textContent = n === 1 ? 'Tu documento solo está en este navegador' : `Tus ${n} documentos solo están en este navegador`;
}

/** Una vez por sesión, al guardar sin Drive, el aviso de "guardada" ofrece conectarlo. */
function driveSugerir(): boolean {
  if (!driveDisponible() || driveInfo().conectado || driveSugerido) return false;
  driveSugerido = true;
  return true;
}

function abrirDrive() {
  prepararDrive().catch(() => toast('No se pudo cargar Google. Revisa la conexión.', 'err'));
  renderDrive();
  abrirModal($('driveModal'));
}

function driveError(e: unknown) {
  console.error(e);
  toast(e instanceof Error ? e.message : 'Algo falló con Google Drive', 'err');
  if (driveInfo().conectado) driveEstado = 'pendiente';
  renderDrive();
}

// Respaldo automático: cuando algo cambia, como máximo una subida cada 2 minutos, y al salir
// de la app. Cada subida gasta ~55 unidades de cuota de Drive (límite: 325.000 por minuto).
const ENTRE_SUBIDAS = 2 * 60_000;
let ultimaSubida = 0;
let ultimoEnviado = '';
let timerRespaldo = 0;

/** El respaldo sin la fecha: si no cambió desde la última subida, no hay nada que subir. */
const cuerpoRespaldo = () => JSON.stringify({ ...armarRespaldo(), fecha: '' });

function programarRespaldo() {
  if (!driveDisponible() || !driveInfo().conectado || timerRespaldo) return;
  const espera = Math.max(10_000, ultimaSubida + ENTRE_SUBIDAS - Date.now());
  timerRespaldo = window.setTimeout(() => {
    timerRespaldo = 0;
    if (cuerpoRespaldo() !== ultimoEnviado) driveAuto(false);
  }, espera);
}

/** Lo que subió el otro equipo se combina aquí antes de subir. */
const fusionarRemoto = (remoto: unknown) => { if (esRespaldo(remoto)) aplicarRespaldo(remoto); };

/** Sube el respaldo. `interactivo`: dentro de un clic puede renovar el permiso de Google. */
function driveAuto(interactivo: boolean) {
  if (!driveDisponible()) return;
  if (!driveInfo().conectado) { renderDrive(); return; }
  if (!interactivo && !driveTokenVigente()) { setDriveEstado('pausado'); return; }
  setDriveEstado('subiendo');
  let enviado = '';
  subirRespaldo(() => { const r = armarRespaldo(); enviado = JSON.stringify({ ...r, fecha: '' }); return JSON.stringify(r); }, interactivo, fusionarRemoto)
    .then(() => { ultimoEnviado = enviado; ultimaSubida = Date.now(); setDriveEstado('ok'); })
    .catch((e) => {
      setDriveEstado('pendiente');
      if (e instanceof DriveAuthError) toast(`No se respaldó en Drive: ${e.message}`, 'err', { label: 'Reintentar', run: () => driveAuto(true) });
      else driveError(e);
    });
}

function initDrive() {
  if (!driveDisponible()) return;
  ($('driveBtn') as HTMLElement).hidden = false;
  const overlay = $('driveModal');
  const close = () => cerrarModal(overlay);
  const busy = async (btn: HTMLElement, fn: () => Promise<void>) => {
    btn.setAttribute('aria-busy', 'true');
    try { await fn(); } catch (e) { driveError(e); } finally { btn.removeAttribute('aria-busy'); renderDrive(); }
  };
  $('driveBtn').addEventListener('click', abrirDrive);
  // El indicador: con cambios pendientes respalda de una vez; si no, abre la ventana
  $('driveChip').addEventListener('click', () => { if (driveEstado === 'pendiente' || driveEstado === 'pausado') driveAuto(true); else abrirDrive(); });
  $('driveNudgeBtn').addEventListener('click', abrirDrive);
  $('driveNudgeLater').addEventListener('click', () => {
    try { localStorage.setItem(NUDGE_KEY, String(Date.now())); } catch { /* sin storage */ }
    renderDrive();
  });
  overlay.addEventListener('click', (ev) => { if (ev.target === overlay) close(); });
  $('driveClose').addEventListener('click', close);
  $('driveConnect').addEventListener('click', () => busy($('driveConnect'), async () => {
    await prepararDrive();
    const r = await conectarDrive();
    if (r.existe) {
      const data = await bajarRespaldo(false);
      if (esRespaldo(data) && await confirmar({ titulo: 'Ya tienes un respaldo en Drive', mensaje: `Es de ${hace(r.fecha)} y trae ${resumenRespaldo(data)}. ¿Lo traes a este navegador? Se combina con lo que ya tienes.`, aceptar: 'Traerlo', cancelar: 'No, gracias', icono: 'cloud' })) {
        aplicarRespaldo(data);
        await ofrecerBorrador(data);
      }
    }
    setDriveEstado('subiendo');
    await subirRespaldo(() => JSON.stringify(armarRespaldo()), false, fusionarRemoto);
    ultimoEnviado = cuerpoRespaldo();
    ultimaSubida = Date.now();
    driveEstado = 'ok';
    toast('Drive conectado: cada vez que guardes se respalda solo');
    void close();
  }));
  $('driveSync').addEventListener('click', () => busy($('driveSync'), async () => {
    setDriveEstado('subiendo');
    await subirRespaldo(() => JSON.stringify(armarRespaldo()), true, fusionarRemoto);
    ultimoEnviado = cuerpoRespaldo();
    ultimaSubida = Date.now();
    driveEstado = 'ok';
    toast('Respaldado en Google Drive');
  }));
  $('driveRestore').addEventListener('click', () => busy($('driveRestore'), async () => {
    const data = await bajarRespaldo(true);
    if (!esRespaldo(data)) { toast('No hay un respaldo en tu Drive todavía', 'err'); return; }
    if (!(await confirmar({ titulo: 'Traer desde Drive', mensaje: `Trae ${resumenRespaldo(data)}. Se combinan con lo que ya tienes; si una cotización está en los dos, queda la que se guardó más recientemente.`, aceptar: 'Traer', icono: 'cloud' }))) return;
    aplicarRespaldo(data);
    toast('Respaldo de Drive restaurado');
    await ofrecerBorrador(data);
  }));
  $('driveDisconnect').addEventListener('click', async () => {
    if (!(await confirmar({ titulo: '¿Desconectar Google Drive?', mensaje: 'El respaldo sigue en tu Drive, pero ya no se actualizará cuando guardes.', aceptar: 'Desconectar', peligro: true, icono: 'unplug' }))) return;
    desconectarDrive();
    renderDrive();
    toast('Drive desconectado');
  });
  // Al salir de la app, sube lo que cambió si el permiso sigue vigente
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden' || !driveInfo().conectado || !driveTokenVigente()) return;
    if (cuerpoRespaldo() !== ultimoEnviado) driveAuto(false);
  });
  // El indicador avisa cuando vence el permiso de Google (dura 1 hora)
  window.setInterval(() => { if (driveInfo().conectado && driveEstado === 'ok' && !driveTokenVigente()) setDriveEstado('pausado'); }, 30_000);
  // El texto "hace X min" se mantiene al día
  window.setInterval(() => { if (driveEstado === 'ok') renderDrive(); }, 60_000);
  if (driveInfo().conectado) prepararDrive().catch(() => { /* sin conexión */ });
  renderDrive();
  // Al abrir la app no hay permiso todavía (vive solo en memoria): el indicador lo muestra
  if (driveInfo().conectado && !driveTokenVigente()) setDriveEstado('pausado');
}

/** ¿La cotización abierta está vacía? (nada que perder si se reemplaza) */
const borradorVacio = (c: Cotizacion) => !c.cliente?.nombre?.trim() && !c.alcance?.trim() && c.items.every((it) => !it.titulo?.trim() && !it.valor);

/** Después de traer un respaldo: seguir con la cotización que quedó abierta en el otro equipo. */
async function ofrecerBorrador(data: Respaldo) {
  const b = data.borrador;
  if (!b?.numero || JSON.stringify(b) === JSON.stringify(state)) return;
  if (borradorVacio(b)) return;
  // La marca ya quedó combinada (gana la más reciente): el borrador la usa en vez de la suya
  const seguir = () => load({ ...b, branding: state.branding }, `Seguiste con la cotización ${b.numero}`);
  if (borradorVacio(state)) { seguir(); return; }
  const quien = b.cliente?.nombre?.trim();
  if (!(await confirmar({
    titulo: `¿Seguir con la cotización ${b.numero}?`,
    mensaje: `Es la que dejaste abierta en el otro equipo${quien ? ` (${quien})` : ''}. La que tienes ahora (${state.numero}) se guarda primero en Guardadas.`,
    aceptar: 'Seguir con ella', cancelar: 'Quedarme con esta', icono: 'doc',
  }))) return;
  persistSaved(state);
  seguir();
  renderSavedList();
}

// ── App instalable (PWA) y actualizaciones ───────────────────────────────────

const INSTALL_KEY = 'cotizador:installNudge';
let installEvent: any = null;

const esStandalone = () => matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true;
const esIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

function renderInstall() {
  const puede = !esStandalone() && (!!installEvent || esIos());
  const pospuesto = lsNum(INSTALL_KEY) > Date.now() - 30 * 864e5;
  ($('installBtn') as HTMLElement).hidden = !puede;
  ($('installChip') as HTMLElement).hidden = !puede || pospuesto;
}

async function instalar() {
  if (installEvent) {
    installEvent.prompt();
    const r = await installEvent.userChoice.catch(() => null);
    installEvent = null;
    // Si dijo que no, el botón de arriba descansa un mes (sigue en Más)
    if (r?.outcome !== 'accepted') { try { localStorage.setItem(INSTALL_KEY, String(Date.now())); } catch { /* */ } }
  } else if (esIos()) {
    abrirModal($('iosModal'));
    try { localStorage.setItem(INSTALL_KEY, String(Date.now())); } catch { /* */ }
  }
  renderInstall();
}

/**
 * Cada build genera un sw.js distinto (src/pages/sw.js.ts). El navegador lo revisa al abrir
 * la app y aquí también al volver a la pestaña y cada 30 min. La versión nueva queda en
 * espera hasta que la persona toca "Actualizar": así no cambia nada mientras edita.
 */
function initActualizaciones() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  let actualizando = false;
  const avisar = (w: ServiceWorker | null) => {
    if (!w || !navigator.serviceWorker.controller) return; // primera visita: no es una actualización
    $('updateBar').hidden = false;
    $('updateBtn').onclick = () => {
      actualizando = true;
      try { saveDraft(state); } catch { /* sin storage */ }
      w.postMessage('activar');
      window.setTimeout(() => location.reload(), 3000); // por si el evento no llega
    };
  };
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (actualizando) location.reload(); });
  navigator.serviceWorker.register('/sw.js').then((reg) => {
    avisar(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => { if (w.state === 'installed') avisar(w); });
    });
    const revisar = () => { reg.update().catch(() => { /* sin conexión */ }); };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') revisar(); });
    window.setInterval(revisar, 30 * 60_000);
  }).catch(() => { /* sin modo offline */ });
}

function initPwa() {
  initActualizaciones();
  installEvent = (window as any).__instalar ?? null; // si ya llegó antes de cargar este código
  window.addEventListener('beforeinstallprompt', (ev) => {
    ev.preventDefault();
    installEvent = ev;
    renderInstall();
  });
  window.addEventListener('appinstalled', () => {
    installEvent = null;
    renderInstall();
    toast('Listo: el Cotizador quedó instalado como app');
  });
  $('installBtn').addEventListener('click', instalar);
  $('installChip').addEventListener('click', instalar);
  const ios = $('iosModal');
  $('iosClose').addEventListener('click', () => cerrarModal(ios));
  ios.addEventListener('click', (ev) => { if (ev.target === ios) cerrarModal(ios); });
  renderInstall();
}

function initExtras() {
  $('ivaSeg').addEventListener('click', (ev) => {
    const m = (ev.target as HTMLElement).closest<HTMLElement>('[data-iva]')?.dataset.iva as 'ninguno' | 'agregar' | 'incluido' | undefined;
    if (!m) return;
    setImp({ ivaModo: m });
    renderItems();
    refresh();
  });
  $('descTipo').addEventListener('click', () => {
    setImp({ descuentoTipo: state.impuestos?.descuentoTipo === 'valor' ? 'porcentaje' : 'valor' });
    refresh();
  });
  $('cobroParte').addEventListener('click', (ev) => {
    const p = (ev.target as HTMLElement).closest<HTMLElement>('[data-parte]')?.dataset.parte as ParteCobro | undefined;
    if (!p) return;
    state.cobro = { ...state.cobro, parte: p, valor: undefined }; // elegir una parte vuelve al valor calculado
    refresh();
  });
  $('fromCatalog').addEventListener('click', (ev) => { ev.stopPropagation(); openCatalog($('fromCatalog')); });
  $in('clienteNombre').addEventListener('change', () => autocompletarCliente());
  $in('cobroCliente').addEventListener('change', () => autocompletarCliente(['cobroCliente', 'cobroNit', 'cobroCel']));
  $('dashboard').addEventListener('click', (ev) => {
    const f = (ev.target as HTMLElement).closest<HTMLElement>('[data-filter]')?.dataset.filter;
    if (!f) return;
    savedFilter = f as Estado;
    renderSavedList();
  });
  $('waBtn').addEventListener('click', abrirWhatsApp);
  $('shareBtn').addEventListener('click', async () => {
    toast('Preparando imagen…');
    try {
      const shared = await sharePng(state, mensajeCliente());
      if (!shared) toast('Tu navegador no comparte archivos: la imagen se descargó');
    } catch (e) { console.error(e); toast('No se pudo compartir', 'err'); }
  });
  $('backupBtn').addEventListener('click', () => { respaldar().catch(() => toast('No se pudo crear el respaldo', 'err')); });
  const restoreInput = Object.assign(document.createElement('input'), { type: 'file', accept: '.json,application/json', hidden: true });
  document.body.appendChild(restoreInput);
  restoreInput.addEventListener('change', () => { const f = restoreInput.files?.[0]; restoreInput.value = ''; if (f) restaurar(f); });
  $('restoreBtn').addEventListener('click', () => restoreInput.click());
  renderClientes();
  initPwa();
  initDrive();
  initSincronizacion();
  initTeclado();
  initPerfiles();
  initOpciones();
  initHitos();
  initPago();
  initTerceros();
  initAtras();
}

/**
 * Gesto / botón atrás en el celular (sobre todo en la app instalada, donde sin historial
 * cierra la app). Atrás cierra primero lo que esté abierto, luego vuelve de la vista previa
 * o a la pestaña anterior; en la pantalla inicial pide un segundo gesto para salir.
 */
function initAtras() {
  if (!matchMedia('(pointer: coarse)').matches && !esStandalone()) return;
  const abierto = () => document.querySelector('.modal-overlay:not([hidden]):not(.closing), #moreMenu:not([hidden]), .ip, .cp, .driver-popover');
  const atras = (): boolean => {
    if (abierto()) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; }
    if ((document.querySelector('.app') as HTMLElement).dataset.view === 'preview') { setView('edit'); return true; }
    const prev = pilaTabs.pop();
    if (prev) { volviendoTab = true; showTab(prev); volviendoTab = false; return true; }
    return false;
  };
  // Una entrada "guardia" en el historial: atrás la consume y aquí se decide qué hacer
  if (history.state?.cot !== 'guardia') {
    history.replaceState({ cot: 'base' }, '');
    history.pushState({ cot: 'guardia' }, '');
  }
  let salirHasta = 0;
  window.addEventListener('popstate', () => {
    if (atras()) { history.pushState({ cot: 'guardia' }, ''); return; }
    if (Date.now() < salirHasta) { history.back(); return; } // segundo gesto: ahora sí sale
    salirHasta = Date.now() + 2000;
    toast('Desliza atrás otra vez para salir');
    history.pushState({ cot: 'guardia' }, '');
  });
}

/**
 * Teclado del celular: la app se encoge (interactive-widget=resizes-content) y aquí se marca
 * html.teclado para esconder las barras de abajo. Si el navegador dejó la página corrida
 * (pasa en la app instalada al cerrar el teclado), se devuelve a su lugar.
 */
function initTeclado() {
  const vv = window.visualViewport;
  let alto = vv?.height ?? innerHeight;
  const ajustar = () => {
    const h = vv?.height ?? innerHeight;
    const enCampo = !!(document.activeElement as HTMLElement | null)?.matches?.('input, textarea, [contenteditable]');
    // Sin un campo activo no hay teclado: esa es la altura completa de referencia
    if (!enCampo || h > alto) alto = h;
    document.documentElement.classList.toggle('teclado', enCampo && h < alto - 120);
    const se = document.scrollingElement;
    if (se && se.scrollTop !== 0) se.scrollTop = 0;
  };
  vv?.addEventListener('resize', ajustar);
  window.addEventListener('resize', ajustar);
  vv?.addEventListener('scroll', () => { if (!document.documentElement.classList.contains('teclado')) ajustar(); });
  document.addEventListener('focusout', () => setTimeout(ajustar, 250));
  window.addEventListener('orientationchange', () => { alto = 0; setTimeout(ajustar, 400); });
  document.addEventListener('focusin', () => setTimeout(ajustar, 300));
}

/**
 * La app instalada y las pestañas del navegador comparten localStorage, pero cada ventana
 * dibuja su lista al abrir. Si otra ventana guarda, borra o restaura, aquí se refresca sola.
 */
function initSincronizacion() {
  window.addEventListener('storage', (ev) => {
    if (ev.key === null || ev.key === 'cotizador:saved') { renderSavedList(); renderDrive(); }
    if (ev.key === null || ev.key === CLI_KEY) renderClientes();
    if (ev.key === 'cotizador:drive') renderDrive();
  });
  // Al volver a la app (otra pestaña, segundo plano en el celular) la lista se pone al día
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') renderSavedList(); });
}

// ── Formulario ───────────────────────────────────────────────────────────────

/** En una cuenta suelta el cliente es el del documento; desde una cotización se cambia solo en la cuenta. */
function setClienteCobro(p: Partial<Cliente>) {
  const nuevo = { ...clienteCobro(state), ...p };
  if (esCuenta(state)) state.cliente = nuevo;
  else state.cobro = { ...state.cobro, cliente: nuevo };
}
function setEmisor(p: NonNullable<NonNullable<Cotizacion['cobro']>['emisor']>) {
  state.cobro = { ...state.cobro, emisor: { ...state.cobro?.emisor, ...p } };
}

const FIELDS: [string, () => string, (v: string) => void][] = [
  ['numero', () => state.numero, (v) => { state.numero = v; }],
  ['fecha', () => state.fecha, (v) => { state.fecha = v; }],
  ['titulo', () => state.titulo ?? '', (v) => { state.titulo = v; }],
  ['clienteNombre', () => state.cliente?.nombre ?? '', (v) => { state.cliente = { nit: '', ...state.cliente, nombre: v }; }],
  ['clienteNit', () => state.cliente?.nit ?? '', (v) => { state.cliente = { nombre: '', ...state.cliente, nit: v }; }],
  ['clienteCel', () => state.cliente?.cel ?? '', (v) => { state.cliente = { nombre: '', nit: '', ...state.cliente, cel: v }; }],
  ['vigencia', () => fmtNum(state.vigenciaDias), (v) => { const n = parseNum(v); state.vigenciaDias = n && n > 0 ? Math.round(n) : undefined; }],
  ['ivaTasa', () => fmtNum(state.impuestos?.ivaTasa), (v) => { setImp({ ivaTasa: parseNum(v) }); }],
  ['descuento', () => fmtNum(state.impuestos?.descuento), (v) => { setImp({ descuento: parseNum(v) }); }],
  ['anticipo', () => fmtNum(state.impuestos?.anticipo), (v) => { setImp({ anticipo: parseNum(v) }); }],
  ['alcance', () => state.alcance, (v) => { state.alcance = v; }],
  ['tiempoEntrega', () => state.tiempoEntrega, (v) => { state.tiempoEntrega = v; }],
  ['empresa', () => state.branding.empresa ?? '', (v) => { state.branding.empresa = v; }],
  ['repNombre', () => state.branding.representante.nombre, (v) => { state.branding.representante.nombre = v; }],
  ['repCedula', () => state.branding.representante.cedula, (v) => { state.branding.representante.cedula = v; }],
  ['cWeb', () => state.branding.contacto.web, (v) => { state.branding.contacto.web = v; }],
  ['cEmail', () => state.branding.contacto.email, (v) => { state.branding.contacto.email = v; }],
  ['cCel', () => state.branding.contacto.cel, (v) => { state.branding.contacto.cel = v; }],
  ['cCiudad', () => state.branding.contacto.ciudad, (v) => { state.branding.contacto.ciudad = v; }],
  ['cPais', () => state.branding.contacto.pais, (v) => { state.branding.contacto.pais = v; }],
  ['banco', () => state.branding.banco ?? '', (v) => { state.branding.banco = v; }],
  ['nombreLegal', () => state.branding.nombreLegal ?? '', (v) => { state.branding.nombreLegal = v; }],
  ['trm', () => numTxt(state.trm), (v) => { state.trm = numero(v); }],
  ['notaTerceros', () => state.notaTerceros ?? '', (v) => { state.notaTerceros = v.trim() ? v : undefined; }],
  ['razonSocial', () => state.branding.nombreLegal ?? '', (v) => { state.branding.nombreLegal = v; }],
  ['nitEmpresa', () => state.branding.nit ?? '', (v) => { state.branding.nit = v.trim() ? v : undefined; }],
  ['cargo', () => state.branding.cargo ?? '', (v) => { state.branding.cargo = v.trim() ? v : undefined; }],
  ['direccion', () => state.branding.direccion ?? '', (v) => { state.branding.direccion = v; }],
  ['cobroDesde', () => state.cobro?.desde ?? '', (v) => { state.cobro = { ...state.cobro, desde: v }; }],
  ['cobroHasta', () => state.cobro?.hasta ?? '', (v) => { state.cobro = { ...state.cobro, hasta: v }; }],
  ['cobroFecha', () => state.cobro?.fecha || today(), (v) => { state.cobro = { ...state.cobro, fecha: v }; }],
  ['cobroConcepto', () => state.cobro?.concepto ?? '', (v) => { state.cobro = { ...state.cobro, concepto: v }; }],
  ['cobroCiudad', () => state.cobro?.ciudad ?? '', (v) => { state.cobro = { ...state.cobro, ciudad: v }; }],
  ['cobroNota', () => state.cobro?.nota ?? '', (v) => { state.cobro = { ...state.cobro, nota: v }; }],
  // Cuenta de cobro suelta: número y cliente en la misma pestaña
  ['cobroNumero', () => numeroVisible(state), (v) => { if (esCuenta(state) && v.trim()) state.numero = numeroCuenta(v); }],
  ['cobroCliente', () => clienteCobro(state).nombre ?? '', (v) => { setClienteCobro({ nombre: v }); }],
  ['cobroNit', () => clienteCobro(state).nit ?? '', (v) => { setClienteCobro({ nit: v }); }],
  ['cobroCel', () => clienteCobro(state).cel ?? '', (v) => { setClienteCobro({ cel: v }); }],
  ['cobroBanco', () => state.cobro?.banco ?? '', (v) => { state.cobro = { ...state.cobro, banco: v }; }],
  ['cobroEmNombre', () => state.cobro?.emisor?.nombre ?? '', (v) => { setEmisor({ nombre: v }); }],
  ['cobroEmCedula', () => state.cobro?.emisor?.cedula ?? '', (v) => { setEmisor({ cedula: v }); }],
  ['cobroEmDir', () => state.cobro?.emisor?.direccion ?? '', (v) => { setEmisor({ direccion: v }); }],
  ['cobroEmTel', () => state.cobro?.emisor?.telefono ?? '', (v) => { setEmisor({ telefono: v }); }],
];

/** Breve animación para señalar que un valor cambió. */
function pulse(el: HTMLElement) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  el.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.06)', color: '#f2d22b' }, { transform: 'scale(1)' }], { duration: 380, easing: 'ease-out' });
}

// ── Términos como lista editable ─────────────────────────────────────────────
function renderTerminos(focusIdx?: number) {
  const wrap = $('terminosList');
  if (!state.terminos.length) {
    wrap.innerHTML = '<p class="hint">Sin términos. Ejemplos: forma de pago, vigencia de la oferta, número de revisiones.</p>';
    return;
  }
  wrap.innerHTML = state.terminos.map((t, i) => `
    <div class="term-row">
      <span class="term-dot" aria-hidden="true"></span>
      <textarea class="auto" rows="1" data-term="${i}" aria-label="Término ${i + 1}" placeholder="Ej. 50% para iniciar y 50% contra entrega">${escapeHtml(t)}</textarea>
      <button type="button" class="icon-btn danger" data-del-term="${i}" title="Quitar término" aria-label="Quitar término ${i + 1}">${ICONS.trash}</button>
    </div>`).join('');
  requestAnimationFrame(() => {
    wrap.querySelectorAll<HTMLTextAreaElement>('textarea').forEach(autosize);
    if (focusIdx != null) {
      const ta = wrap.querySelector<HTMLTextAreaElement>(`[data-term="${focusIdx}"]`);
      ta?.focus();
      ta?.closest('.term-row')?.classList.add('enter');
    }
  });
}

function hydrateForm() {
  for (const [id, get] of FIELDS) $in(id).value = get();
  $in('costoAuto').checked = state.costoTotalAuto;
  $in('aceptacionCliente').checked = !!state.aceptacionCliente;
  $in('iconosItems').checked = state.iconosItems !== false;
  $in('mostrarBanco').checked = state.mostrarBanco !== false;
  aplicarTipoPersona();
  ($('notaTerceros') as HTMLTextAreaElement).placeholder = NOTA_TERCEROS;
  modoPago = modoPagoDe(state);
  delete memoPago.anticipo; delete memoPago.hitos; delete memoPago.entrega;
  renderPago();
  renderTerceros();
  renderPerfiles();
  costoMoney?.paint();
  cobroMoney?.paint();
  renderDetalle();
  $in('cobroConPeriodo').checked = state.cobro?.conPeriodo !== false;
  aplicarModo();
  renderEstado();
  renderTerminos();
  paintImages();
  verGrupos = state.items.some((it) => grupoDe(it));
  renderItems();
  renderDesign();
}

function load(c: Cotizacion, msg?: string) {
  state = normalize(c);
  state.perfilId = perfilDe(state.perfilId)?.id;
  revisarMarcaPropia();
  collapsedItems.clear();
  hydrateForm();
  refresh();
  if (marcaPropia) toast(`${msg ? msg + '. ' : ''}Tiene la marca de cuando la guardaste`, 'ok', { label: 'Usar mi perfil', run: usarPerfilActual });
  else if (msg) toast(msg);
}

/**
 * Abre una cotización de un JSON. Sin marca toma un perfil (el de `perfilNombre` o el activo) con
 * su diseño si el JSON no trae uno. Si ya hay una guardada con el mismo número, pregunta si se
 * importa con el siguiente número libre o si la reemplaza (al guardar se escribiría encima).
 */
async function importar(c: Cotizacion) {
  let msg = esCuenta(c) ? 'Cuenta de cobro importada' : 'Cotización importada';
  if (!c.branding) {
    const n = (s?: string) => (s ?? '').trim().toLowerCase();
    const p = perfiles().find((x) => n(c.perfilNombre) && (n(x.nombre) === n(c.perfilNombre) || n(nombreMarca(x.branding)) === n(c.perfilNombre))) ?? perfilDe();
    c.branding = p ? copiaMarca(p.branding) : structuredClone(state.branding);
    c.perfilId = p?.id;
    if (!c.diseno && !c.colores && !c.plantilla) aplicarEstilo(c, p);
    if (p) msg += ` con tu perfil «${p.nombre}»`;
  }
  delete c.perfilNombre;
  const sinFechaCot = (x: Cotizacion) => JSON.stringify({ ...x, actualizado: undefined });
  const otra = loadSaved().find((x) => x.numero === c.numero);
  if (otra && sinFechaCot(otra) !== sinFechaCot(c)) {
    const cuenta = esCuenta(c);
    const libre = cuenta ? nextNumeroCuenta() : nextNumero();
    const nombre = (x: Cotizacion) => [x.cliente?.nombre?.trim() || 'Sin cliente', x.alcance?.trim()].filter(Boolean).join(' · ');
    const r = await elegir({
      titulo: `Ya tienes la ${cuenta ? 'cuenta de cobro' : 'cotización'} ${numeroVisible(otra)}`,
      mensaje: `La guardada es ${nombre(otra)} (${formatCOP(totales(otra).total)}, ${otra.fecha}). La que importas es ${nombre(c)} (${formatCOP(totales(c).total)}).`,
      opciones: [
        { id: 'nueva', titulo: `Importarla como N.º ${numeroVisible({ ...c, numero: libre })}`, detalle: 'Quedan las dos; la guardada no se toca' },
        { id: 'reemplazar', titulo: `Reemplazar la ${numeroVisible(otra)}`, detalle: 'Al guardar, la importada queda en su lugar' },
      ],
    });
    if (!r) return;
    if (r === 'nueva') { c.numero = libre; msg += ` como N.º ${numeroVisible(c)}`; }
  }
  load(c, msg);
}

// ── Perfiles de marca ────────────────────────────────────────────────────────
// El perfil es la fuente de verdad (logo, firma, contacto, cuenta). Cada cotización guarda
// qué perfil usa y una copia de la marca: así un documento ya enviado no cambia si después
// cambias de cuenta. Si una cotización abierta tiene una copia distinta a su perfil, queda
// "con marca propia": lo que se edite en Mi marca solo la afecta a ella.
// El perfil también recuerda el último diseño y colores que se usaron con él: al cambiar de
// perfil (o empezar una cotización) la plantilla y los colores son los de esa marca.

type Estilo = { diseno?: DisenoId; colores?: Colores; actualizado?: string };
type Perfil = { id: string; nombre: string; branding: Cotizacion['branding']; estilo?: Estilo };
const PERFILES_KEY = 'cotizador:perfiles';
const PERFIL_ACTIVO_KEY = 'cotizador:perfilActivo';
let marcaPropia = false;

const perfiles = (): Perfil[] => loadJson<Perfil[]>(PERFILES_KEY, []);
const guardarPerfiles = (l: Perfil[]) => saveJson(PERFILES_KEY, l);
const perfilActivoId = (): string => { try { return localStorage.getItem(PERFIL_ACTIVO_KEY) || ''; } catch { return ''; } };
const setPerfilActivo = (id: string) => { try { localStorage.setItem(PERFIL_ACTIVO_KEY, id); } catch { /* sin storage */ } };
/** El perfil pedido; si no existe, el activo; si no, el primero. */
function perfilDe(id?: string): Perfil | undefined {
  const l = perfiles();
  return l.find((p) => p.id === id) ?? l.find((p) => p.id === perfilActivoId()) ?? l[0];
}
const nombreMarca = (b: Cotizacion['branding']) => b.empresa?.trim() || b.representante?.nombre?.trim() || 'Mi marca';
const sinFecha = (b: Cotizacion['branding']) => JSON.stringify({ ...b, actualizado: undefined });
const copiaMarca = (b: Cotizacion['branding']) => structuredClone(b);

/** Primera vez: el perfil "principal" sale de la marca que ya había. */
function asegurarPerfiles(base: Cotizacion['branding']) {
  if (perfiles().length) return;
  guardarPerfiles([{ id: 'principal', nombre: nombreMarca(base), branding: copiaMarca(base) }]);
  setPerfilActivo('principal');
}

function revisarMarcaPropia() {
  const p = perfilDe(state.perfilId);
  marcaPropia = !!p && sinFecha(p.branding) !== sinFecha(state.branding);
  marcaVista = sinFecha(state.branding);
}

/** La marca editada pasa al perfil de la cotización (y a la marca de compatibilidad). */
function guardarEnPerfil() {
  const l = perfiles();
  const p = l.find((x) => x.id === state.perfilId) ?? l.find((x) => x.id === perfilActivoId());
  if (!p) return;
  if (JSON.stringify(p.branding) !== JSON.stringify(state.branding)) {
    p.branding = copiaMarca(state.branding);
    guardarPerfiles(l);
  }
  if (p.id === perfilActivoId()) saveBranding(state.branding);
}

/** Diseño y colores de la cotización abierta como estilo de su perfil (con una pausa: el selector de color llama muchas veces). */
let estiloTimer: ReturnType<typeof setTimeout> | undefined;
function guardarEstiloEnPerfil() {
  if (marcaPropia || esCuenta(state)) return;
  clearTimeout(estiloTimer);
  estiloTimer = setTimeout(() => {
    const l = perfiles();
    const p = l.find((x) => x.id === state.perfilId) ?? l.find((x) => x.id === perfilActivoId());
    if (!p) return;
    const est = { diseno: disenoDe(state), colores: coloresDe(state) };
    if (JSON.stringify({ diseno: p.estilo?.diseno, colores: p.estilo?.colores }) === JSON.stringify(est)) return;
    p.estilo = { ...est, actualizado: new Date().toISOString() };
    guardarPerfiles(l);
    programarRespaldo();
  }, 600);
}

/** Pone en la cotización el diseño y los colores de un perfil (si los tiene). */
function aplicarEstilo(c: Cotizacion, p?: Perfil) {
  if (p?.estilo?.diseno) c.diseno = p.estilo.diseno;
  if (p?.estilo?.colores) { c.colores = { ...p.estilo.colores }; c.coloresOverride = {}; }
}

/** Fecha del último cambio de un perfil (marca o estilo), para combinar respaldos. */
const fechaPerfil = (p: Perfil) => [p.branding.actualizado ?? '', p.estilo?.actualizado ?? ''].sort().at(-1)!;

/** La cotización abierta toma la marca de su perfil (y su diseño y colores si se cambió de perfil). */
function usarPerfilActual(conEstilo = false) {
  const p = perfilDe(state.perfilId);
  if (!p) return;
  state.perfilId = p.id;
  state.branding = copiaMarca(p.branding);
  if (conEstilo && !esCuenta(state)) aplicarEstilo(state, p);
  marcaPropia = false;
  marcaVista = sinFecha(state.branding);
  hydrateForm();
  refresh();
  toast(`La cotización ahora usa el perfil «${p.nombre}»`);
}

function renderPerfiles() {
  const l = perfiles();
  const cur = perfilDe(state.perfilId);
  $('perfilChips').innerHTML = l.map((p) =>
    `<button type="button" role="radio" aria-checked="${p.id === cur?.id}" class="${p.id === cur?.id ? 'active' : ''}" data-perfil="${p.id}">${escapeHtml(p.nombre)}</button>`).join('');
  ($('perfilEliminar') as HTMLElement).hidden = l.length < 2;
  $('perfilHint').textContent = marcaPropia
    ? ''
    : `Lo que cambies aquí se guarda en el perfil «${cur?.nombre ?? 'Mi marca'}» y lo usan tus cotizaciones nuevas.`;
  ($('perfilHint') as HTMLElement).hidden = marcaPropia;
  ($('marcaAviso') as HTMLElement).hidden = !marcaPropia;
}

/** Combina los perfiles de un respaldo: por perfil, gana la marca cambiada más recientemente. */
function combinarPerfiles(data: Respaldo) {
  const l = perfiles();
  if (data.perfiles?.length) {
    for (const r of data.perfiles) {
      const i = l.findIndex((p) => p.id === r.id);
      if (i < 0) l.push(r);
      else if (fechaPerfil(r) > fechaPerfil(l[i])) l[i] = { ...r };
    }
  } else if (data.marca) {
    // Respaldo de antes de los perfiles: su marca va al perfil activo si es más reciente
    const p = l.find((x) => x.id === perfilActivoId()) ?? l[0];
    if (p && (!p.branding.representante?.nombre || (data.marca.actualizado ?? '') > (p.branding.actualizado ?? ''))) p.branding = copiaMarca(data.marca);
  }
  guardarPerfiles(l);
  // La cotización abierta se pone al día con su perfil, salvo que tenga marca propia
  const p = perfilDe(state.perfilId);
  if (p && !marcaPropia && sinFecha(p.branding) !== sinFecha(state.branding)) {
    state.branding = copiaMarca(p.branding);
    marcaVista = sinFecha(state.branding);
    hydrateForm();
  }
}

function initPerfiles() {
  $('perfilChips').addEventListener('click', (ev) => {
    const id = (ev.target as HTMLElement).closest<HTMLElement>('[data-perfil]')?.dataset.perfil;
    const p = id ? perfiles().find((x) => x.id === id) : undefined;
    if (!p || (p.id === state.perfilId && !marcaPropia)) return;
    state.perfilId = p.id;
    setPerfilActivo(p.id);
    usarPerfilActual(true);
  });
  $('marcaUsarPerfil').addEventListener('click', () => usarPerfilActual());
  $('perfilNuevo').addEventListener('click', async () => {
    const nombre = await pedirTexto({
      titulo: 'Nuevo perfil de marca',
      mensaje: 'Por ejemplo, tu otra empresa. Empieza como copia del perfil actual: después cambias el logo, los datos y la cuenta.',
      placeholder: 'Nombre del perfil', aceptar: 'Crear perfil',
    });
    if (!nombre) return;
    const p: Perfil = { id: makeId(), nombre, branding: { ...copiaMarca(state.branding), actualizado: new Date().toISOString() }, estilo: { diseno: disenoDe(state), colores: coloresDe(state) } };
    guardarPerfiles([...perfiles(), p]);
    state.perfilId = p.id;
    setPerfilActivo(p.id);
    usarPerfilActual();
    burbuja($('perfilChips').querySelector(`[data-perfil="${p.id}"]`), true);
  });
  $('perfilRenombrar').addEventListener('click', async () => {
    const p = perfilDe(state.perfilId);
    if (!p) return;
    const nombre = await pedirTexto({ titulo: 'Renombrar perfil', valor: p.nombre, aceptar: 'Renombrar' });
    if (!nombre || nombre === p.nombre) return;
    guardarPerfiles(perfiles().map((x) => (x.id === p.id ? { ...x, nombre } : x)));
    renderPerfiles();
    renderSavedList();
  });
  $('perfilEliminar').addEventListener('click', async () => {
    const l = perfiles();
    const p = perfilDe(state.perfilId);
    if (!p || l.length < 2) return;
    if (!(await confirmar({
      titulo: `¿Eliminar el perfil «${p.nombre}»?`,
      mensaje: 'Las cotizaciones que lo usan conservan su copia de la marca. Este perfil ya no estará para cotizaciones nuevas.',
      aceptar: 'Eliminar', peligro: true,
    }))) return;
    await animarSalida($('perfilChips').querySelector(`[data-perfil="${p.id}"]`));
    const resto = l.filter((x) => x.id !== p.id);
    guardarPerfiles(resto);
    setPerfilActivo(resto[0].id);
    saveBranding(resto[0].branding);
    state.perfilId = resto[0].id;
    revisarMarcaPropia(); // la cotización abierta conserva su marca hasta que elija usar el perfil
    renderPerfiles();
    renderSavedList();
    toast('Perfil eliminado');
  });
}

// ── Init ─────────────────────────────────────────────────────────────────────

export function initEditor() {
  const draft = loadDraft();
  const branding = loadBranding();
  const initial = draft ?? nuevaCotizacion(nextNumero());
  if (branding && !draft) initial.branding = branding;
  state = normalize(initial);
  asegurarPerfiles(branding ?? state.branding);
  state.perfilId = perfilDe(state.perfilId)?.id;
  revisarMarcaPropia();

  // Fechas dd-mm-aaaa con máscara y calendario (antes de FIELDS, para que lean el valor ya formateado)
  document.querySelectorAll<HTMLInputElement>('input[data-date]').forEach((el) => dateField(el, () => el.dispatchEvent(new Event('change'))));
  // Campos numéricos: solo dígitos y una coma; nada de negativos. Porcentajes hasta 100.
  const NUMERICOS: Record<string, number | undefined> = { vigencia: undefined, ivaTasa: 100, descuento: undefined, anticipo: 100 };
  for (const [id, , set] of FIELDS) {
    const el = $in(id);
    const tope = NUMERICOS[id];
    const h = () => {
      if (id in NUMERICOS) {
        const limpio = el.value.replace(/[^\d.,]/g, '').replace(/,(?=.*,)/g, '');
        if (limpio !== el.value) el.value = limpio;
        const n = parseFloat(limpio.replace(/\./g, '').replace(',', '.'));
        const esPct = id !== 'descuento' || state.impuestos?.descuentoTipo !== 'valor';
        if (tope != null && n > tope) el.value = String(tope);
        else if (id === 'descuento' && esPct && n > 100) el.value = '100';
      }
      set(el.value);
      refresh();
    };
    el.addEventListener('input', h);
    el.addEventListener('change', h);
  }
  costoMoney = moneyField($in('costoTotal'), () => state.costoTotal, (v) => { state.costoTotal = v; refresh(); }, 50000);
  $in('costoAuto').addEventListener('change', () => { state.costoTotalAuto = $in('costoAuto').checked; refresh(); costoMoney?.paint(); });
  // Borrar el valor vuelve al calculado (el de la cotización o la suma del detalle), no a $0
  cobroMoney = moneyField($in('cobroValor'), () => valorCobro(state), (v) => {
    state.cobro = { ...state.cobro, valor: $in('cobroValor').value.trim() ? v : undefined };
    refresh();
  }, 50000);
  initDetalle();
  $('cobroValorAuto').addEventListener('click', () => { state.cobro = { ...state.cobro, valor: undefined }; refresh(); cobroMoney?.paint(); pulse($in('cobroValor')); });
  $('cobroEstado').addEventListener('click', (ev) => {
    const e = (ev.target as HTMLElement).closest<HTMLElement>('[data-estado]')?.dataset.estado as Estado | undefined;
    if (!e) return;
    state.estado = e;
    renderEstado();
    refresh();
    if (loadSaved().some((x) => x.numero === state.numero)) { persistSaved(state); renderSavedList(); driveAuto(false); }
  });
  $('cuentaRepetir').addEventListener('click', () => repetirCuenta(state));
  $('cobroRecargar').addEventListener('click', async () => {
    if (!(await confirmar({ titulo: '¿Cargar los valores de la cotización?', mensaje: 'Se quitan los cambios de esta cuenta (cliente, valor, concepto y tus datos) y vuelven los de la cotización. Las fechas y la nota se quedan.', aceptar: 'Cargar valores', icono: 'restore' }))) return;
    const { fecha, desde, hasta, nota, parte, ciudad } = state.cobro ?? {};
    state.cobro = { fecha, desde, hasta, nota, parte, ciudad };
    hydrateForm();
    refresh();
    toast('La cuenta tiene otra vez los valores de la cotización');
  });
  $('cobroDesdeCero').addEventListener('click', async () => {
    if (!(await confirmar({ titulo: '¿Nueva cuenta de cobro desde cero?', mensaje: 'Empieza una cuenta sin cotización, con su propio número. Lo que no hayas guardado de la cotización se pierde: si quieres conservarla, toca Guardar primero.', aceptar: 'Empezar desde cero', icono: 'doc' }))) return;
    nuevoDocumento('cuenta');
  });
  $('cobroDesdeCotizacion').addEventListener('click', async () => {
    const cots = loadSaved().filter((x) => !esCuenta(x))
      .sort((a, b) => (b.actualizado ?? '').localeCompare(a.actualizado ?? '') || b.numero.localeCompare(a.numero)).slice(0, 12);
    if (!cots.length) { toast('Aún no tienes cotizaciones guardadas', 'err'); return; }
    const num = await elegir({
      titulo: 'Cargar valores de una cotización',
      mensaje: 'Copia el cliente, el valor y el concepto. Después puedes cambiar lo que quieras.',
      opciones: cots.map((q) => ({ id: q.numero, titulo: `${q.numero} · ${q.cliente?.nombre || 'Sin cliente'}`, detalle: `${formatCOP(valorCalculadoCobro(q))}${q.alcance ? ' · ' + q.alcance : ''}` })),
    });
    const q = cots.find((x) => x.numero === num);
    if (!q) return;
    state.cliente = { nombre: '', nit: '', ...structuredClone(q.cliente) };
    const cc = cuentaDesdeCotizacion({ ...q, cobro: { ...q.cobro, desde: undefined, hasta: undefined } }, today());
    state.cobro = {
      ...state.cobro,
      valor: valorCalculadoCobro(q),
      concepto: q.cobro?.concepto?.trim() || cc.concepto.replace(/\.$/, ''),
      desde: q.cobro?.desde ?? state.cobro?.desde,
      hasta: q.cobro?.hasta ?? state.cobro?.hasta,
    };
    hydrateForm();
    refresh();
    toast(`Valores de la cotización ${q.numero} cargados`);
  });

  // Textareas que crecen con el contenido
  document.addEventListener('input', (ev) => {
    const t = ev.target as HTMLElement;
    if (t instanceof HTMLTextAreaElement && t.classList.contains('auto')) autosize(t);
  });

  // Términos
  const terms = $('terminosList');
  terms.addEventListener('input', (ev) => {
    const t = ev.target as HTMLTextAreaElement;
    if (t.dataset.term == null) return;
    state.terminos[Number(t.dataset.term)] = t.value.replace(/\n/g, ' ');
    refresh();
  });
  terms.addEventListener('keydown', (ev) => {
    const t = ev.target as HTMLTextAreaElement;
    if (t.dataset.term == null || ev.key !== 'Enter') return;
    // Enter crea el siguiente término; Shift+Enter no aplica (los términos son de una línea)
    ev.preventDefault();
    const i = Number(t.dataset.term) + 1;
    state.terminos.splice(i, 0, '');
    renderTerminos(i);
    refresh();
  });
  terms.addEventListener('click', (ev) => {
    const del = (ev.target as HTMLElement).closest<HTMLElement>('[data-del-term]')?.dataset.delTerm;
    if (del == null) return;
    const i = Number(del);
    const [quitado] = state.terminos.splice(i, 1);
    renderTerminos();
    refresh();
    if (quitado?.trim()) toast('Término quitado', 'ok', { label: 'Deshacer', run: () => { state.terminos.splice(i, 0, quitado); renderTerminos(); refresh(); } });
  });
  $('addTermino').addEventListener('click', () => {
    state.terminos.push('');
    renderTerminos(state.terminos.length - 1);
  });

  // Pestañas
  document.querySelectorAll<HTMLElement>('.tab').forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab!)));
  let lastTab = 'cotizacion';
  try { lastTab = localStorage.getItem('cotizador:tab') || lastTab; } catch { /* */ }
  const tabUrl = new URLSearchParams(location.search).get('tab');
  if (tabUrl) { lastTab = tabUrl; history.replaceState(history.state, '', location.pathname); }
  if (!document.querySelector(`.tab[data-tab="${lastTab}"]`)) lastTab = 'cotizacion';
  const nuevaUrl = new URLSearchParams(location.search).get('nueva');
  if (nuevaUrl) history.replaceState(history.state, '', location.pathname);

  // Estado
  $('estadoGroup').addEventListener('click', (ev) => {
    const e = (ev.target as HTMLElement).closest<HTMLElement>('[data-estado]')?.dataset.estado as Estado | undefined;
    if (!e) return;
    state.estado = e;
    renderEstado();
    refresh();
  });

  // Ítems
  $('addItem').addEventListener('click', () => {
    const before = cardRects();
    const ult = state.items.at(-1);
    const nuevo: Item = { id: makeId(), iconKey: ult?.iconKey ?? 'code', titulo: '', descripcion: '', valor: 0, ...(ult && grupoDe(ult) ? { grupo: ult.grupo } : {}) };
    state.items.push(nuevo);
    sumarAOpciones(nuevo);
    renderItems();
    flip(before, nuevo.id);
    refresh();
    const card = $('items').querySelector<HTMLElement>(`[data-id="${nuevo.id}"]`);
    card?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    card?.querySelector<HTMLInputElement>('input[data-action=titulo]')?.focus({ preventScroll: true });
  });
  $in('agruparItems').addEventListener('change', () => {
    verGrupos = $in('agruparItems').checked;
    const antes = new Map(state.items.map((it) => [it.id, it.grupo]));
    const habia = state.items.some((it) => grupoDe(it));
    if (!verGrupos) state.items.forEach((it) => { delete it.grupo; });
    renderItems();
    if (verGrupos) {
      collapsedItems.clear();
      renderItems();
      $('items').querySelector<HTMLInputElement>('input[data-action=grupo]')?.focus();
      toast('Escribe en cada ítem su fase o sección; los del mismo grupo se juntan solos');
      return;
    }
    if (!habia) return;
    refresh();
    toast('Quitaste los grupos', 'ok', {
      label: 'Deshacer',
      run: () => {
        state.items.forEach((it) => { if (antes.get(it.id)) it.grupo = antes.get(it.id); });
        verGrupos = true;
        renderItems();
        refresh();
      },
    });
  });

  $('toggleAllItems').addEventListener('click', () => {
    const all = state.items.every((it) => collapsedItems.has(it.id));
    state.items.forEach((it) => (all ? collapsedItems.delete(it.id) : collapsedItems.add(it.id)));
    renderItems();
  });
  (['precio', 'titulo', 'tipo'] as SortField[]).forEach((f) => $(`sort-${f}`).addEventListener('click', () => applySort(f)));

  // Diseño y colores
  $('designGallery').addEventListener('click', (ev) => {
    const id = (ev.target as HTMLElement).closest<HTMLElement>('[data-diseno]')?.dataset.diseno as DisenoId | undefined;
    if (!id) return;
    state.diseno = id;
    renderDesign();
    refresh();
    guardarEstiloEnPerfil();
  });
  const onColor = (which: 'primary' | 'secondary', v: string) => {
    if (!/^#[0-9a-f]{6}$/i.test(v)) return;
    const c = coloresDe(state);
    setColores(which === 'primary' ? v : c.primary, which === 'secondary' ? v : c.secondary);
  };
  for (const which of ['primary', 'secondary'] as const) {
    const btn = $(which === 'primary' ? 'colorPrimaryBtn' : 'colorSecondaryBtn');
    const other = which === 'primary' ? 'secondary' : 'primary';
    btn.addEventListener('click', () => openColorPicker(btn, coloresDe(state)[which], which === 'primary' ? 'Color principal' : 'Color secundario', (hex) => onColor(which, hex),
      (hex) => {
        const r = contrast(hex, coloresDe(state)[other]);
        const lvl = r >= 4.5 ? 'bien' : r >= 3 ? 'justo' : 'bajo';
        return `<span class="cp-ct ${lvl}">Contraste con el ${other === 'primary' ? 'principal' : 'secundario'}: <b>${r.toFixed(1).replace('.', ',')}:1</b> ${lvl === 'bien' ? '✓' : lvl === 'justo' ? '· justo' : '· bajo'}</span>`;
      }));
  }
  $('contrastBox').addEventListener('click', (ev) => {
    const fix = (ev.target as HTMLElement).closest<HTMLElement>('[data-fix]')?.dataset.fix;
    if (!fix) return;
    const c = coloresDe(state);
    if (fix === 'swap') setColores(c.secondary, c.primary);
    else if (fix === 'suggest') { const d = DISENOS.find((x) => x.id === disenoDe(state))!; setColores(d.colores.primary, d.colores.secondary); }
    else setColores(c.primary, fix);
    toast('Colores ajustados');
  });
  $('paletteRow').addEventListener('click', (ev) => {
    const i = (ev.target as HTMLElement).closest<HTMLElement>('[data-paleta]')?.dataset.paleta;
    if (i == null) return;
    const p = PALETAS[Number(i)];
    setColores(p.primary, p.secondary);
  });
  $('myPalettes').addEventListener('click', async (ev) => {
    const t = ev.target as HTMLElement;
    const del = t.closest<HTMLElement>('[data-del]')?.dataset.del;
    if (del != null) {
      const idx = Number(del);
      await burbuja(t.closest('.palette-wrap'), false);
      const list = misPaletas();
      const [quitada] = list.splice(idx, 1);
      guardarPaletas(list);
      renderDesign();
      toast('Paleta quitada', 'ok', {
        label: 'Deshacer',
        run: () => {
          const l = misPaletas();
          l.splice(idx, 0, quitada);
          guardarPaletas(l);
          renderDesign();
          burbuja($('myPalettes').children[idx] ?? null, true);
        },
      });
      return;
    }
    const i = t.closest<HTMLElement>('[data-mia]')?.dataset.mia;
    if (i == null) return;
    const p = misPaletas()[Number(i)];
    if (p) setColores(p.primary, p.secondary);
  });
  $('savePalette').addEventListener('click', () => {
    const c = coloresDe(state);
    guardarPaletas([{ primary: c.primary.toUpperCase(), secondary: c.secondary.toUpperCase() }, ...misPaletas()]);
    renderDesign();
    burbuja($('myPalettes').querySelector('.palette-wrap'), true);
    toast('Paleta guardada en este navegador');
  });
  $('swapColors').addEventListener('click', () => { const c = coloresDe(state); setColores(c.secondary, c.primary); });
  $('suggestColors').addEventListener('click', () => {
    const d = DISENOS.find((x) => x.id === disenoDe(state))!;
    setColores(d.colores.primary, d.colores.secondary);
  });

  // Logo y firma
  // Logo y firma entran y salen con la misma animación tipo burbuja de las paletas
  setupDrop('logoArea', 'logoFile', async (f) => { state.branding.logoDataUrl = await imageToDataUrl(f, 700); paintImages(); refresh(); burbuja($('logoPreview'), true); });
  setupDrop('firmaArea', 'firmaFile', async (f) => { state.branding.representante.firmaDataUrl = await imageToDataUrl(f, 900); paintImages(); refresh(); burbuja($('firmaPreview'), true); });
  $('logoClear').addEventListener('click', async () => {
    await burbuja($('logoPreview'), false);
    state.branding.logoDataUrl = undefined;
    paintImages();
    refresh();
    burbuja($('logoArea').querySelector('.drop-empty'), true);
  });
  $('tipoPersona').addEventListener('click', (ev) => {
    const v = (ev.target as HTMLElement).closest<HTMLElement>('[data-tipo]')?.dataset.tipo;
    if (!v || (v === 'empresa') === esEmpresa(state.branding)) return;
    state.branding.tipo = v === 'empresa' ? 'empresa' : undefined;
    aplicarTipoPersona();
    refresh();
    if (v === 'empresa') $in(state.branding.nombreLegal?.trim() ? 'nitEmpresa' : 'razonSocial').focus();
  });
  $('logoEstilo').addEventListener('click', (ev) => {
    const v = (ev.target as HTMLElement).closest<HTMLElement>('[data-logo]')?.dataset.logo as Cotizacion['branding']['logoEstilo'];
    if (!v) return;
    state.branding.logoEstilo = v === 'original' ? undefined : v;
    paintImages();
    refresh();
  });
  $in('iconosItems').addEventListener('change', () => { state.iconosItems = $in('iconosItems').checked ? undefined : false; refresh(); });
  $in('aceptacionCliente').addEventListener('change', () => { state.aceptacionCliente = $in('aceptacionCliente').checked || undefined; refresh(); });
  $in('mostrarBanco').addEventListener('change', () => { state.mostrarBanco = $in('mostrarBanco').checked ? undefined : false; refresh(); });
  $('firmaClear').addEventListener('click', async () => {
    await burbuja($('firmaPreview'), false);
    state.branding.representante.firmaDataUrl = undefined;
    paintImages();
    refresh();
    burbuja($('firmaArea').querySelector('.drop-empty'), true);
  });

  const descargar = (pdf: File) => {
    const url = URL.createObjectURL(pdf);
    Object.assign(document.createElement('a'), { href: url, download: pdf.name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast(`${pdf.name} descargado`);
  };

  // Cuenta de cobro: PDF directo; la versión para imprimir queda en un enlace aparte
  const cuenta = async () => {
    if (esCuenta(state) && tabActual !== 'cobro') showTab('cobro');
    const falt = faltantesCobro();
    if (falt.length) { showTab('cobro'); toast('Completa los datos que faltan para la cuenta de cobro', 'err'); return; }
    toast('Preparando la cuenta de cobro…');
    try {
      descargar(await pdfCuentaCobro(state));
      if (esCuenta(state)) {
        // La cuenta suelta se guarda sola al generarla, con su número
        if (estadoDe(state) === 'borrador') state.estado = 'cobrada';
        persistSaved(state);
        recordarCliente(state.cliente);
        renderEstado();
        renderSavedList();
        driveAuto(false);
      } else if ($in('cobroMarcar').checked && estadoDe(state) !== 'pagada') {
        state.estado = 'cobrada';
        renderEstado();
        refresh();
        persistSaved(state);
      }
    } catch (e) { console.error(e); toast('No se pudo generar la cuenta de cobro', 'err'); }
  };
  $('cuentaBtn').addEventListener('click', cuenta);
  $('cuentaPrintBtn').addEventListener('click', async () => {
    if (faltantesCobro().length) { showTab('cobro'); toast('Completa los datos que faltan para la cuenta de cobro', 'err'); return; }
    try { await printCuentaCobro(state); } catch (e) { console.error(e); toast('No se pudo generar la cuenta de cobro', 'err'); }
  });

  // Acciones
  $('saveBtn').addEventListener('click', () => {
    try {
      persistSaved(state);
      recordarCliente(state.cliente);
      const msg = `${esCuenta(state) ? 'Cuenta de cobro' : 'Cotización'} ${numeroVisible(state)} guardada`;
      if (driveSugerir()) toast(msg, 'ok', { label: 'Respaldar en Drive', run: abrirDrive }); else toast(msg);
      renderSavedList();
    }
    catch { toast('No hay espacio en el navegador para guardar', 'err'); return; }
    driveAuto(true);
  });
  $('newBtn').addEventListener('click', async () => {
    const tipo = await elegir({
      titulo: '¿Qué vas a hacer?',
      mensaje: 'Lo que no hayas guardado del documento actual se perderá. Si quieres conservarlo, toca Guardar primero.',
      opciones: [
        { id: 'cotizacion', titulo: 'Cotización', detalle: 'Propuesta con ítems, IVA, diseño y totales' },
        { id: 'cuenta', titulo: 'Cuenta de cobro', detalle: 'Cobro directo sin cotización, con su propio número' },
      ],
    });
    if (tipo) nuevoDocumento(tipo as 'cotizacion' | 'cuenta');
  });
  // PDF: se descarga directo (imagen + capa de texto seleccionable, ver pdfParaCompartir).
  // El de imprimir (vectorial) queda en Más: en Android y en algunos navegadores abre la impresora.
  const pdfImprimir = async () => {
    try { await exportPdf(state); }
    catch (e) { console.error(e); toast('Error generando el PDF', 'err'); }
  };
  $('pdfBtn').addEventListener('click', async () => {
    if (esCuenta(state)) { cuenta(); return; }
    toast('Preparando el PDF…');
    try {
      descargar(await pdfParaCompartir(state));
    } catch (e) { console.error(e); toast('Error generando el PDF', 'err'); }
  });
  $('pdfPrintBtn').addEventListener('click', pdfImprimir);

  const menu = $('moreMenu');
  const closeMenu = () => { menu.hidden = true; $('moreBtn').setAttribute('aria-expanded', 'false'); };
  $('moreBtn').addEventListener('click', (ev) => {
    ev.stopPropagation();
    menu.hidden = !menu.hidden;
    $('moreBtn').setAttribute('aria-expanded', String(!menu.hidden));
  });
  menu.addEventListener('click', closeMenu);
  $('pngBtn').addEventListener('click', async () => {
    toast('Generando PNG…');
    try { await exportPng(state); toast('PNG descargado'); }
    catch (e) { console.error(e); toast('Error exportando PNG', 'err'); }
  });
  $('cuentaMenuBtn').addEventListener('click', cuenta);
  $('exportJsonBtn').addEventListener('click', async () => {
    const p = perfilDe(state.perfilId);
    const r = await elegir({
      titulo: '¿Exportar con tu marca?',
      opciones: [
        { id: 'con', titulo: 'Con mi marca', detalle: 'Logo, firma, datos y cuenta bancaria: se abre igual en otro equipo y sirve de respaldo' },
        { id: 'sin', titulo: 'Solo el contenido', detalle: `Cliente, ítems, valores y condiciones. Al importarla toma el perfil de marca de quien la abre${p ? ` (aquí, «${p.nombre}»)` : ''}` },
      ],
    });
    if (!r) return;
    exportJson(state, r === 'sin' ? { perfilNombre: marcaPropia ? undefined : p?.nombre } : undefined);
    toast(`COTIZACION_${state.numero}.json descargado${r === 'sin' ? ' sin marca' : ''}`);
  });
  $('exportMdBtn').addEventListener('click', () => { exportMarkdown(state); toast(`COTIZACION_${state.numero}.md descargado`); });
  $('importJsonBtn').addEventListener('click', () => $in('importJsonFile').click());
  $in('importJsonFile').addEventListener('change', async () => {
    const f = $in('importJsonFile').files?.[0];
    $in('importJsonFile').value = '';
    if (!f) return;
    try { await importar(await importJsonFromFile(f)); }
    catch (e: any) { toast(e?.message ?? 'Error al importar JSON', 'err'); }
  });

  // Guardadas
  $in('savedSearch').addEventListener('input', renderSavedList);
  $('savedFilters').addEventListener('click', (ev) => {
    const f = (ev.target as HTMLElement).closest<HTMLElement>('[data-filter]')?.dataset.filter;
    if (!f) return;
    savedFilter = f as Estado | 'todas' | 'cuentas';
    renderSavedList();
  });
  $('savedList').addEventListener('click', async (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLElement>('[data-act]');
    if (!btn) return;
    const num = btn.dataset.num!;
    const found = loadSaved().find((x) => x.numero === num);
    if (btn.dataset.act === 'load' && found) {
      load(found, `${esCuenta(found) ? 'Cuenta de cobro' : 'Cotización'} ${numeroVisible(found)} abierta`);
      showTab(esCuenta(found) ? 'cobro' : 'cotizacion');
    } else if (btn.dataset.act === 'rep' && found) repetirCuenta(found);
    else if (btn.dataset.act === 'dup' && found) {
      const c = structuredClone(found);
      c.numero = nextNumero();
      c.fecha = today();
      c.estado = 'borrador';
      c.cobro = {};
      const perfil = perfilDe(c.perfilId);
      if (perfil) { c.branding = copiaMarca(perfil.branding); c.perfilId = perfil.id; } // la copia nueva usa el perfil al día
      load(c, `Copia creada como ${c.numero}`);
      showTab('cotizacion');
    } else if (btn.dataset.act === 'del') {
      const quien = found?.cliente?.nombre || found?.alcance || '';
      const que = found && esCuenta(found) ? `la cuenta de cobro ${numeroVisible(found)}` : `la cotización ${num}`;
      if (!(await confirmar({ titulo: `¿Eliminar ${que}?`, mensaje: `${quien ? quien + ' · ' : ''}Total ${found ? formatCOP(valorDoc(found)) : '$0'}. Se borra de este navegador${driveInfo().conectado ? ' y del respaldo en Drive' : ''}; no se puede deshacer.`, aceptar: 'Eliminar', peligro: true }))) return;
      await animarSalida(btn.closest('.saved-row'));
      deleteSaved(num);
      anotarBorrada(num);
      renderSavedList();
      driveAuto(false);
    }
  });

  // Vista previa: zoom y modo celular
  const zoomBy = (d: number) => { zoomMode = Math.min(2, Math.max(0.2, Math.round((zoomK + d) * 10) / 10)); applyZoom(); };
  $('zoomIn').addEventListener('click', () => zoomBy(0.1));
  $('zoomOut').addEventListener('click', () => zoomBy(-0.1));
  $('zoomWidth').addEventListener('click', () => { zoomMode = 'width'; recordarZoom('width'); applyZoom(); });
  $('zoomPage').addEventListener('click', () => { zoomMode = 'page'; recordarZoom('page'); applyZoom(); $('previewScroll').scrollTop = 0; });
  // Ctrl + rueda sobre la vista previa = zoom
  $('previewScroll').addEventListener('wheel', (ev) => {
    if (!ev.ctrlKey) return;
    ev.preventDefault();
    zoomBy(ev.deltaY < 0 ? 0.1 : -0.1);
  }, { passive: false });
  new ResizeObserver(() => applyZoom()).observe($('previewScroll'));
  document.querySelectorAll<HTMLElement>('.mobile-switch [data-view]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view as 'edit' | 'preview')));

  // Cierra menús al hacer clic fuera
  document.addEventListener('click', (ev) => {
    document.querySelectorAll('.icon-picker-panel:not(.hidden)').forEach((p) => p.classList.add('hidden'));
    if (!(ev.target as HTMLElement).closest('.menu-wrap')) closeMenu();
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      closeMenu();
      if (!$('helpModal').hidden) closeHelp();
      for (const id of ['driveModal', 'iosModal']) if (!$(id).hidden) void cerrarModal($(id));
    }
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') { ev.preventDefault(); $('saveBtn').click(); }
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'p') { ev.preventDefault(); $('pdfBtn').click(); }
  });

  // Ayuda: centro de ayuda y guías por sección
  $('tourList').innerHTML = TOURS.map((t) => `<button type="button" data-tour="${t.id}" class="${t.id === 'completa' ? 'main' : ''}"><b>${t.nombre}</b><span>${t.descripcion}</span></button>`).join('');
  $('helpBtn').addEventListener('click', openHelp);
  $('helpClose').addEventListener('click', closeHelp);
  $('helpModal').addEventListener('click', (ev) => { if (ev.target === $('helpModal')) closeHelp(); });
  document.addEventListener('click', (ev) => {
    const id = (ev.target as HTMLElement).closest<HTMLElement>('[data-tour]')?.dataset.tour as TourId | undefined;
    if (!id) return;
    closeHelp();
    window.setTimeout(() => tour(id), 150);
  });

  initExtras();
  hydrateForm();
  updateSortButtons();
  showTab(lastTab);
  refresh();
  if (nuevaUrl === 'cuenta' && !esCuenta(state)) {
    // Si lo abierto está vacío se reemplaza sin preguntar; si no, se pregunta
    const vacio = !loadSaved().some((x) => x.numero === state.numero) && !state.cliente?.nombre && state.items.every((it) => !it.titulo?.trim());
    if (vacio) nuevoDocumento('cuenta');
    else confirmar({ titulo: '¿Empezar una cuenta de cobro?', mensaje: 'Tienes una cotización abierta sin guardar. Si empiezas la cuenta, lo que no hayas guardado se pierde.', aceptar: 'Empezar cuenta', cancelar: 'Seguir con la cotización', icono: 'doc' })
      .then((si) => { if (si) nuevoDocumento('cuenta'); });
  }
  showWelcomeIfNeeded();
  avisarVersion();
}

/** Cotización o cuenta de cobro nueva, con la marca del perfil activo. */
function nuevoDocumento(tipo: 'cotizacion' | 'cuenta') {
  const perfil = perfilDe(state.perfilId);
  const marca = perfil ? copiaMarca(perfil.branding) : (loadBranding() ?? state.branding);
  if (tipo === 'cuenta') {
    const c = nuevaCuenta();
    c.branding = marca;
    c.perfilId = perfil?.id;
    load(c, `Cuenta de cobro ${numeroVisible(c)} lista`);
    showTab('cobro');
    return;
  }
  // Una cotización nueva conserva el diseño y los términos de la anterior
  const keep = esCuenta(state) ? {} : { diseno: state.diseno, colores: coloresDe(state), terminos: state.terminos, tiempoEntrega: state.tiempoEntrega };
  const c = nuevaCotizacion(nextNumero());
  c.branding = marca;
  c.perfilId = perfil?.id;
  Object.assign(c, keep);
  aplicarEstilo(c, perfil);
  load(c, `Cotización ${c.numero} lista`);
  showTab('cotizacion');
}

function setView(view: 'edit' | 'preview') {
  (document.querySelector('.app') as HTMLElement).dataset.view = view;
  document.querySelectorAll<HTMLElement>('.mobile-switch [data-view]').forEach((x) => x.classList.toggle('active', x.dataset.view === view));
  applyZoom();
}

function tour(id: TourId) {
  startTour(id, { showTab, setView });
}

function openHelp() {
  abrirModal($('helpModal'));
}

function closeHelp() {
  void cerrarModal($('helpModal'));
  ($('helpVideo') as HTMLVideoElement).pause();
}

/** Después de actualizar, avisa a qué versión quedó y ofrece ver las novedades. */
function avisarVersion() {
  const KEY = 'cotizador:version';
  const v = __BUILD__.version;
  let antes: string | null = null;
  try { antes = localStorage.getItem(KEY); localStorage.setItem(KEY, v); } catch { return; }
  if (!antes || antes === v) return;
  window.setTimeout(() => toast(`Actualizado a la versión ${v}`, 'ok', {
    label: 'Novedades',
    run: () => { openHelp(); window.setTimeout(() => document.getElementById('novedades')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300); },
  }), 800);
}

function showWelcomeIfNeeded() {
  const KEY = 'cotizador:welcomed';
  try { if (localStorage.getItem(KEY) === 'true') return; } catch { return; }
  const overlay = $('welcomeModal');
  abrirModal(overlay);
  const close = () => cerrarModal(overlay);
  $('welcomeStart').addEventListener('click', () => { close(); window.setTimeout(() => tour('completa'), 250); });
  $('welcomeSkip').addEventListener('click', close);
  $('welcomeNever').addEventListener('click', () => { try { localStorage.setItem(KEY, 'true'); } catch { /* */ } close(); });
  overlay.addEventListener('click', (ev) => { if (ev.target === overlay) close(); });
  document.addEventListener('keydown', function onEsc(ev) {
    if (ev.key === 'Escape') { close(); document.removeEventListener('keydown', onEsc); }
  });
}
