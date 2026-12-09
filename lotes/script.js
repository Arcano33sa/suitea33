// Simple storage using localStorage
const STORAGE_KEY = "arcano33_lotes";
const ARCHIVE_KEY = "arcano33_lotes_archived"; // Histórico (Etapa 5)

let editingId = null;
let isSavingLote = false;
let editingCtx = null; // { id, metaRev, metaUpdatedAt, fingerprint }
let loteNormalizationPoolA33 = null; // Airbag: evita lecturas recursivas al normalizar contratos padre/hijo.

// Lectura dinámica de productos producibles (Catálogos → Lotes)
const A33_PRODUCTOS_DB_NAME = "a33-pos";
const A33_PRODUCTOS_STORE = "products";
const ENVASES_CATALOG_KEY = "a33_catalog_envases_v1";
const TAPAS_CATALOG_KEY = "a33_catalog_tapas_v1";
const CATALOG_DELETED_PRODUCTS_KEY = "a33_catalog_deleted_products_v1";

const HISTORICAL_LEGACY_PRESENTATIONS = [
  { legacyId: "pulso", field: "pulso", letra: "P", nombre: "Pulso 250 ml", capacidadMl: 250 },
  { legacyId: "media", field: "media", letra: "M", nombre: "Media 375 ml", capacidadMl: 375 },
  { legacyId: "djeba", field: "djeba", letra: "D", nombre: "Djeba 750 ml", capacidadMl: 750 },
  { legacyId: "litro", field: "litro", letra: "L", nombre: "Litro 1000 ml", capacidadMl: 1000 },
  { legacyId: "galon", field: "galon", letra: "G", nombre: "Galón 3720 ml", capacidadMl: 3720 },
];
const LEGACY_BY_ID = Object.fromEntries(HISTORICAL_LEGACY_PRESENTATIONS.map((p) => [p.legacyId, p]));
const LEGACY_BY_LETTER = Object.fromEntries(HISTORICAL_LEGACY_PRESENTATIONS.map((p) => [p.letra, p]));
const LEGACY_LETTERS = new Set(HISTORICAL_LEGACY_PRESENTATIONS.map((p) => p.letra));
const LEGACY_TOTAL_KEYS = HISTORICAL_LEGACY_PRESENTATIONS.map((p) => p.letra);

// Compat: se mantiene el nombre TOTAL_KEYS para no romper código viejo, pero la UI ya puede sumar claves dinámicas.
const TOTAL_KEYS = []; // Las claves operativas proceden del Catálogo actual.

const LOTES_POS_CONTRACT_SCHEMA = 1;
const LOTES_POS_CONTRACT_FIELDS = [
  'productId',
  'nombreSnapshot',
  'Letra',
  'cantidadProducida',
  'cantidadDisponible',
  'loteId',
  'loteCodigo',
  'fecha',
  'costoUnitario',
  'costoTotal',
];


let loteProductCatalog = {
  loaded: false,
  status: "loading",
  items: [],
  byLetter: new Map(),
  byProductId: new Map(),
  duplicateLetters: [],
  error: "",
};

function normalizeTextA33(value){
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function deletedCatalogProductKeyA33(value){
  return normalizeTextA33(value).replace(/\s+/g, '');
}

function readDeletedProductKeysForLotes(){
  try{
    const raw = window.localStorage ? localStorage.getItem(CATALOG_DELETED_PRODUCTS_KEY) : null;
    const arr = JSON.parse(raw || '[]');
    return new Set((Array.isArray(arr) ? arr : []).map(v => String(v || '').trim()).filter(Boolean));
  }catch(_){ return new Set(); }
}

function deletedProductKeyCandidatesForLotes(product){
  const p = product && typeof product === 'object' ? product : {};
  const candidates = [];
  const add = (value) => {
    const key = deletedCatalogProductKeyA33(value);
    if (key && !candidates.includes(key)) candidates.push(key);
  };
  add(p.name || p.nombre || p.nombreSnapshot || '');
  add(p.legacyName || '');
  const legacyId = String(p.legacyId || legacyIdFromProductName(p.name || p.nombre || p.nombreSnapshot || '') || '').trim();
  const legacy = legacyId ? LEGACY_BY_ID[legacyId] : null;
  if (legacy){
    add(legacy.nombre);
    if (legacyId === 'galon'){
      add('Galón 3750 ml');
      add('Galón 3750ml');
      add('Galón 3800 ml');
      add('Galón 3800ml');
    }
  }
  return candidates;
}

function catalogProductExactDeletedKeyCandidatesForLotes(product){
  const p = product && typeof product === 'object' ? product : {};
  const candidates = [];
  const add = (value) => {
    const key = deletedCatalogProductKeyA33(value);
    if (key && !candidates.includes(key)) candidates.push(key);
  };
  // Para productos reales de Catálogos solo se respeta el borrado del nombre exacto.
  // La Letra y la familia legacy (ej. Galón/G) no deben bloquear productos nuevos.
  add(p.name || p.nombre || p.nombreSnapshot || '');
  return candidates;
}

function isCatalogProductExactlyDeletedForLotes(product){
  const deleted = readDeletedProductKeysForLotes();
  if (!deleted.size) return false;
  return catalogProductExactDeletedKeyCandidatesForLotes(product).some(key => deleted.has(key));
}

function isProductDeletedForLotes(product){
  const deleted = readDeletedProductKeysForLotes();
  if (!deleted.size) return false;
  return deletedProductKeyCandidatesForLotes(product).some(key => deleted.has(key));
}

function isLegacyPresentationDeletedForLotes(legacy){
  return !!(legacy && isProductDeletedForLotes({
    name: legacy.nombre,
    nombre: legacy.nombre,
    legacyId: legacy.legacyId
  }));
}

function isLegacyLetterDeletedForLotes(letter){
  const legacy = LEGACY_BY_LETTER[normalizeProductLetter(letter)];
  return isLegacyPresentationDeletedForLotes(legacy);
}

function normalizeProductLetter(value){
  return String(value || '').trim().toUpperCase().replace(/\s+/g, '').slice(0, 4);
}

function boolFromCatalog(value, fallback){
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1;
  const raw = String(value ?? '').trim().toLowerCase();
  if (['true','1','si','sí','yes','y'].includes(raw)) return true;
  if (['false','0','no','n'].includes(raw)) return false;
  return !!fallback;
}

function productHasRecipe(product){
  const p = product && typeof product === 'object' ? product : {};
  if (Object.prototype.hasOwnProperty.call(p, 'receta')) return boolFromCatalog(p.receta, false);
  if (Object.prototype.hasOwnProperty.call(p, 'recipe')) return boolFromCatalog(p.recipe, false);
  if (Object.prototype.hasOwnProperty.call(p, 'hasRecipe')) return boolFromCatalog(p.hasRecipe, false);
  return false;
}

function productActive(product){
  const p = product && typeof product === 'object' ? product : {};
  if (Object.prototype.hasOwnProperty.call(p, 'active')) return boolFromCatalog(p.active, true);
  if (Object.prototype.hasOwnProperty.call(p, 'activo')) return boolFromCatalog(p.activo, true);
  if (Object.prototype.hasOwnProperty.call(p, 'isActive')) return boolFromCatalog(p.isActive, true);
  return true;
}

function productLetter(product){
  const p = product && typeof product === 'object' ? product : {};
  return normalizeProductLetter(p.letra ?? p.Letra ?? p.letter ?? p.productionLetter ?? '');
}

function productEnvaseId(product){
  const p = product && typeof product === 'object' ? product : {};
  return String(p.envaseId ?? p.bottleId ?? p.packagingEnvaseId ?? '').trim();
}

function productTapaId(product){
  const p = product && typeof product === 'object' ? product : {};
  return String(p.tapaId ?? p.capId ?? p.corkId ?? p.packagingTapaId ?? '').trim();
}

function productCost(product){
  const p = product && typeof product === 'object' ? product : {};
  const n = Number(p.unitCost ?? p.costoUnitario ?? p.costPerUnit ?? p.cost ?? p.costo ?? p.referenceCost ?? p.costoReferencial);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function legacyIdFromProductName(name){
  const n = normalizeTextA33(name);
  if (n.includes('pulso')) return 'pulso';
  if (n.includes('media')) return 'media';
  if (n.includes('djeba')) return 'djeba';
  if (n.includes('litro')) return 'litro';
  if (n.includes('galon') || n.includes('gal')) return 'galon';
  return '';
}

function readJSONLocalA33(key, fallback){
  try{
    if (window.A33Storage && typeof A33Storage.getJSON === 'function'){
      const v = A33Storage.getJSON(key, fallback, 'local');
      return v == null ? fallback : v;
    }
  }catch(_){ }
  try{
    const raw = window.localStorage ? localStorage.getItem(key) : null;
    if (raw == null) return fallback;
    const parsed = JSON.parse(raw);
    return parsed == null ? fallback : parsed;
  }catch(_){ return fallback; }
}

function normalizeCatalogArray(raw){
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object'){
    if (Array.isArray(raw.items)) return raw.items;
    if (Array.isArray(raw.list)) return raw.list;
    if (Array.isArray(raw.data)) return raw.data;
    if (Array.isArray(raw.rows)) return raw.rows;
  }
  return [];
}

function readEnvaseCatalog(){
  return normalizeCatalogArray(readJSONLocalA33(ENVASES_CATALOG_KEY, []));
}

function readTapaCatalog(){
  return normalizeCatalogArray(readJSONLocalA33(TAPAS_CATALOG_KEY, []));
}

function numberOrNull(value){
  const n = Number(String(value ?? '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function capacityFromName(name){
  const s = String(name || '').toLowerCase();
  const m = s.match(/(\d+(?:[\.,]\d+)?)\s*(ml|mililitros?|l|lt|litros?)/i);
  if (!m) return null;
  const n = numberOrNull(m[1]);
  if (!n) return null;
  const unit = String(m[2] || '').toLowerCase();
  return unit.startsWith('l') && n < 100 ? Math.round(n * 1000) : Math.round(n);
}

function capacityFromEnvase(envases, envaseId){
  const id = String(envaseId || '').trim();
  if (!id) return null;
  const row = (Array.isArray(envases) ? envases : []).find((x) => x && String(x.id || '').trim() === id);
  if (!row) return null;
  return numberOrNull(row.capacityMl ?? row.capacidadMl ?? row.capacity ?? row.ml ?? row.volumenMl);
}

function productCapacityMl(product, envases, legacyMeta){
  const p = product && typeof product === 'object' ? product : {};
  return numberOrNull(p.capacityMl ?? p.capacidadMl ?? p.capacity ?? p.capacidad ?? p.volumenMl ?? p.ml)
    || capacityFromEnvase(envases, productEnvaseId(p))
    || 0;
}

function productScoreForCatalog(item){
  if (!item) return 0;
  return (item.activo ? 8 : 0)
    + (item.receta ? 8 : 0)
    + (item.Letra ? 4 : 0)
    + (item.envaseId ? 2 : 0)
    + (item.tapaId ? 2 : 0)
    + (item.capacidadMl ? 1 : 0)
    + (item.costo != null ? 1 : 0);
}

function productToLoteCatalogItem(product, envases){
  const p = product && typeof product === 'object' ? product : {};
  const nombre = String(p.name || p.nombre || '').trim();
  const productId = window.A33Products && typeof A33Products.getProductId === 'function'
    ? String(A33Products.getProductId(p) || '').trim()
    : String(p.productId ?? p.id ?? p.productoId ?? '').trim();
  const letter = productLetter(p);
  if (!productId || !nombre || !productActive(p) || !productHasRecipe(p) || !letter) return null;
  if (isCatalogProductExactlyDeletedForLotes({ ...p, nombre })) return null;
  const envaseId = productEnvaseId(p);
  const tapaId = productTapaId(p);
  return {
    productId,
    nombre,
    nombreSnapshot: nombre,
    Letra: letter,
    letra: letter,
    receta: true,
    activo: true,
    envaseId,
    tapaId,
    capacidadMl: productCapacityMl(p, envases, null),
    costo: productCost(p),
    recipeSnapshot: (p.recipeSnapshot && typeof p.recipeSnapshot === 'object') ? { ...p.recipeSnapshot } : {},
    recetaSnapshot: (p.recipeSnapshot && typeof p.recipeSnapshot === 'object') ? { ...p.recipeSnapshot } : {},
    recetaConfigurada: !!p.recetaConfigurada,
    legacy: false,
    catalogSource: true,
    catalogProduct: p,
  };
}

async function readCatalogProductsForLotes(){
  if (!window.A33Products || typeof A33Products.getAll !== 'function') throw new Error('No está disponible el contrato central de Productos.');
  const rows = await A33Products.getAll();
  return Array.isArray(rows) ? rows : [];
}

function sortCatalogItemsForLotes(a,b){
  const capacity = (item) => {
    const p = item && typeof item === 'object' ? item : {};
    const snapshot = p.snapshotProduccion && typeof p.snapshotProduccion === 'object' ? p.snapshotProduccion : {};
    for (const value of [p.capacidadMl,p.capacityMl,p.volumenMl,p.volumeMl,snapshot.capacidadMl,snapshot.volumenMl]){
      const n = Number(value);
      if (Number.isFinite(n) && n > 0) return n;
    }
    return Infinity;
  };
  const ca = capacity(a), cb = capacity(b);
  if (ca !== cb) return ca < cb ? -1 : 1;
  const byName = String((a && a.nombre) || '').localeCompare(String((b && b.nombre) || ''), 'es-NI', { sensitivity:'base' });
  if (byName !== 0) return byName;
  return normalizeProductLetter(a && (a.Letra || a.letra)).localeCompare(normalizeProductLetter(b && (b.Letra || b.letra)), 'es-NI');
}

function isRealCatalogProductItemForLotes(item){
  const p = item && typeof item === 'object' ? item : {};
  if (p.catalogSource === true || p.source === 'catalog') return true;
  const productId = String(p.productId ?? p.productoId ?? p.id ?? '').trim();
  const legacyId = String(p.legacyId || '').trim();
  return !!(productId && (!legacyId || productId !== legacyId));
}

function catalogProductOverridesLegacyLetterForLotes(item){
  const letter = normalizeProductLetter(item && (item.Letra || item.letra));
  if (!letter || !LEGACY_LETTERS.has(letter)) return false;
  if (!isRealCatalogProductItemForLotes(item)) return false;
  if (item && (item.activo === false || item.receta === false)) return false;
  return true;
}

function shouldRenderDynamicProductInputForLotes(item){
  const letter = normalizeProductLetter(item && (item.Letra || item.letra));
  return !!(letter && isRealCatalogProductItemForLotes(item) && item.activo !== false && item.receta !== false);
}

function getLegacyFallbackCatalogItemsForLotes(){
  return [];
}

function setLoteProductCatalog(items, status, errorMessage){
  const source = Array.isArray(items) ? items.filter(Boolean) : [];
  const byProductId = new Map();
  const letterGroups = new Map();
  for (const raw of source){
    const productId = String(raw.productId || '').trim();
    const letter = normalizeProductLetter(raw.Letra || raw.letra);
    if (!productId || !letter || byProductId.has(productId)) continue;
    const item = { ...raw, productId, Letra:letter, letra:letter, legacy:false, catalogSource:true };
    byProductId.set(productId, item);
    if (!letterGroups.has(letter)) letterGroups.set(letter, []);
    letterGroups.get(letter).push(item);
  }
  const duplicateLetters = Array.from(letterGroups.entries())
    .filter(([, group]) => group.length > 1)
    .map(([letter, group]) => ({ letter, productIds:group.map((item) => item.productId), names:group.map((item) => item.nombre) }));
  const duplicateSet = new Set(duplicateLetters.map((row) => row.letter));
  const clean = Array.from(byProductId.values()).filter((item) => !duplicateSet.has(item.Letra)).sort(sortCatalogItemsForLotes);
  const byLetter = new Map(clean.map((item) => [item.Letra, item]));
  loteProductCatalog = {
    loaded:true,
    status:status || (clean.length ? 'catalog' : 'catalog-empty'),
    items:clean,
    byLetter,
    byProductId:new Map(clean.map((item) => [item.productId, item])),
    duplicateLetters,
    error:String(errorMessage || ''),
  };
}

async function refreshLoteProductCatalog(force){
  if (loteProductCatalog.loaded && !force) return loteProductCatalog;
  try{
    if (!window.A33Production || typeof A33Production.loadFabricableProducts !== 'function') throw new Error('No está disponible el contrato central de Producción.');
    const result = await A33Production.loadFabricableProducts();
    if (!result.ok) throw new Error((result.errors || []).join('\n') || 'No se pudieron leer Productos y Recetas.');
    const envases = readEnvaseCatalog();
    const items = result.items.map((p) => productToLoteCatalogItem(p, envases)).filter(Boolean);
    setLoteProductCatalog(items, items.length ? 'catalog' : 'catalog-empty', '');
  }catch(e){
    console.error('Error controlado al leer Productos para Lotes:', e);
    setLoteProductCatalog([], 'error', 'No se pudieron leer los productos de Catálogos. No se mostraron productos ficticios.');
  }
  updateLoteProductCatalogUI();
  return loteProductCatalog;
}

function getCatalogProductByLetter(letter){
  const key = normalizeProductLetter(letter);
  return (key && loteProductCatalog.byLetter && loteProductCatalog.byLetter.get(key)) || null;
}

function getCatalogProductById(id){
  const key = String(id ?? '').trim();
  return (key && loteProductCatalog.byProductId && loteProductCatalog.byProductId.get(key)) || null;
}

function hasRealCatalogProductForLetterInLotes(letter){
  const product = getCatalogProductByLetter(letter);
  return !!(product && product.activo !== false && product.receta !== false && isRealCatalogProductItemForLotes(product));
}

function getLoteDisplayKeys(){
  return (loteProductCatalog.items || [])
    .map((item) => normalizeProductLetter(item.Letra || item.letra))
    .filter((key, index, arr) => key && arr.indexOf(key) === index);
}

function isPlainObjectA33(value){
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeQtyValue(value){
  const n = Number(String(value ?? '0').replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function getRawProducedItemsFromLote(lote){
  if (!isPlainObjectA33(lote)) return [];
  const candidates = [
    lote.productosProducidos,
    lote.productosDinamicos,
    lote.productos,
    lote.itemsProducidos,
  ];
  for (const raw of candidates){
    if (Array.isArray(raw)) return raw;
  }
  return [];
}

function addProducedItemToMap(map, item, cantidadValue, source){
  if (!map || !item) return;
  const letter = normalizeProductLetter(item.Letra || item.letra || item.letter);
  if (!letter) return;
  const cantidad = normalizeQtyValue(cantidadValue ?? item.cantidad ?? item.unidades ?? item.qty ?? item.quantity ?? 0);
  if (!(cantidad > 0)) return;

  // productId es la identidad. La Letra solo sirve para código/resumen y nunca
  // reconstruye un producto histórico contra el catálogo actual.
  const rawProductId = String(item.productId ?? item.productoId ?? item.id ?? '').trim();
  const catalog = rawProductId ? (getCatalogProductById(rawProductId) || {}) : {};
  const legacy = (!rawProductId || item.legacy === true || String(rawProductId).startsWith('legacy:')) ? (LEGACY_BY_LETTER[letter] || null) : null;
  const mapKey = rawProductId || (legacy ? ('legacy:' + legacy.legacyId) : ('snapshot:' + letter));

  const prev = map.get(mapKey) || {
    productId: rawProductId || (legacy ? ('legacy:' + legacy.legacyId) : ''),
    nombre: String(item.nombreSnapshot || item.nombre || item.name || catalog.nombre || (legacy ? legacy.nombre : letter)).trim(),
    Letra: letter,
    letra: letter,
    receta: item.receta !== false,
    activo: item.activo !== false,
    envaseId: String(item.envaseId || catalog.envaseId || '').trim(),
    tapaId: String(item.tapaId || catalog.tapaId || '').trim(),
    capacidadMl: Number(item.capacidadMl ?? item.volumenMl ?? catalog.capacidadMl ?? (legacy ? legacy.capacidadMl : 0)) || 0,
    costo: item.costoUnitario ?? item.costoReferencial ?? catalog.costo ?? null,
    cantidad: 0,
    legacy: !!(item.legacy || (legacy && (source === 'legacy' || item.legacy !== false))),
    fuenteLectura: source || 'dynamic',
  };

  prev.cantidad += cantidad;
  if (!prev.productId) prev.productId = String(catalog.productId || (legacy ? legacy.legacyId : '') || '').trim();
  if (!prev.nombre || prev.nombre === letter) prev.nombre = String(catalog.nombre || (legacy ? legacy.nombre : letter)).trim();
  if (!prev.envaseId && catalog.envaseId) prev.envaseId = String(catalog.envaseId).trim();
  if (!prev.tapaId && catalog.tapaId) prev.tapaId = String(catalog.tapaId).trim();
  if (!prev.capacidadMl) prev.capacidadMl = Number(catalog.capacidadMl ?? (legacy ? legacy.capacidadMl : 0)) || 0;
  if (legacy){
    prev.legacy = true;
    prev.legacyId = legacy.legacyId;
    prev.legacyField = legacy.field;
  }
  map.set(mapKey, prev);
}

function addMissingLegacyFieldsToMap(map, lote){
  if (!map || !isPlainObjectA33(lote)) return;
  for (const legacy of HISTORICAL_LEGACY_PRESENTATIONS){
    // Si la estructura dinámica ya contiene el snapshot histórico equivalente, no se duplica.
    if (Array.from(map.values()).some((item) => item && item.legacy === true && normalizeProductLetter(item.Letra || item.letra) === legacy.letra)) continue;
    const qty = normalizeQtyValue(lote[legacy.field]);
    if (!(qty > 0)) continue;
    addProducedItemToMap(map, {
      productId: 'legacy:' + legacy.legacyId,
      nombre: legacy.nombre,
      nombreSnapshot: legacy.nombre,
      Letra: legacy.letra,
      letra: legacy.letra,
      envaseId: '',
      tapaId: '',
      capacidadMl: legacy.capacidadMl,
      legacy: true,
      legacyId: legacy.legacyId,
      legacyField: legacy.field,
    }, qty, 'legacy-historico');
  }
}

// E2: lectura de un lote con varias asignaciones. No migra ni guarda datos.
function getLoteAssignmentsView(lote){
  if (lote?.posAssignments == null) return null;
  try{
    if (!window.A33LotAssignments) throw new Error('No se pudo cargar el cálculo de asignaciones.');
    const created = Array.isArray(lote.posAssignmentProduction) ? lote.posAssignmentProduction.map(row=>({...row,cantidad:row.qty,letra:row.Letra})) : getLoteCreatedItems(lote);
    const result = window.A33LotAssignments.balance(lote, created.map(item => ({productId:item.productId, qty:item.cantidad})));
    const metadata = new Map(created.map(item => [String(item.productId), item]));
    for (const event of result.events){
      for (const row of (lote.eventUsage?.[event.eventId]?.availabilityProducts || [])){
        const key = String(row.productId || '').trim();
        if (key && !metadata.has(key)) metadata.set(key, row);
      }
    }
    const products = result.products.map(row => {
      const meta = metadata.get(row.productId) || getCatalogProductById(row.productId) || {};
      const letter = normalizeProductLetter(meta.Letra || meta.letra || meta.letter);
      if (!letter) throw new Error('Hay productos pendientes de identificar.');
      return {...meta, ...row, Letra:letter, letra:letter,
        nombreSnapshot:meta.nombreSnapshot || meta.nombre || row.productId,
        cantidad:row.remaining, cantidadProducida:row.produced,
        cantidadDisponible:row.remaining, cantidadDisponibleExiste:!result.snapshotPending};
    });
    return {...result, products, pending:result.snapshotPending, error:''};
  }catch(error){
    return {products:[], events:[], pending:true, error:error.message};
  }
}

function loteAssignmentEventNames(lote){
  if (lote?.posAssignments == null) return String(lote?.assignedEventName || '').trim();
  const entries = Array.isArray(lote.posAssignments.entries) ? lote.posAssignments.entries : [];
  const names = new Map();
  for (const entry of entries){
    if (entry && !entry.reversed && entry.eventId != null) names.set(String(entry.eventId), String(entry.eventName || ('Evento #' + entry.eventId)));
  }
  return Array.from(names.values()).join(' · ');
}

function formatAssignmentQuantities(lote, quantities){
  const view = getLoteAssignmentsView(lote);
  const labels = new Map((view?.products || []).map(row => [row.productId, row.letra]));
  return Object.entries(quantities).map(([key, value]) => `${value}${labels.get(key) || ' [' + key + ']'}`).join(' · ') || '0';
}

function appendLoteAssignmentChips(line, lote){
  const view = getLoteAssignmentsView(lote);
  if (!view) return;
  const chip = (text, title) => {
    const node = document.createElement('span');
    node.className = 'chip chip--event';
    node.textContent = text;
    node.title = title || text;
    line.appendChild(node);
  };
  for (const event of view.events){
    chip('Evento: ' + (event.eventName || '#' + event.eventId),
      'Cargado: ' + formatAssignmentQuantities(lote,event.assigned) + ' · Restante: ' + (event.snapshotPending ? 'pendiente' : formatAssignmentQuantities(lote,event.remaining)));
  }
  chip('Sin asignar: ' + (view.error ? 'pendiente' : formatAssignmentQuantities(lote, Object.fromEntries(view.products.map(row => [row.productId,row.unassigned])))));
  if (view.pending) chip('Saldo pendiente', view.error || 'Falta sincronizar el consumo de los eventos.');
}

function appendLoteAssignmentDetail(lines, lote){
  const view = getLoteAssignmentsView(lote);
  if (!view) return;
  lines.push('');
  lines.push('Distribución del lote:');
  if (view.error){ lines.push('  Saldo pendiente: ' + view.error); return; }
  lines.push('  Sin asignar: ' + formatAssignmentQuantities(lote,Object.fromEntries(view.products.map(row => [row.productId,row.unassigned]))));
  for (const event of view.events){
    lines.push('  ' + (event.eventName || 'Evento #' + event.eventId));
    lines.push('    Cargado: ' + formatAssignmentQuantities(lote,event.assigned));
    lines.push('    Restante sin vender: ' + (event.snapshotPending ? 'pendiente de sincronizar' : formatAssignmentQuantities(lote,event.remaining)));
  }
  lines.push('  Cantidades restantes sin vender: ' + (view.pending ? 'pendiente de sincronizar' : formatAssignmentQuantities(lote,Object.fromEntries(view.products.map(row => [row.productId,row.remaining])))));
}

function getCanonicalRemainingByKey(lote){
  const info = getSnapshotRemainingInfo(lote);
  return info && info.hasLetter ? { ...info.remainingByLetter } : null;
}

function getCanonicalLoteItems(lote, options){
  const opts = options && typeof options === 'object' ? options : {};
  const useRemaining = opts.useRemaining === true;
  if (useRemaining && lote?.posAssignments != null){
    const view = getLoteAssignmentsView(lote);
    return view.pending ? [] : view.products.map(item => ({...item, cantidad:item.remaining}));
  }
  const map = new Map();

  // 1) Estructura dinámica válida, si existe.
  const produced = getRawProducedItemsFromLote(lote);
  for (const item of produced){
    addProducedItemToMap(map, item, item?.cantidad ?? item?.unidades ?? item?.qty ?? item?.quantity, 'dynamic');
  }

  // 2) Campos legacy solo cuando esa letra no vino ya en dinámico. Así se permite mixto sin duplicar.
  addMissingLegacyFieldsToMap(map, lote);

  // 3) Remanente por evento: snapshot de consumo manda solo para visualización de restantes.
  if (useRemaining){
    const rbk = getCanonicalRemainingByKey(lote);
    if (rbk){
      Object.keys(rbk).forEach((k) => {
        const letter = normalizeProductLetter(k);
        if (!letter) return;
        const n = normalizeQtyValue(rbk[k]);
        const existingEntry = Array.from(map.entries()).find(([, item]) => normalizeProductLetter(item && (item.Letra || item.letra)) === letter);
        const current = getCatalogProductByLetter(letter);
        const historical = LEGACY_BY_LETTER[letter] || null;
        const base = existingEntry ? existingEntry[1] : {
          Letra: letter,
          letra: letter,
          cantidad: 0,
          nombre: (current && current.nombre) || (historical && historical.nombre) || letter,
          productId: (current && current.productId) || (historical ? ('legacy:' + historical.legacyId) : ('snapshot:' + letter)),
          legacy: !current && !!historical,
          fuenteLectura: 'remaining',
        };
        base.cantidad = n;
        map.set(existingEntry ? existingEntry[0] : base.productId, base);
      });
    }
  }

  return Array.from(map.values()).sort((a,b) => sortCatalogItemsForLotes(a,b));
}

function getLoteProducedItems(lote, options){
  const opts = options && typeof options === 'object' ? options : {};
  return getCanonicalLoteItems(lote, { useRemaining: opts.useRemaining !== false });
}

function isLoteChildA33(lote){
  return !!(lote && (String(lote.parentLotId || '').trim() || String(lote.loteType || '').trim().toUpperCase() === 'SOBRANTE'));
}

function getLoteTransferProductsA33(lote){
  if (!isPlainObjectA33(lote)) return [];
  const candidates = [
    lote.transferenciaLote && lote.transferenciaLote.productos,
    lote.productosTransferidos,
    lote.transferenciaProductos,
  ];
  for (const raw of candidates){
    if (Array.isArray(raw) && raw.length) return raw;
  }
  return [];
}

function getLoteCreatedItems(lote){
  // Un lote hijo controla únicamente lo que recibió. Nunca debe heredar como
  // existencia propia todo el snapshot dinámico del padre.
  if (isLoteChildA33(lote)){
    const transfer = getLoteTransferProductsA33(lote);
    if (transfer.length){
      const map = new Map();
      for (const item of transfer){
        addProducedItemToMap(map, item, item?.cantidad ?? item?.unidades ?? item?.qty ?? item?.quantity, 'transferencia-padre-hijo');
      }
      if (map.size) return Array.from(map.values()).sort((a,b) => sortCatalogItemsForLotes(a,b));
    }

    // Compatibilidad con hijos históricos creados antes del contrato de
    // transferencia: solo se leen las cantidades legacy guardadas en el hijo.
    const legacyMap = new Map();
    addMissingLegacyFieldsToMap(legacyMap, lote);
    if (legacyMap.size) return Array.from(legacyMap.values()).sort((a,b) => sortCatalogItemsForLotes(a,b));
  }
  return getCanonicalLoteItems(lote, { useRemaining: false });
}

function getLoteCreatedQuantitiesByLetter(lote){
  const out = {};
  for (const item of getLoteCreatedItems(lote)){
    const letter = normalizeProductLetter(item.Letra || item.letra);
    if (!letter) continue;
    const n = normalizeQtyValue(item.cantidad ?? item.unidades ?? 0);
    if (n > 0) out[letter] = (out[letter] || 0) + n;
  }
  return out;
}

function getLoteQuantitiesByLetter(lote){
  const out = {};
  for (const item of getLoteProducedItems(lote, { useRemaining:true })){
    const letter = normalizeProductLetter(item.Letra || item.letra);
    if (!letter) continue;
    const n = Number(item.cantidad);
    out[letter] = (out[letter] || 0) + (Number.isFinite(n) && n >= 0 ? n : 0);
  }
  return out;
}

function computeRemainingTotals(visibleLotes){
  const totals = {};
  getLoteDisplayKeys().forEach((k) => { totals[k] = 0; });
  if (!Array.isArray(visibleLotes) || !visibleLotes.length) return totals;

  for (const lote of visibleLotes){
    // El resumen comparte la disponibilidad de las tarjetas: respeta cierres,
    // ventas y transferencias, sin volver a sumar cantidades históricas.
    for (const item of getLoteAvailabilityIndicatorItems(lote, true)){
      const key = normalizeProductLetter(item.letra || item.Letra);
      if (!key) continue;
      if (totals[key] == null) totals[key] = 0;
      totals[key] += normalizeQtyValue(item.cantidadDisponible);
    }
  }
  if (visibleLotes.some(lote => lote?.posAssignments != null && getLoteAssignmentsView(lote).pending)){
    for (const lote of visibleLotes){
      for (const row of getLoteCreatedItems(lote)) totals[row.letra] = null;
    }
    Object.keys(totals).forEach(key => { totals[key] = null; });
  }
  return totals;
}

function createTotalChip(key, value, title){
  const chip = document.createElement('div');
  chip.className = 'totals-chip';
  chip.setAttribute('aria-label', title || ('Total ' + key));

  const k = document.createElement('div');
  k.className = 'totals-chip-key';
  k.textContent = key;

  const v = document.createElement('div');
  v.className = 'totals-chip-val';
  v.dataset.totalKey = key;
  const n = Number(value);
  const num = Number.isFinite(n) ? n : 0;
  v.textContent = value === null ? "Pendiente" : String(num);
  v.classList.toggle('is-zero', value !== null && num === 0);

  chip.appendChild(k);
  chip.appendChild(v);
  return chip;
}

function updateTotalsBarUI(totals){
  const bar = $("totals-bar");
  if (!bar) return;
  const chips = bar.querySelector('.totals-chips');
  if (!chips) return;
  const data = totals && typeof totals === 'object' ? totals : {};
  const keys = getLoteDisplayKeys();
  Object.keys(data).forEach((k) => { if (!keys.includes(normalizeProductLetter(k))) keys.push(normalizeProductLetter(k)); });

  chips.innerHTML = '';
  keys.forEach((k) => {
    if (!k) return;
    const product = getCatalogProductByLetter(k);
    const title = product ? `${product.nombre || k} · Letra ${k}` : `Letra ${k}`;
    chips.appendChild(createTotalChip(k, data[k] === null ? null : (data[k] || 0), title));
  });
}

function loteHasLetterQuantity(lote, letter){
  const key = normalizeProductLetter(letter);
  if (!key || !lote) return false;
  const created = getLoteCreatedQuantitiesByLetter(lote);
  if (normalizeQtyValue(created[key]) > 0) return true;
  const remaining = getLoteQuantitiesByLetter(lote);
  return normalizeQtyValue(remaining[key]) > 0;
}

function shouldShowLegacyLetterForRows(letter, lotes){
  const legacy = LEGACY_BY_LETTER[normalizeProductLetter(letter)];
  if (!legacy) return false;
  return (Array.isArray(lotes) ? lotes : []).some((lote) => {
    if (!lote || !Object.prototype.hasOwnProperty.call(lote, legacy.field)) return false;
    return normalizeQtyValue(lote[legacy.field]) > 0;
  });
}

function updateLegacyProductFieldsUI(){
  for (const historical of HISTORICAL_LEGACY_PRESENTATIONS){
    const input = $(historical.field);
    if (!input) continue;
    input.value = '';
    input.disabled = true;
    const field = input.closest ? input.closest('.field') : null;
    if (field){ field.style.display = 'none'; field.setAttribute('aria-hidden','true'); }
  }
}

function updateLegacyTableColumnVisibility(visibleLotes){
  const table = $('lotes-table');
  if (!table) return;
  const columnIndexes = { P:3, M:4, D:5, L:6, G:7 };
  Object.keys(columnIndexes).forEach((letter) => {
    const visible = shouldShowLegacyLetterForRows(letter, visibleLotes);
    const idx = columnIndexes[letter];
    Array.from(table.querySelectorAll('tr')).forEach((row) => {
      const cell = row.children && row.children[idx] ? row.children[idx] : null;
      if (cell) cell.style.display = visible ? '' : 'none';
    });
  });
}

function legacyLettersForLoteCard(lote){
  return LEGACY_TOTAL_KEYS.filter((letter) => {
    const legacy = LEGACY_BY_LETTER[letter];
    return !!(legacy && lote && Object.prototype.hasOwnProperty.call(lote, legacy.field) && normalizeQtyValue(lote[legacy.field]) > 0);
  });
}

function updateLoteProductCatalogUI(){
  const bar = $('lote-products-catalog-bar');
  const chips = $('lote-products-catalog-chips');
  const status = $('lote-products-catalog-status');
  if (!bar || !chips || !status) return;
  updateLegacyProductFieldsUI();
  chips.innerHTML = '';
  const items = loteProductCatalog.items || [];
  if (!items.length){
    const duplicateText = loteProductCatalog.duplicateLetters && loteProductCatalog.duplicateLetters.length
      ? ' Corrige Letras repetidas: ' + loteProductCatalog.duplicateLetters.map((row) => row.letter).join(', ') + '.'
      : '';
    status.textContent = loteProductCatalog.error || ('Sin productos activos con Receta y Letra disponibles para Lotes.' + duplicateText);
    bar.classList.add('is-warn');
    renderDynamicProductInputs(null);
    updateTotalsBarUI({});
    return;
  }
  bar.classList.remove('is-warn');
  for (const item of items){
    const chip = document.createElement('span');
    chip.className = 'catalog-product-chip';
    chip.textContent = `${item.Letra} · ${item.nombre}`;
    chip.title = `Producto: ${item.nombre} · productId: ${item.productId}`;
    chips.appendChild(chip);
  }
  status.textContent = `${items.length} producto(s) fabricable(s) leídos desde Catálogos → Productos.`;
  const currentLote = editingId ? loadLotes().find((l) => String(l?.id) === String(editingId)) : null;
  renderDynamicProductInputs(currentLote || null);
}

function formatDynamicProductSummary(lote, includeLegacy){
  return formatLoteProductSummary(lote, { includeLegacy: !!includeLegacy, useRemaining: true });
}

function getTransferredToChildrenA33(lote){
  const byProductId = {};
  const byLetter = {};
  const addRows = (rows) => {
    for (const row of (Array.isArray(rows) ? rows : [])){
      const qty = normalizeQtyValue(row?.cantidad ?? row?.unidades ?? row?.qty ?? row?.quantity ?? 0);
      if (!(qty > 0)) continue;
      const pid = normalizeProductIdForPOS(row?.productId ?? row?.productoId ?? row?.id);
      const letter = normalizeProductLetter(row?.Letra || row?.letra || row?.letter);
      if (pid) byProductId[pid] = (byProductId[pid] || 0) + qty;
      if (letter) byLetter[letter] = (byLetter[letter] || 0) + qty;
    }
  };

  const outgoing = Array.isArray(lote?.transferenciasHijos) ? lote.transferenciasHijos : [];
  const summarized = Array.isArray(lote?.transferenciaHijo?.productos) && lote.transferenciaHijo.productos.length;
  if (outgoing.length){
    for (const transfer of outgoing) addRows(transfer?.productos);
  } else if (summarized){
    addRows(lote.transferenciaHijo.productos);
  } else {
    // Compatibilidad con múltiples hijos o registros históricos sin resumen en el padre.
    const parentId = String(lote?.id || '').trim();
    const pool = Array.isArray(listView?.allSorted) && listView.allSorted.length
      ? listView.allSorted
      : (Array.isArray(loteNormalizationPoolA33) ? loteNormalizationPoolA33 : []);
    if (parentId){
      for (const child of pool){
        if (!child) continue;
        const origins = child.transferenciaLote?.origenes;
        if (Array.isArray(origins)){
          for (const origin of origins){
            if (String(origin?.parentLotId || '').trim() === parentId) addRows(origin.productos);
          }
        } else if (String(child.parentLotId || '').trim() === parentId){
          addRows(getLoteTransferProductsA33(child));
        }
      }
    }
  }
  return { byProductId, byLetter };
}

function getLoteAvailabilityIndicatorItems(lote, includeLegacy){
  if (lote?.posAssignments != null){
    const view = getLoteAssignmentsView(lote);
    return view.products.filter(item => includeLegacy || item.legacy !== true);
  }
  const status = effectiveLoteStatus(lote);
  const remaining = getSnapshotRemainingInfo(lote);
  const baseItems = getLoteCreatedItems(lote).filter((item) => {
    const letter = normalizeProductLetter(item.Letra || item.letra);
    const produced = normalizeQtyValue(item.cantidad ?? item.unidades ?? item.qty ?? item.quantity ?? 0);
    if (!letter || !(produced > 0)) return false;
    return includeLegacy ? true : item.legacy !== true;
  });

  const merged = new Map();
  const itemKey = (item) => {
    const pid = normalizeProductIdForPOS(item?.productId ?? item?.productoId ?? item?.id);
    const letter = normalizeProductLetter(item?.Letra || item?.letra || item?.letter);
    return pid ? `PID:${pid}` : `LET:${letter}`;
  };
  for (const item of baseItems) merged.set(itemKey(item), { ...item });

  // Reempaque puede crear una presentación distinta dentro del mismo lote.
  // Esa presentación debe aparecer con su propia base/disponible aunque no
  // existiera en el lote producido originalmente.
  for (const row of (remaining.availabilityProducts || [])){
    const letter = normalizeProductLetter(row.Letra || row.letra || row.letter);
    const pid = normalizeProductIdForPOS(row.productId ?? row.productoId ?? row.id);
    const produced = normalizeQtyValue(row.cantidadBase ?? row.cantidadProducida ?? row.loaded ?? row.cantidadDisponible ?? 0);
    if (!letter || !(produced > 0)) continue;
    const key = pid ? `PID:${pid}` : `LET:${letter}`;
    if (!merged.has(key)){
      merged.set(key, {
        productId: pid,
        nombre: String(row.nombreSnapshot || row.nombre || row.name || letter).trim(),
        nombreSnapshot: String(row.nombreSnapshot || row.nombre || row.name || letter).trim(),
        Letra: letter,
        letra: letter,
        cantidad: produced,
        legacy: false,
        fuenteLectura: 'eventUsage.availabilityProducts',
      });
    }
  }

  const transfer = getTransferredToChildrenA33(lote);
  const transferAlreadyApplied = !!remaining.snapshot?.transferenciaHijoAplicada;

  return Array.from(merged.values()).map((item) => {
    const letter = normalizeProductLetter(item.Letra || item.letra);
    const productId = normalizeProductIdForPOS(item.productId ?? item.productoId ?? item.id);
    const produced = normalizeQtyValue(item.cantidad ?? item.unidades ?? item.qty ?? item.quantity ?? 0);
    let available = produced;
    let hasExact = false;

    if (remaining.hasProduct && productId && hasOwnA33(remaining.remainingByProductId, productId)){
      available = normalizeQtyValue(remaining.remainingByProductId[productId]);
      hasExact = true;
    } else if (remaining.hasLetter && hasOwnA33(remaining.remainingByLetter, letter)){
      available = normalizeQtyValue(remaining.remainingByLetter[letter]);
      hasExact = true;
    } else if (remaining.hasSnapshot && status === 'EN_EVENTO'){
      // Snapshot activo + producto ausente = fue consumido o redistribuido por completo.
      available = 0;
    }

    if (status === 'CERRADO') available = 0;
    else if (status === 'DISPONIBLE' && !remaining.hasSnapshot) available = produced;

    // Airbag para padres históricos que no guardaron el descuento en snapshot.
    if (!transferAlreadyApplied && status !== 'CERRADO'){
      const moved = productId && hasOwnA33(transfer.byProductId, productId)
        ? transfer.byProductId[productId]
        : (transfer.byLetter[letter] || 0);
      if (moved > 0) available -= moved;
    }

    available = Math.min(produced, Math.max(0, normalizeQtyValue(available)));
    return {
      ...item,
      productId,
      letra: letter,
      cantidadProducida: produced,
      cantidadDisponible: available,
      cantidadDisponibleExiste: hasExact || status === 'DISPONIBLE' || status === 'CERRADO' || remaining.hasSnapshot,
    };
  }).filter((item) => includeLegacy ? true : item.legacy !== true)
    .sort((a,b) => sortCatalogItemsForLotes(a,b));
}

function appendDynamicProductChips(parent, lote, includeLegacy){
  if (!parent) return;
  if (lote?.posAssignments != null && getLoteAssignmentsView(lote).pending) return;
  const items = getLoteAvailabilityIndicatorItems(lote, includeLegacy);
  for (const item of items){
    const letter = item.letra;
    const available = item.cantidadDisponible;
    const produced = item.cantidadProducida;
    const chip = document.createElement('span');
    chip.className = 'chip chip--product-dynamic' + (available === 0 ? ' is-sold-out' : '');
    chip.textContent = lote.posAssignments != null ? `${letter}: ${formatQtyForDisplay(available)} restantes` : `${letter}: ${formatQtyForDisplay(available)}/${formatQtyForDisplay(produced)}`;
    chip.title = lote.posAssignments != null ? `${String(item.nombre || letter)} · Restante sin vender: ${formatQtyForDisplay(available)}` : `${String(item.nombre || letter)} · Disponible ${formatQtyForDisplay(available)} de ${formatQtyForDisplay(produced)}`;
    chip.setAttribute('aria-label', chip.title);
    parent.appendChild(chip);
  }
}


function formatQtyForDisplay(value){
  const n = Number(value);
  if (!Number.isFinite(n)) return '0';
  return String(n % 1 === 0 ? Math.trunc(n) : n);
}

function hasOwnA33(obj, key){
  return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
}

function displayQtyFromMap(map, letter, fallback){
  const key = normalizeProductLetter(letter);
  if (hasOwnA33(map, key)) return formatQtyForDisplay(map[key]);
  return String(fallback ?? '');
}

function formatLoteProductSummary(lote, options){
  const opts = options && typeof options === 'object' ? options : {};
  const includeLegacy = opts.includeLegacy !== false;
  const useRemaining = opts.useRemaining === true;
  const items = getCanonicalLoteItems(lote, { useRemaining }).filter((item) => {
    const letter = normalizeProductLetter(item.Letra || item.letra);
    if (!letter) return false;
    if (!includeLegacy && item.legacy === true) return false;
    const n = Number(item.cantidad);
    return Number.isFinite(n) && n > 0;
  });
  return items.map((item) => `${normalizeProductLetter(item.Letra || item.letra)}: ${formatQtyForDisplay(item.cantidad)}`).join(' · ');
}

function parseLoteQuantityInput(value, label){
  const raw = String(value ?? '').trim();
  if (!raw) return { ok: true, value: 0, empty: true };
  const normalized = raw.replace(',', '.');
  const n = Number(normalized);
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)){
    return { ok: false, value: 0, message: `Cantidad inválida en ${label || 'producto'}. Usa un número entero mayor o igual a 0.` };
  }
  return { ok: true, value: n, empty: false };
}

function getLegacyFieldByLetter(letter){
  const legacy = LEGACY_BY_LETTER[normalizeProductLetter(letter)];
  return legacy ? legacy.field : '';
}

function getProductSnapshotForLote(product, cantidad, fechaIso, codigoLote, source){
  const p = product && typeof product === 'object' ? product : {};
  const productId = String(p.productId ?? p.productoId ?? p.id ?? '').trim();
  const letter = normalizeProductLetter(p.Letra || p.letra || p.letter);
  const qty = Number(cantidad);
  if (!productId || !letter || !Number.isFinite(qty) || qty <= 0) return null;
  const nombre = String(p.nombre || p.nombreSnapshot || p.name || productId).trim();
  const item = {
    productId,
    nombre,
    nombreSnapshot:nombre,
    Letra:letter,
    letra:letter,
    cantidad:qty,
    unidades:qty,
    fecha:fechaIso || '',
    codigo:codigoLote || '',
    lote:codigoLote || '',
    batchCode:codigoLote || '',
    origenProduccion:source || 'lotes-manual',
    envaseId:String(p.envaseId || '').trim(),
    tapaId:String(p.tapaId || '').trim(),
    recipeSnapshot:(p.recipeSnapshot && typeof p.recipeSnapshot === 'object') ? { ...p.recipeSnapshot } : {},
    recetaSnapshot:(p.recipeSnapshot && typeof p.recipeSnapshot === 'object') ? { ...p.recipeSnapshot } : {},
    legacy:false,
  };
  if (p.capacidadMl != null) item.capacidadMl = Number(p.capacidadMl) || 0;
  const costoUnitario = Number(p.costoUnitario ?? p.costoReferencial ?? p.costo ?? p.cost ?? NaN);
  if (Number.isFinite(costoUnitario) && costoUnitario >= 0){ item.costoUnitario=costoUnitario; item.costoTotal=+(costoUnitario*qty).toFixed(4); }
  return item;
}

function normalizeDynamicLoteItems(rawItems){
  const out = [];
  const source = Array.isArray(rawItems) ? rawItems : [];
  for (const raw of source){
    if (!raw || typeof raw !== 'object') continue;
    const letter = normalizeProductLetter(raw.Letra || raw.letra || raw.letter);
    const qty = Number(raw.cantidad ?? raw.unidades ?? raw.qty ?? 0);
    if (!letter || !Number.isFinite(qty) || qty <= 0) continue;
    const rawProductId = String(raw.productId ?? raw.productoId ?? raw.id ?? '').trim();
    const catalog = rawProductId ? (getCatalogProductById(rawProductId) || {}) : {};
    const legacy = (!rawProductId || raw.legacy === true || rawProductId.startsWith('legacy:')) ? (LEGACY_BY_LETTER[letter] || null) : null;
    const productId = rawProductId || (legacy ? ('legacy:' + legacy.legacyId) : '');
    if (!productId) continue;
    const nombre = String(raw.nombreSnapshot || raw.nombre || raw.name || catalog.nombre || (legacy ? legacy.nombre : letter)).trim();
    const item = {
      ...raw,
      productId: productId || letter,
      nombre,
      nombreSnapshot: nombre,
      Letra: letter,
      letra: letter,
      cantidad: qty,
      unidades: qty,
      envaseId: String(raw.envaseId || catalog.envaseId || '').trim(),
      tapaId: String(raw.tapaId || catalog.tapaId || '').trim(),
    };
    if (legacy){
      item.legacy = raw.legacy !== false;
      item.legacyId = raw.legacyId || legacy.legacyId;
      item.legacyField = raw.legacyField || legacy.field;
    }
    const costoUnitario = Number(raw.costoUnitario ?? raw.costoReferencial ?? raw.costo ?? catalog.costo ?? NaN);
    if (Number.isFinite(costoUnitario) && costoUnitario >= 0){
      item.costoUnitario = costoUnitario;
      if (item.costoTotal == null) item.costoTotal = +(costoUnitario * qty).toFixed(4);
    }
    out.push(item);
  }
  return out.sort((a,b) => sortCatalogItemsForLotes(a,b));
}

function getProducedQuantityMap(lote, useRemaining){
  const map = new Map();
  for (const item of getLoteProducedItems(lote, { useRemaining: !!useRemaining })){
    const letter = normalizeProductLetter(item.Letra || item.letra);
    if (!letter) continue;
    const n = Number(item.cantidad ?? item.unidades ?? 0);
    if (!Number.isFinite(n) || n <= 0) continue;
    map.set(letter, (map.get(letter) || 0) + n);
  }
  return map;
}

function buildProducedItemsFromForm(baseData){
  const fechaIso = formatDate(baseData && baseData.fecha ? baseData.fecha : ($('fecha') ? $('fecha').value : ''));
  const codigoLote = canonicalBatchCode(baseData && baseData.codigo ? baseData.codigo : ($('codigo') ? $('codigo').value : '')) || String(baseData?.codigo || '').trim();
  const items = [];
  const seen = new Set();
  const dynamicInputs = Array.from(document.querySelectorAll('[data-lote-product-id][data-lote-letter]'));
  for (const input of dynamicInputs){
    const productId = String(input.dataset.loteProductId || '').trim();
    const letter = normalizeProductLetter(input.dataset.loteLetter || '');
    const catalog = getCatalogProductById(productId);
    if (!catalog || catalog.productId !== productId || catalog.Letra !== letter){
      window.A33Notice.alert('El producto seleccionado ya no coincide con Catálogos. Actualiza la vista e intenta nuevamente.');
      return null;
    }
    const parsed = parseLoteQuantityInput(input.value, `${catalog.nombre} (${letter})`);
    if (!parsed.ok){ window.A33Notice.alert(parsed.message); return null; }
    if (parsed.value > 0){
      if (seen.has(productId)){ window.A33Notice.alert('Producto duplicado en el formulario: ' + catalog.nombre); return null; }
      seen.add(productId);
      const item = getProductSnapshotForLote(catalog, parsed.value, fechaIso, codigoLote, 'lotes-manual');
      if (!item){ window.A33Notice.alert('No se pudo validar productId y Letra de ' + catalog.nombre + '.'); return null; }
      items.push(item);
    }
  }
  return items;
}

function renderDynamicProductInputs(lote){
  const grid = $('dynamic-products-grid');
  const status = $('dynamic-products-status');
  if (!grid || !status) return;
  const items = (loteProductCatalog.items || []).slice().sort(sortCatalogItemsForLotes);
  const qtyByProductId = new Map();
  if (lote){
    for (const old of normalizeDynamicLoteItems(lote.productosProducidos)){
      const pid = String(old.productId || '').trim();
      if (pid) qtyByProductId.set(pid, normalizeQtyValue(old.cantidad ?? old.unidades));
    }
  }
  grid.innerHTML = '';
  if (!items.length){
    status.textContent = loteProductCatalog.error || 'No hay productos activos con Receta y Letra en Catálogos → Productos.';
    grid.style.display = 'none';
    return;
  }
  grid.style.display = '';
  const frag = document.createDocumentFragment();
  for (const item of items){
    const wrap = document.createElement('div'); wrap.className='dynamic-product-field';
    const inputId = `dyn-prod-${String(item.productId).replace(/[^a-zA-Z0-9_-]/g,'-')}`;
    const label = document.createElement('label'); label.setAttribute('for',inputId);
    const strong=document.createElement('strong'); strong.textContent=item.Letra; label.appendChild(strong);
    label.appendChild(document.createTextNode(` · ${item.nombre}`));
    const input=document.createElement('input'); input.type='number'; input.id=inputId; input.min='0'; input.step='1'; input.inputMode='numeric';
    input.className='a33-num dynamic-product-input'; input.dataset.loteProductId=item.productId; input.dataset.loteLetter=item.Letra; input.dataset.a33Default='0';
    input.value=String(qtyByProductId.get(item.productId) || 0);
    wrap.appendChild(label); wrap.appendChild(input); frag.appendChild(wrap);
  }
  grid.appendChild(frag);
  status.textContent = `${items.length} producto(s) disponibles desde Catálogos.`;
}

function abbrProducto(nombre) {
  if (!nombre) return "";
  const legacy = legacyIdFromProductName(nombre);
  if (legacy && LEGACY_BY_ID[legacy]) return LEGACY_BY_ID[legacy].letra;
  return "";
}
function $(id) {
  return document.getElementById(id);
}

function parseBatchCode(value){
  const raw = String(value == null ? '' : value).trim().replace(/\s+/g, '');
  if (!raw) return null;
  try {
    if (window.A33LotCode && typeof window.A33LotCode.validate === 'function') {
      const parsed = window.A33LotCode.validate(raw);
      if (parsed && parsed.ok) return parsed;
    }
  } catch (_) { }
  return null;
}

function canonicalBatchCode(value){
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  try{
    if (window.A33LotCode && typeof window.A33LotCode.display === 'function') return window.A33LotCode.display(raw);
  }catch(_){ }
  const parsed = parseBatchCode(raw);
  return parsed && parsed.format === 'new' && parsed.code ? parsed.code : raw;
}

function batchCodeIdentityKey(value){
  try{
    if (window.A33LotCode && typeof window.A33LotCode.identityKey === 'function') return window.A33LotCode.identityKey(value);
  }catch(_){ }
  const canonical = canonicalBatchCode(value);
  return canonical ? canonical.replace(/\s+/g, '').toLowerCase() : '';
}

function batchCodeSearchTerms(value){
  try{
    if (window.A33LotCode && typeof window.A33LotCode.searchTerms === 'function') return window.A33LotCode.searchTerms(value);
  }catch(_){ }
  return [canonicalBatchCode(value), batchCodeIdentityKey(value)].filter(Boolean);
}

function batchCodeExcelText(value){
  const literal = String(value == null ? '' : value);
  try{
    if (window.A33LotCode && typeof window.A33LotCode.excelTextCell === 'function') return window.A33LotCode.excelTextCell(literal);
  }catch(_){ }
  return { t:'s', v:literal, z:'@' };
}

function batchCodeMetadata(value){
  const parsed = parseBatchCode(value);
  if (!parsed) return null;
  return {
    schema: 1,
    format: parsed.format || '',
    formatVersion: parsed.formatVersion || '',
    code: parsed.code,
    consecutiveNumber: Number.isInteger(parsed.consecutiveNumber) ? parsed.consecutiveNumber : null,
    hebrewMonthCode: parsed.monthCode || '',
    hebrewYear: Number.isInteger(parsed.hebrewYear) ? parsed.hebrewYear : null,
    historical: parsed.format === 'historical'
  };
}

function lotCodeConsecutiveNumber(loteOrCode){
  const obj = loteOrCode && typeof loteOrCode === 'object' ? loteOrCode : null;
  const stored = obj && (obj.codigoLoteData?.consecutiveNumber ?? obj.lotCodeMeta?.consecutiveNumber ?? obj.consecutivoNumerico);
  const storedNumber = Number(stored);
  if (Number.isInteger(storedNumber) && storedNumber >= 0) return storedNumber;
  const parsed = parseBatchCode(obj ? (obj.codigo || obj.batchCode || obj.code || '') : loteOrCode);
  return parsed && Number.isInteger(parsed.consecutiveNumber) ? parsed.consecutiveNumber : null;
}

function deriveStableLoteId(lote){
  const obj = lote && typeof lote === 'object' ? lote : {};
  const existing = String(obj.loteId || obj.id || obj.operationId || obj.productionOperationId || '').trim();
  if (existing) return existing;
  const batch = canonicalBatchCode(obj.batchCode || obj.codigo || obj.code || '');
  return batch ? `batch_${batch}` : `lote_${Date.now()}`;
}

function backfillLoteIdentityInPlace(lote){
  if (!lote || typeof lote !== 'object') return lote;
  const rawCode = lote.codigo || lote.batchCode || lote.code || '';
  const batch = canonicalBatchCode(rawCode);
  const parsed = parseBatchCode(rawCode);
  if (batch) {
    lote.batchCode = batch;
    if (!lote.codigo || (parsed && parsed.format === 'new')) lote.codigo = batch;
  }
  if (parsed && !lote.codigoLoteData) lote.codigoLoteData = batchCodeMetadata(batch);
  if (!lote.loteId) lote.loteId = deriveStableLoteId(lote);
  if (!lote.id) lote.id = lote.loteId;
  return lote;
}

function loteRecordIdentityCandidates(lote){
  const obj = lote && typeof lote === 'object' ? lote : {};
  const batch = canonicalBatchCode(obj.codigo || obj.batchCode || obj.code || '');
  return Array.from(new Set([
    obj.loteId,
    obj.id,
    obj.operationId,
    obj.productionOperationId,
    obj.batchId,
    batch,
    batch ? `batch_${batch}` : ''
  ].map((value) => String(value || '').trim()).filter(Boolean)));
}

function stableLoteRecordId(lote){
  return loteRecordIdentityCandidates(lote)[0] || deriveStableLoteId(lote);
}

function compareLotesNewestFirst(a, b){
  const ta = getCreatedTimestamp(a);
  const tb = getCreatedTimestamp(b);
  if (ta !== tb) return tb - ta;
  const fa = toTimestamp(a?.fecha);
  const fb = toTimestamp(b?.fecha);
  if (Number.isFinite(fa) && Number.isFinite(fb) && fa !== fb) return fb - fa;
  const ca = lotCodeConsecutiveNumber(a);
  const cb = lotCodeConsecutiveNumber(b);
  if (Number.isInteger(ca) && Number.isInteger(cb) && ca !== cb) return cb - ca;
  return canonicalBatchCode(b?.codigo || b?.batchCode || '').localeCompare(
    canonicalBatchCode(a?.codigo || a?.batchCode || ''),
    'es',
    { numeric:true, sensitivity:'base' }
  );
}

// ================================
// Etapa 3: iPad-first + rendimiento
// - búsqueda con debounce
// - paginación simple (cargar más)
// - menos listeners (delegación)
// ================================

const LIST_PAGE_SIZE = 60;

let listView = {
  query: '',
  pageSize: LIST_PAGE_SIZE,
  wanted: LIST_PAGE_SIZE,
  rendered: 0,
  metaRev: null,
  allSorted: [],
  filtered: [],
  byId: new Map(),
  searchIndex: new Map(),
  totals: { P: 0, M: 0, D: 0, L: 0, G: 0 },
};

let isExporting = false;

function debounce(fn, delayMs){
  let t = null;
  return (...args) => {
    if (t) clearTimeout(t);
    t = setTimeout(() => fn(...args), delayMs);
  };
}

function setExportHint(msg, isError){
    window.A33Notice.show(msg, isError ? 'error' : undefined);
  const el = $("export-hint");
  if (!el) return;
  el.textContent = msg ? String(msg) : "";
  el.classList.toggle('is-error', !!isError);
}


function isCardMode(){
  try{
    return window.matchMedia && window.matchMedia('(max-width: 1024px)').matches;
  }catch(_){
    return false;
  }
}

// ================================
// Etapa 2: Compatibilidad total + lectura robusta
// - tolera data vieja / variantes de otros módulos
// - normaliza fechas (YYYY-MM-DD) y números
// ================================

function normStr(v){
  if (v == null) return '';
  return String(v);
}

function isBlank(v){
  return v == null || (typeof v === 'string' && v.trim() === '');
}

function normalizeDateYMD(value){
  if (!value) return '';
  // Si ya es YYYY-MM-DD, respetar
  const s = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  try{
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return '';
    return d.toISOString().slice(0,10);
  }catch(_){
    return '';
  }
}

function coerceNonNegIntString(value, fallback='0'){
  if (value == null) return fallback;
  const n = parseInt(String(value).replace(/[^0-9-]/g,''), 10);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return String(n);
}

function coerceFiniteNumberString(value, fallback=''){
  if (value == null) return fallback;
  const s = String(value).trim();
  if (!s) return fallback;
  const n = Number(s);
  if (!Number.isFinite(n)) return fallback;
  // Mantener entero sin .0, pero no forzar decimales.
  return String(n % 1 === 0 ? Math.trunc(n) : n);
}

function normalizeLoteRecord(lote){
  if (!lote || typeof lote !== 'object') return null;
  const out = { ...lote };

  // Variantes comunes de otros módulos
  if (isBlank(out.codigo) && !isBlank(out.batchCode)) out.codigo = normStr(out.batchCode).trim();
  if (isBlank(out.codigo) && !isBlank(out.code)) out.codigo = normStr(out.code).trim();

  // Identidad estable (Etapa 1)
  try{ backfillLoteIdentityInPlace(out); }catch(_){ }

  // Fechas
  const isTransfer = Number(out.transferenciaLote?.schema) === 2;
  const fecha = normalizeDateYMD(out.fecha || out.fechaProd || out.fechaProduccion || (!isTransfer ? out.createdAt : ''));
  if (fecha) out.fecha = fecha;
  const cad = normalizeDateYMD(out.caducidad || out.exp || out.expiryDate);
  if (cad) out.caducidad = cad;
  if (!out.caducidad && out.fecha && !isTransfer){
    out.caducidad = calculateCaducidad(out.fecha) || '';
  }

  // Compatibilidad histórica: sanear solo campos legacy que ya existían; nunca crearlos en lotes nuevos.
  for (const historical of HISTORICAL_LEGACY_PRESENTATIONS){
    if (Object.prototype.hasOwnProperty.call(out, historical.field)) out[historical.field] = coerceNonNegIntString(out[historical.field], '0');
  }
  if (!Object.prototype.hasOwnProperty.call(out, 'galon') && Object.prototype.hasOwnProperty.call(out, 'galón')) out.galon = coerceNonNegIntString(out['galón'], '0');

  out.volTotal = coerceFiniteNumberString(out.volTotal, out.volTotal == null ? '' : '');
  out.volVino = coerceFiniteNumberString(out.volVino, out.volVino == null ? '' : '');
  out.volVodka = coerceFiniteNumberString(out.volVodka, out.volVodka == null ? '' : '');
  out.volJugo = coerceFiniteNumberString(out.volJugo, out.volJugo == null ? '' : '');
  out.volSirope = coerceFiniteNumberString(out.volSirope, out.volSirope == null ? '' : '');
  out.volAgua = coerceFiniteNumberString(out.volAgua, out.volAgua == null ? '' : '');

  // Aceptar totalVolumenFinalMl (Calculadora/inventario) como volTotal si faltaba
  if (isBlank(out.volTotal) && out.totalVolumenFinalMl != null){
    const n = Number(out.totalVolumenFinalMl);
    if (Number.isFinite(n) && n >= 0) out.volTotal = String(Math.round(n));
  }

  // Estructura dinámica de productos producidos (coexiste con campos legacy)
  out.productosProducidos = normalizeDynamicLoteItems(out.productosProducidos);
  if (out.productosProducidos.length){
    out.productosProducidosSchema = out.productosProducidosSchema || 1;
    if (!out.contratoLotesDinamicos || typeof out.contratoLotesDinamicos !== 'object'){
      out.contratoLotesDinamicos = {
        schema: 1,
        fuente: 'lotes',
        campos: ['productId','nombreSnapshot','Letra','cantidad','cantidadDisponible','loteId','loteCodigo','envaseId','tapaId','fecha','codigo','costoUnitario','costoTotal']
      };
    }
  }

  // Salida/contrato preparado para POS e Inventario por productId (sin tocar venta POS).
  attachPOSAvailabilityContract(out);

  // Notas
  if (out.notas != null) out.notas = String(out.notas);

  return out;
}

function normalizeLotesArray(arr){
  const safe = Array.isArray(arr) ? arr : [];
  const previousPool = loteNormalizationPoolA33;
  loteNormalizationPoolA33 = safe;
  const out = [];
  try{
    for (const it of safe){
      const n = normalizeLoteRecord(it);
      if (n) out.push(n);
    }
    return out;
  }finally{
    loteNormalizationPoolA33 = previousPool;
  }
}

function readLotesAndMetaFresh(){
  try{
    if (window.A33Storage && typeof A33Storage.sharedRead === 'function'){
      const r = A33Storage.sharedRead(STORAGE_KEY, [], 'local');
      const data = normalizeLotesArray(r && r.data);
      return { lotes: data, meta: r && r.meta ? r.meta : A33Storage.sharedGetMeta(STORAGE_KEY, 'local') };
    }
  }catch(_){ }
  // Fallback
  let lotes = [];
  try{
    const raw = A33Storage.getItem(STORAGE_KEY);
    if (raw) lotes = JSON.parse(raw) || [];
  }catch(_){ lotes = []; }
  return { lotes: normalizeLotesArray(lotes), meta: { rev: 0, updatedAt: null, writer: '' } };
}

function nonEditableFingerprint(lote){
  if (!lote || typeof lote !== 'object') return '';
  // Solo campos que NO vienen del formulario (para detectar pisadas reales)
  const pick = {
    loteId: lote.loteId || null,
    status: lote.status || null,
    assignedEventId: lote.assignedEventId ?? null,
    assignedEventName: lote.assignedEventName || null,
    assignedAt: lote.assignedAt || null,
    assignedCargaId: lote.assignedCargaId || null,
    assignmentHistory: lote.assignmentHistory || null,
    posAssignments: lote.posAssignments || null,
    posAssignmentProduction: lote.posAssignmentProduction || null,
    eventUsage: lote.eventUsage || null,
    availabilityState: lote.availabilityState || lote.estadoDisponibilidad || null,
    availabilityUpdatedAt: lote.availabilityUpdatedAt || null,
    closedAt: lote.closedAt || null,
    reversedAt: lote.reversedAt || null,
    reversedReason: lote.reversedReason || null,
    parentLotId: lote.parentLotId || null,
    parentLotIds: lote.parentLotIds || null,
    transferenciaLote: lote.transferenciaLote || null,
    transferenciasHijos: lote.transferenciasHijos || null,
    loteType: lote.loteType || null,
    sourceEventId: lote.sourceEventId || null,
    sourceEventName: lote.sourceEventName || null,
    recetaId: lote.recetaId || lote.recipeId || null,
    recetaNombre: lote.recetaNombre || lote.recipeName || null,
    inventarioRef: lote.inventarioRef || null,
    extraRefs: lote.refs || null,
  };
  // El contrato múltiple se compara completo, sin depender de hashes externos.
  if (lote.posAssignments != null) return JSON.stringify(pick);
  try{ return stableHash32(JSON.stringify(pick)); }catch(_){ return ''; }
}

function loadLotes() {
  try {
    // Lectura robusta (Etapa 2): normaliza sin romper data vieja.
    return readLotesAndMetaFresh().lotes;
  } catch (e) {
    console.error("Error leyendo localStorage", e);
    return [];
  }
}

function loadArchivedLotes(){
  try {
    const raw = A33Storage.getItem(ARCHIVE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed;
  } catch (e) {
    console.error("Error leyendo histórico", e);
    return [];
  }
}

function saveArchivedLotes(data){
  A33Storage.setItem(ARCHIVE_KEY, JSON.stringify(data));
}

function saveLotes(data,recordIds) {
  try {
    if (window.A33Storage && typeof A33Storage.sharedSet === 'function') {
      const r = A33Storage.sharedSet(STORAGE_KEY, data, { source: 'lotes', recordIds });
      if (r && r.ok === false) {
        if (r.message) window.A33Notice.alert(r.message);
        return false;
      }
      return true;
    }
  } catch (e) {
    console.warn('saveLotes (shared) falló:', e);
    window.A33Notice.alert('No se pudo comprobar el guardado del lote. La edición se conserva.');
    return false;
  }
  try {
    const ok = A33Storage.setItem(STORAGE_KEY, JSON.stringify(data));
    if (!ok) {
      window.A33Notice.alert('No se pudo guardar el lote. Revisa espacio disponible o permisos del navegador.');
      return false;
    }
    return true;
  } catch (e) {
    console.error('Error guardando lotes (fallback)', e);
    window.A33Notice.alert('No se pudo guardar el lote.');
    return false;
  }
}

function formatDate(value) {
  if (!value) return "";
  try {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return value;
    return d.toISOString().slice(0, 10);
  } catch {
    return value;
  }
}

function calculateCaducidad(fechaStr) {
  if (!fechaStr) return "";
  const d = new Date(fechaStr);
  if (Number.isNaN(d.getTime())) return "";
  const year = d.getFullYear();
  const month = d.getMonth();
  const day = d.getDate();

  const cad = new Date(year, month + 2, day);
  return cad.toISOString().slice(0, 10);
}

// Helpers para ordenar (más reciente arriba)
function toTimestamp(value) {
  if (!value) return NaN;
  const d = new Date(value);
  const t = d.getTime();
  return Number.isFinite(t) ? t : NaN;
}

function getCreatedTimestamp(lote) {
  // Preferir createdAt si existe
  const tCreated = toTimestamp(lote?.createdAt);
  if (Number.isFinite(tCreated)) return tCreated;

  // Fallback: id con timestamp (lote_1734567890123)
  if (typeof lote?.id === "string" && lote.id.startsWith("lote_")) {
    const n = Number(lote.id.slice(5));
    if (Number.isFinite(n)) return n;
  }

  // Fallback final: fecha de elaboración
  const tFecha = toTimestamp(lote?.fecha);
  if (Number.isFinite(tFecha)) return tFecha;

  return 0;
}

function formatDateTime(value){
  if (!value) return "";
  try {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    return d.toLocaleString('es-NI');
  } catch {
    return String(value);
  }
}

function buildArchiveSnapshot(lote, deletedAtIso){
  const deletedAt = deletedAtIso || new Date().toISOString();
  const createdAt = lote?.createdAt || (() => {
    const t = getCreatedTimestamp(lote);
    try { return new Date(t || Date.now()).toISOString(); } catch { return ""; }
  })();

  const st = effectiveLoteStatus(lote);
  const sem = st === "EN_EVENTO" ? getLoteSemaforoState(lote) : "";
  const assignedEventId = lote?.assignedEventId != null ? String(lote.assignedEventId).trim() : "";
  const assignedEventName = (lote?.assignedEventName || "").toString().trim();

  // Guardar SOLO el snapshot del evento asignado si existe; si no, no inventar.
  let eventUsageSnap = null;
  if (assignedEventId && lote && typeof lote.eventUsage === 'object' && !Array.isArray(lote.eventUsage)){
    const snap = lote.eventUsage[assignedEventId];
    if (snap && typeof snap === 'object'){
      eventUsageSnap = { [assignedEventId]: snap };
    }
  }

  if (lote?.posAssignments != null) eventUsageSnap = JSON.parse(JSON.stringify(lote.eventUsage || {}));

  const salidaPOS = buildLotePOSAvailabilityContract(lote);
  const disponibilidadPOS = salidaPOS.productos.length ? salidaPOS.productos.map((item) => ({ ...item })) : (Array.isArray(lote?.disponibilidadPOS) ? lote.disponibilidadPOS.map((item) => ({ ...item })) : []);
  const contratoPOS = salidaPOS.productos.length
    ? { schema: LOTES_POS_CONTRACT_SCHEMA, fuente: 'lotes', stockKey: 'productId', campos: LOTES_POS_CONTRACT_FIELDS.slice(), legacyFields: ['pulso','media','djeba','litro','galon'], compatibilidadLegacy: true }
    : (lote?.contratoPOS && typeof lote.contratoPOS === 'object' ? { ...lote.contratoPOS } : undefined);

  return {
    archiveId: `arch_${Date.now()}_${stableLoteRecordId(lote)}`,
    originalId: lote?.id,
    parentLotId: lote?.parentLotId || null,
    parentLotIds: lote?.parentLotIds || null,
    loteType: lote?.loteType || null,
    sourceEventId: lote?.sourceEventId || null,
    sourceEventName: lote?.sourceEventName || '',
    transferenciaLote: lote?.transferenciaLote || null,
    transferenciasHijos: lote?.transferenciasHijos || null,
    assignmentHistory: lote?.assignmentHistory || null,
    ...(lote?.posAssignments != null ? {posAssignments:JSON.parse(JSON.stringify(lote.posAssignments)), ...(lote.posAssignmentProduction ? {posAssignmentProduction:JSON.parse(JSON.stringify(lote.posAssignmentProduction))} : {})} : {}),
    assignedCargaId: lote?.assignedCargaId || null,
    loteId: lote?.loteId || lote?.id || '',
    codigo: canonicalBatchCode(lote?.codigo || lote?.batchCode || ''),
    batchCode: canonicalBatchCode(lote?.batchCode || lote?.codigo || ''),
    createdAt,
    deletedAt,
    // Conservar los datos disponibles para futuras exportaciones del histórico.
    fecha: lote?.fecha ?? '',
    caducidad: lote?.caducidad ?? '',
    notas: lote?.notas ?? '',
    statusAtDelete: st,
    semaforoAtDelete: sem,
    estadoAutomaticoAtDelete: getLoteDisplayStatus(lote),
    // "producto/presentación" => aquí guardamos presentaciones (unidades) + volTotal como resumen
    volTotal: lote?.volTotal ?? "",
    ...(lote && Object.prototype.hasOwnProperty.call(lote,'pulso') ? { pulso:lote.pulso } : {}),
    ...(lote && Object.prototype.hasOwnProperty.call(lote,'media') ? { media:lote.media } : {}),
    ...(lote && Object.prototype.hasOwnProperty.call(lote,'djeba') ? { djeba:lote.djeba } : {}),
    ...(lote && Object.prototype.hasOwnProperty.call(lote,'litro') ? { litro:lote.litro } : {}),
    ...(lote && Object.prototype.hasOwnProperty.call(lote,'galon') ? { galon:lote.galon } : {}),
    productosProducidos: Array.isArray(lote?.productosProducidos) ? lote.productosProducidos.map((item) => ({ ...item })) : [],
    productosProducidosSchema: lote?.productosProducidosSchema || (Array.isArray(lote?.productosProducidos) ? 1 : undefined),
    contratoLotesDinamicos: lote?.contratoLotesDinamicos && typeof lote.contratoLotesDinamicos === "object"
      ? { ...lote.contratoLotesDinamicos }
      : undefined,
    contratoPOS,
    disponibilidadPOS,
    salidaPOS: salidaPOS.productos.length ? salidaPOS : (lote?.salidaPOS && typeof lote.salidaPOS === 'object' ? { ...lote.salidaPOS } : undefined),
    assignedEventId: assignedEventId || null,
    assignedEventName: assignedEventName || "",
    eventUsage: eventUsageSnap,
  };
}

function archiveLote(lote, deletedAtIso){
  const snapshot = buildArchiveSnapshot(lote, deletedAtIso);
  const hist = loadArchivedLotes();
  hist.unshift(snapshot);
  saveArchivedLotes(hist);
  return snapshot;
}


// --- Estado/asignaci�n de lotes (compat: lotes viejos = DISPONIBLE)
function normLoteStatus(status){
  const s = (status || "").toString().trim().toUpperCase();
  if (!s) return "";
  if (s === "EN EVENTO") return "EN_EVENTO";
  if (s === "EN_EVENTO") return "EN_EVENTO";
  if (s === "DISPONIBLE") return "DISPONIBLE";
  if (s === "CERRADO") return "CERRADO";
  return s;
}

function effectiveLoteStatus(lote){
  if (lote?.posAssignments != null){
    if (normLoteStatus(lote.status) === 'CERRADO') return 'CERRADO';
    const ledger = lote.posAssignments;
    if (ledger.schema !== 1 || !Array.isArray(ledger.entries)) return 'EN_EVENTO';
    return ledger.entries.some(entry => !entry || !entry.reversed) ? 'EN_EVENTO' : 'DISPONIBLE';
  }
  const st = normLoteStatus(lote?.status);
  const assigned = lote?.assignedEventId != null && String(lote.assignedEventId).trim() !== "";
  if (st === "CERRADO") return "CERRADO";
  if (assigned) return "EN_EVENTO";
  if (st === "EN_EVENTO") return "EN_EVENTO";
  return "DISPONIBLE";
}

// Semáforo PARCIAL / VENDIDO (solo EN EVENTO)
// Fuente canónica: indicador Disponible/Producido por presentación.
// remainingTotal queda únicamente como fallback para snapshots históricos.
function getLoteSemaforoState(lote){
  if (lote?.posAssignments != null){
    const view = getLoteAssignmentsView(lote);
    return !view.pending && view.remainingTotal === 0 ? 'VENDIDO' : 'PARCIAL';
  }
  const eid = (lote?.assignedEventId != null) ? String(lote.assignedEventId).trim() : "";
  if (!eid) return "PARCIAL";

  try{
    const items = getLoteAvailabilityIndicatorItems(lote, true)
      .filter((item) => normalizeQtyValue(item?.cantidadProducida ?? item?.cantidad ?? 0) > 0);
    if (items.length){
      const hasAvailable = items.some((item) => normalizeQtyValue(item?.cantidadDisponible ?? 0) > 0);
      return hasAvailable ? "PARCIAL" : "VENDIDO";
    }
  }catch(_){ }

  const explicit = String(lote?.availabilityState || lote?.estadoDisponibilidad || '').trim().toUpperCase();
  if (explicit === 'VENDIDO' || explicit === 'PARCIAL') return explicit;

  const eu = (lote && typeof lote.eventUsage === 'object' && !Array.isArray(lote.eventUsage)) ? lote.eventUsage : null;
  const snap = eu ? eu[eid] : null;
  if (!snap || typeof snap !== 'object') return "PARCIAL";
  const remainingTotal = Number(snap.remainingTotal);
  if (Number.isFinite(remainingTotal) && remainingTotal <= 0) return "VENDIDO";
  return "PARCIAL";
}

function getLoteDisplayStatus(lote){
  const operational = effectiveLoteStatus(lote);
  if (operational === 'EN_EVENTO' && getLoteSemaforoState(lote) === 'VENDIDO') return 'VENDIDO';
  return operational;
}


function normalizeProductIdForPOS(value){
  return String(value ?? '').trim();
}

function round4A33(value){
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 10000) / 10000;
}

function normalizeOptionalCost(value){
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? round4A33(n) : null;
}

function stableLoteIdForPOS(lote){
  return String(lote?.id || lote?.loteId || lote?.batchId || lote?.batchCode || lote?.codigo || '').trim();
}

function stableLoteCodeForPOS(lote){
  return String(lote?.codigo || lote?.batchCode || lote?.code || stableLoteIdForPOS(lote) || '').trim();
}

function normalizeNumberMapA33(raw, keyNormalizer){
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const normalizeKey = typeof keyNormalizer === 'function' ? keyNormalizer : (k) => String(k || '').trim();
  Object.keys(raw).forEach((k) => {
    const key = normalizeKey(k);
    if (!key) return;
    const n = normalizeQtyValue(raw[k]);
    out[key] = (out[key] || 0) + n;
  });
  return out;
}

function getActiveEventUsageSnapshot(lote){
  const eid = (lote?.assignedEventId != null) ? String(lote.assignedEventId).trim() : '';
  const eu = isPlainObjectA33(lote?.eventUsage) ? lote.eventUsage : null;
  if (!eid || !eu || !isPlainObjectA33(eu[eid])) return null;
  return eu[eid];
}

function buildLetterToProductMapForLote(lote){
  const map = new Map();
  for (const item of getLoteCreatedItems(lote)){
    const letter = normalizeProductLetter(item.Letra || item.letra || item.letter);
    if (!letter) continue;
    const legacy = item && item.legacy === true ? (LEGACY_BY_LETTER[letter] || null) : null;
    const productId = normalizeProductIdForPOS(item.productId ?? item.productoId ?? item.id ?? (legacy ? ('legacy:' + legacy.legacyId) : '') ?? letter);
    map.set(letter, {
      productId: productId || letter,
      nombreSnapshot: String(item.nombreSnapshot || item.nombre || item.name || (legacy ? legacy.nombre : letter)).trim(),
      Letra: letter,
      legacy: !!(item.legacy || legacy),
      legacyId: item.legacyId || (legacy ? legacy.legacyId : ''),
      legacyField: item.legacyField || (legacy ? legacy.field : ''),
    });
  }
  return map;
}

function getSnapshotRemainingInfo(lote){
  if (lote?.posAssignments != null){
    const view = getLoteAssignmentsView(lote);
    const remainingByLetter = {}, remainingByProductId = {};
    const loadedByLetter = {}, loadedByProductId = {};
    const availabilityProducts = view.products.map(row => {
      remainingByProductId[row.productId] = row.remaining;
      loadedByProductId[row.productId] = row.produced;
      remainingByLetter[row.letra] = (remainingByLetter[row.letra] || 0) + row.remaining;
      loadedByLetter[row.letra] = (loadedByLetter[row.letra] || 0) + row.produced;
      return {...row, cantidadBase:row.produced};
    });
    return {source:'posAssignments', snapshot:{transferenciaHijoAplicada:true}, hasSnapshot:true,
      remainingByLetter, remainingByProductId, loadedByLetter, loadedByProductId, availabilityProducts,
      hasLetter:!view.pending && availabilityProducts.length > 0, hasProduct:!view.pending && availabilityProducts.length > 0};
  }
  const snap = getActiveEventUsageSnapshot(lote);
  const letterMap = buildLetterToProductMapForLote(lote);
  const remainingByLetter = {};
  const remainingByProductId = {};
  const loadedByLetter = {};
  const loadedByProductId = {};
  const availabilityProducts = [];
  const sources = [];

  const put = (map, key, value, overwrite=false) => {
    const id = String(key || '').trim();
    if (!id) return;
    const qty = normalizeQtyValue(value);
    if (!overwrite && hasOwnA33(map, id)) return;
    map[id] = qty;
  };

  if (snap && Array.isArray(snap.availabilityProducts)){
    sources.push('eventUsage.availabilityProducts');
    for (const raw of snap.availabilityProducts){
      if (!raw || typeof raw !== 'object') continue;
      const pid = normalizeProductIdForPOS(raw.productId ?? raw.productoId ?? raw.id);
      const letter = normalizeProductLetter(raw.Letra || raw.letra || raw.letter);
      const base = normalizeQtyValue(raw.cantidadBase ?? raw.cantidadProducida ?? raw.loaded ?? 0);
      const available = normalizeQtyValue(raw.cantidadDisponible ?? raw.remaining ?? 0);
      const row = {
        ...raw,
        productId: pid,
        Letra: letter,
        letra: letter,
        cantidadBase: base,
        cantidadProducida: base,
        cantidadDisponible: available,
      };
      availabilityProducts.push(row);
      if (pid){ put(loadedByProductId, pid, base); put(remainingByProductId, pid, available); }
      if (letter){ put(loadedByLetter, letter, base); put(remainingByLetter, letter, available); }
    }
  }

  const explicitProduct = snap && (isPlainObjectA33(snap.remainingByProductId) ? snap.remainingByProductId : (isPlainObjectA33(snap.remainingByProduct) ? snap.remainingByProduct : null));
  if (explicitProduct){
    sources.push(snap.remainingByProductId ? 'eventUsage.remainingByProductId' : 'eventUsage.remainingByProduct');
    const byProduct = normalizeNumberMapA33(explicitProduct, normalizeProductIdForPOS);
    Object.keys(byProduct).forEach((pid) => put(remainingByProductId, pid, byProduct[pid], true));
  }
  if (snap && isPlainObjectA33(snap.loadedByProductId)){
    const byProduct = normalizeNumberMapA33(snap.loadedByProductId, normalizeProductIdForPOS);
    Object.keys(byProduct).forEach((pid) => put(loadedByProductId, pid, byProduct[pid], true));
  }

  if (snap && isPlainObjectA33(snap.remainingByLetter)){
    sources.push('eventUsage.remainingByLetter');
    const byLetter = normalizeNumberMapA33(snap.remainingByLetter, normalizeProductLetter);
    Object.keys(byLetter).forEach((letter) => put(remainingByLetter, letter, byLetter[letter], true));
  }
  if (snap && isPlainObjectA33(snap.loadedByLetter)){
    const byLetter = normalizeNumberMapA33(snap.loadedByLetter, normalizeProductLetter);
    Object.keys(byLetter).forEach((letter) => put(loadedByLetter, letter, byLetter[letter], true));
  }

  if (snap && isPlainObjectA33(snap.remainingByKey)){
    sources.push('eventUsage.remainingByKey');
    for (const rawKey of Object.keys(snap.remainingByKey)){
      const qty = normalizeQtyValue(snap.remainingByKey[rawKey]);
      const key = String(rawKey || '').trim();
      if (!key) continue;
      if (key.startsWith('PID:')){
        const pid = normalizeProductIdForPOS(key.slice(4));
        if (pid) put(remainingByProductId, pid, qty);
      } else {
        const letter = normalizeProductLetter(key);
        if (letter) put(remainingByLetter, letter, qty);
      }
    }
  }
  if (snap && isPlainObjectA33(snap.loadedByKey)){
    for (const rawKey of Object.keys(snap.loadedByKey)){
      const qty = normalizeQtyValue(snap.loadedByKey[rawKey]);
      const key = String(rawKey || '').trim();
      if (key.startsWith('PID:')){
        const pid = normalizeProductIdForPOS(key.slice(4));
        if (pid) put(loadedByProductId, pid, qty);
      } else {
        const letter = normalizeProductLetter(key);
        if (letter) put(loadedByLetter, letter, qty);
      }
    }
  }

  // Completar letra/productId sin sumar dos veces fuentes equivalentes.
  for (const [letter, mapped] of letterMap.entries()){
    const pid = normalizeProductIdForPOS(mapped?.productId);
    if (!pid) continue;
    if (hasOwnA33(remainingByProductId, pid) && !hasOwnA33(remainingByLetter, letter)) put(remainingByLetter, letter, remainingByProductId[pid]);
    if (hasOwnA33(remainingByLetter, letter) && !hasOwnA33(remainingByProductId, pid)) put(remainingByProductId, pid, remainingByLetter[letter]);
    if (hasOwnA33(loadedByProductId, pid) && !hasOwnA33(loadedByLetter, letter)) put(loadedByLetter, letter, loadedByProductId[pid]);
    if (hasOwnA33(loadedByLetter, letter) && !hasOwnA33(loadedByProductId, pid)) put(loadedByProductId, pid, loadedByLetter[letter]);
  }

  return {
    source: Array.from(new Set(sources)).join(' + '),
    snapshot: snap,
    hasSnapshot: !!snap,
    remainingByLetter,
    remainingByProductId,
    loadedByLetter,
    loadedByProductId,
    availabilityProducts,
    hasLetter: Object.keys(remainingByLetter).length > 0,
    hasProduct: Object.keys(remainingByProductId).length > 0,
  };
}


function buildStoredCostSnapshotMap(lote){
  const map = new Map();
  for (const raw of getRawProducedItemsFromLote(lote)){
    if (!raw || typeof raw !== 'object') continue;
    const letter = normalizeProductLetter(raw.Letra || raw.letra || raw.letter);
    const pid = normalizeProductIdForPOS(raw.productId ?? raw.productoId ?? raw.id);
    const costoUnitario = normalizeOptionalCost(raw.costoUnitario ?? raw.costoReferencial);
    const costoTotal = normalizeOptionalCost(raw.costoTotal);
    if (costoUnitario == null && costoTotal == null) continue;
    const value = { costoUnitario, costoTotal };
    if (pid) map.set(`PID:${pid}`, value);
    if (letter) map.set(`LET:${letter}`, value);
  }
  return map;
}

function buildLotePOSAvailabilityContract(lote){
  const status = effectiveLoteStatus(lote);
  const estadoDisponibilidad = status === 'EN_EVENTO' ? getLoteSemaforoState(lote) : status;
  const estadoVisual = status === 'EN_EVENTO' && estadoDisponibilidad === 'VENDIDO' ? 'VENDIDO' : status;
  const items = getLoteAvailabilityIndicatorItems(lote, true);
  const loteId = stableLoteIdForPOS(lote);
  const loteCodigo = stableLoteCodeForPOS(lote);
  const fecha = normalizeDateYMD(lote?.fecha || lote?.fechaProd || (Number(lote?.transferenciaLote?.schema) !== 2 ? lote?.createdAt : '')) || String(lote?.fecha || '').trim();
  const remaining = getSnapshotRemainingInfo(lote);
  const multiView = lote.posAssignments != null ? getLoteAssignmentsView(lote) : null;
  const storedCostMap = buildStoredCostSnapshotMap(lote);
  const productos = [];
  const producidosPorProductId = {};
  const producidosPorLetra = {};
  const disponiblesPorProductId = {};
  const disponiblesPorLetra = {};

  for (const item of items){
    const letter = normalizeProductLetter(item.Letra || item.letra || item.letter);
    const legacy = item && item.legacy === true ? (LEGACY_BY_LETTER[letter] || null) : null;
    const productId = normalizeProductIdForPOS(item.productId ?? item.productoId ?? item.id ?? (legacy ? ('legacy:' + legacy.legacyId) : '') ?? letter);
    if (!productId || !letter) continue;

    const produced = normalizeQtyValue(item.cantidadProducida ?? item.cantidad ?? item.unidades ?? item.qty ?? item.quantity ?? 0);
    if (!(produced > 0) && !multiView) continue;

    const available = multiView ? (multiView.pending ? null : item.unassigned) : Math.min(produced, Math.max(0, normalizeQtyValue(item.cantidadDisponible ?? produced)));
    const source = status === 'CERRADO'
      ? 'lote.cerrado'
      : (remaining.source || (status === 'DISPONIBLE' ? 'lote.disponible' : 'sin_snapshot'));

    const storedCost = storedCostMap.get(`PID:${productId}`) || storedCostMap.get(`LET:${letter}`) || null;
    const costoUnitario = storedCost ? storedCost.costoUnitario : null;
    const costoTotalRaw = storedCost ? storedCost.costoTotal : null;
    const costoTotal = costoTotalRaw != null ? costoTotalRaw : (costoUnitario != null ? round4A33(costoUnitario * produced) : null);
    const nombreSnapshot = String(item.nombreSnapshot || item.nombre || item.name || (legacy ? legacy.nombre : productId)).trim();

    const row = {
      schema: LOTES_POS_CONTRACT_SCHEMA,
      productId,
      nombreSnapshot,
      Letra: letter,
      cantidadProducida: produced,
      cantidadDisponible: available,
      ...(multiView ? {cantidadRestante:multiView.pending ? null : item.remaining, cantidadSinAsignar:item.unassigned} : {}),
      cantidadDisponibleExiste: available != null,
      disponibilidadFuente: source,
      loteId,
      loteCodigo,
      loteOrigen: loteCodigo || loteId,
      fecha,
      costoUnitario,
      costoTotal,
      legacy: !!(item.legacy || legacy),
      legacyId: item.legacyId || (legacy ? legacy.legacyId : ''),
      legacyField: item.legacyField || (legacy ? legacy.field : ''),
    };
    productos.push(row);

    producidosPorProductId[productId] = (producidosPorProductId[productId] || 0) + produced;
    producidosPorLetra[letter] = (producidosPorLetra[letter] || 0) + produced;
    if (available != null){
      disponiblesPorProductId[productId] = (disponiblesPorProductId[productId] || 0) + available;
      disponiblesPorLetra[letter] = (disponiblesPorLetra[letter] || 0) + available;
    }
  }

  return {
    schema: LOTES_POS_CONTRACT_SCHEMA,
    fuente: 'lotes',
    stockKey: 'productId',
    loteId,
    loteCodigo,
    batchCode: loteCodigo,
    fecha,
    status,
    estadoDisponibilidad,
    estadoVisual,
    assignedEventId: lote?.assignedEventId != null ? String(lote.assignedEventId).trim() : '',
    assignedEventName: String(lote?.assignedEventName || '').trim(),
    ...(multiView ? {posAssignments:JSON.parse(JSON.stringify(lote.posAssignments)), saldoPendiente:multiView.pending} : {}),
    campos: LOTES_POS_CONTRACT_FIELDS.slice(),
    compatibilidadLegacy: true,
    productos,
    producidosPorProductId,
    producidosPorLetra,
    disponiblesPorProductId,
    disponiblesPorLetra,
  };
}

function attachPOSAvailabilityContract(out){
  if (!out || typeof out !== 'object') return out;
  const contract = buildLotePOSAvailabilityContract(out);
  if (!contract.productos.length) return out;
  out.contratoPOS = {
    schema: LOTES_POS_CONTRACT_SCHEMA,
    fuente: 'lotes',
    stockKey: 'productId',
    campos: LOTES_POS_CONTRACT_FIELDS.slice(),
    compatibilidadLegacy: true,
  };
  out.disponibilidadPOS = contract.productos.map((item) => ({ ...item }));
  out.salidaPOS = contract;
  return out;
}

function formatPOSAvailabilitySummary(lote){
  const contract = buildLotePOSAvailabilityContract(lote);
  return contract.productos.map((item) => {
    const qty = item.cantidadDisponibleExiste ? item.cantidadDisponible : 'pendiente';
    return `${item.nombreSnapshot || item.productId} [${item.productId}] disp:${qty} prod:${item.cantidadProducida}`;
  }).join(' | ');
}

function buildAllLotesPOSAvailabilityContract(lotes){
  const rows = [];
  const producidosPorProductId = {};
  const disponiblesPorProductId = {};
  const source = Array.isArray(lotes) ? lotes : [];
  for (const lote of source){
    const contract = buildLotePOSAvailabilityContract(lote);
    for (const item of contract.productos){
      rows.push({ ...item });
      producidosPorProductId[item.productId] = (producidosPorProductId[item.productId] || 0) + normalizeQtyValue(item.cantidadProducida);
      if (item.cantidadDisponibleExiste){
        disponiblesPorProductId[item.productId] = (disponiblesPorProductId[item.productId] || 0) + normalizeQtyValue(item.cantidadDisponible);
      }
    }
  }
  return {
    schema: LOTES_POS_CONTRACT_SCHEMA,
    fuente: 'lotes',
    stockKey: 'productId',
    campos: LOTES_POS_CONTRACT_FIELDS.slice(),
    compatibilidadLegacy: true,
    productos: rows,
    producidosPorProductId,
    disponiblesPorProductId,
  };
}

// Consulta de trazabilidad: nunca modifica Lotes ni la base de POS.
let loteTraceDetailSequencePOS = 0;

function loteTraceIdPOS(lote){
  return String(lote?.originalId || lote?.id || lote?.loteId || '').trim();
}

function loteTraceOriginsPOS(lote){
  const origins = lote?.transferenciaLote?.origenes;
  if (Array.isArray(origins) && origins.length) return origins;
  const ids = Array.isArray(lote?.parentLotIds) && lote.parentLotIds.length ? lote.parentLotIds : [lote?.parentLotId];
  return [...new Set(ids.filter(Boolean).map(String))].map(parentLotId => ({parentLotId,
    productos:ids.filter(Boolean).length === 1 ? getLoteTransferProductsA33(lote) : []}));
}

function buildLoteTraceGraphPOS(pool){
  const records = new Map(), edges = new Map();
  for (const lote of pool){
    const id = loteTraceIdPOS(lote);
    if (id && !records.has(id)) records.set(id,lote);
  }
  const add = (parentId,childId,eventId,at,products,parentCode) => {
    const parent = String(parentId || ''), child = String(childId || '');
    if (!parent || !child) return;
    const key = JSON.stringify([parent,child]);
    const existing = edges.get(key);
    if (existing){
      if (!existing.eventId) existing.eventId=eventId;
      else if (eventId && String(existing.eventId)!==String(eventId)) existing.eventConflict=true;
      if (!existing.at) existing.at=at;
      if (!existing.products.length && Array.isArray(products)) existing.products=products;
      if (!existing.parentCode) existing.parentCode=parentCode;
    } else edges.set(key,{parentId:parent,childId:child,eventId,at,products:Array.isArray(products)?products:[],parentCode});
  };
  for (const [id,lote] of records){
    for (const origin of loteTraceOriginsPOS(lote)) add(origin.parentLotId,id,origin.sourceEventId || lote.sourceEventId,lote.transferenciaLote?.createdAt || lote.createdAt,origin.productos,origin.parentLotCode);
  }
  for (const [id,lote] of records){
    const outgoing = Array.isArray(lote.transferenciasHijos) ? lote.transferenciasHijos : [lote.transferenciaHijo].filter(Boolean);
    for (const transfer of outgoing) add(id,transfer.childLotId,transfer.sourceEventId,transfer.createdAt,transfer.productos,lote.codigo);
  }
  const parents = new Map(), children = new Map();
  for (const edge of edges.values()){
    if (!parents.has(edge.childId)) parents.set(edge.childId,[]);
    if (!children.has(edge.parentId)) children.set(edge.parentId,[]);
    parents.get(edge.childId).push(edge); children.get(edge.parentId).push(edge);
  }
  const orderedEdges = [...edges.values()].sort((a,b)=>String(a.at || '9999').localeCompare(String(b.at || '9999')));
  return {records,edges:orderedEdges,parents,children};
}

function walkLoteTracePOS(graph,id,direction){
  const ids = new Set(), pending = [String(id)];
  while(pending.length){
    const next = pending.pop();
    if (ids.has(next)) continue;
    ids.add(next);
    for (const edge of (graph[direction].get(next) || [])) pending.push(direction === 'parents' ? edge.parentId : edge.childId);
  }
  return ids;
}

function loteTraceCodePOS(graph,id){
  const row = graph.records.get(String(id));
  return String(row?.codigo || row?.batchCode || graph.edges.find(e=>e.parentId===String(id))?.parentCode || id);
}

function loteTraceSearchPOS(lote,graph){
  const id = loteTraceIdPOS(lote);
  const ids = new Set([...walkLoteTracePOS(graph,id,'parents'),...walkLoteTracePOS(graph,id,'children')]);
  const terms = [];
  for (const related of ids){
    const row = graph.records.get(related);
    terms.push(related,loteTraceCodePOS(graph,related),...batchCodeSearchTerms(loteTraceCodePOS(graph,related)),row?.sourceEventName,row?.sourceEventId);
    for (const item of (Array.isArray(row?.assignmentHistory) ? row.assignmentHistory : [])) terms.push(item.eventId,item.eventName);
    for (const item of (Array.isArray(row?.posAssignments?.entries) ? row.posAssignments.entries : [])) if (item) terms.push(item.eventId,item.eventName);
  }
  return terms.filter(Boolean).join(' ');
}

function appendLoteOriginChipPOS(line,lote){
  const origins = loteTraceOriginsPOS(lote);
  if (!origins.length) return;
  const names = origins.map(origin => {
    const parent = listView.byId.get(String(origin.parentLotId));
    return parent?.codigo || origin.parentLotCode || origin.parentLotId;
  });
  const chip = document.createElement('span');
  chip.className = 'chip chip--parent';
  chip.textContent = 'De: ' + names.join(' · ');
  chip.title = chip.textContent;
  line.appendChild(chip);
}

async function readLoteTracePOSData(){
  if (!window.indexedDB) throw new Error('No se pudo consultar POS.');
  return new Promise((resolve,reject) => {
    const request = window.indexedDB.open(A33_PRODUCTOS_DB_NAME);
    let finished = false;
    let connection, activeTransaction;
    const timer = setTimeout(()=>finish(new Error('La consulta de POS tardó demasiado.')),8000);
    const finish = (error,data) => {
      if (finished) return;
      finished = true; clearTimeout(timer);
      if (error && activeTransaction){ try { activeTransaction.abort(); } catch(_){} }
      if (connection) connection.close();
      if (error) reject(error); else resolve(data);
    };
    // Abortamos una apertura que implicaría crear o actualizar la base.
    request.onupgradeneeded = () => { request.transaction.abort(); };
    request.onerror = () => finish(new Error('No se pudo leer el historial de POS.'));
    request.onblocked = () => finish(new Error('POS está actualizando su base. Vuelve a consultar.'));
    request.onsuccess = () => {
      const database = request.result;
      if (finished){ database.close(); return; }
      connection = database;
      database.onversionchange = () => database.close();
      if (!database.objectStoreNames.contains('sales')){ finish(new Error('POS no tiene un registro de ventas disponible.')); return; }
      const names = ['sales','events'].filter(name=>database.objectStoreNames.contains(name));
      let transaction;
      try { transaction = database.transaction(names,'readonly'); activeTransaction=transaction; }
      catch(error){ finish(error); return; }
      const data = {sales:[],events:[],available:true};
      for (const name of names){
        const read = transaction.objectStore(name).getAll();
        read.onsuccess = () => { data[name] = read.result || []; };
      }
      transaction.oncomplete = () => finish(null,data);
      transaction.onerror = transaction.onabort = () => finish(new Error('No se completó la lectura de ventas de POS.'));
    };
  });
}

function loteTraceSaleDatePOS(sale){
  const date = String(sale.date || '').trim(), time = String(sale.time || '').trim();
  if (date) return date + (time ? ' ' + time : '');
  const raw = sale.createdAt || (/^\d{4}-\d\d-\d\dT/.test(time) ? time : '');
  if (!raw) return 'Sin fecha registrada';
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? String(raw) : parsed.toLocaleString('es-NI');
}

function loteTraceSaleTimestampPOS(sale){
  if (sale.date){
    const time = /^\d\d:\d\d/.test(String(sale.time || '')) ? String(sale.time) : '00:00';
    const parsed = Date.parse(String(sale.date) + 'T' + time);
    if (Number.isFinite(parsed)) return parsed;
  }
  const raw = sale.createdAt || sale.time;
  const parsed = typeof raw === 'number' ? raw : Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function buildLoteTraceSalesPOS(graph,sales){
  const byCode = new Map(), byLoad = new Map();
  const index = (map,key,id) => {
    if (!key) return;
    if (!map.has(key)) map.set(key,new Set());
    map.get(key).add(id);
  };
  for (const [id,lote] of graph.records){
    index(byCode,batchCodeIdentityKey(lote.codigo || lote.batchCode),id);
    index(byLoad,String(lote.assignedCargaId || ''),id);
    for (const entry of (Array.isArray(lote.assignmentHistory) ? lote.assignmentHistory : [])) index(byLoad,String(entry.loteCargaId || ''),id);
    for (const entry of (Array.isArray(lote.posAssignments?.entries) ? lote.posAssignments.entries : [])) if (entry) index(byLoad,String(entry.id || ''),id);
  }
  const rows = [], unresolved = [];
  for (const [position,sale] of sales.entries()){
    if (!sale || sale.deletedAt || sale.cancelledAt || sale.anulada === true) continue;
    const raw = [sale.loteAllocations,sale.lotAllocations,sale.lotTrace?.allocations,sale.economicSnapshot?.loteAllocations].find(rows=>Array.isArray(rows) && rows.length);
    const allocations = raw || [{...sale.economicSnapshot,...sale,...sale.lotTrace}];
    const grouped = new Map();
    const qtyTotal = Number(sale.qty ?? sale.cantidad);
    if (!Number.isFinite(qtyTotal) || !qtyTotal) continue;
    let attributed = 0;
    for (const allocation of allocations){
      if (!allocation) continue;
      const explicitId = String(allocation.loteId ?? allocation.lotId ?? '').trim();
      const code = batchCodeIdentityKey(allocation.loteCodigo ?? allocation.codigoLote ?? allocation.lotCode ?? allocation.batchCode);
      const carga = String(allocation.loteCargaId || '');
      const candidates = explicitId ? new Set([explicitId]) : (byLoad.get(carga) || byCode.get(code) || new Set());
      const qtyRaw = Number(allocation.qty ?? allocation.cantidad ?? (allocations.length === 1 ? Math.abs(qtyTotal) : NaN));
      if (!Number.isFinite(qtyRaw) || qtyRaw === 0) continue;
      const qty = Math.min(Math.abs(qtyRaw), Math.max(0,Math.abs(qtyTotal)-attributed));
      if (!qty) continue;
      attributed += qty;
      if (candidates.size !== 1){ if (code || carga) unresolved.push({saleId:sale.id,code,candidates:[...candidates]}); continue; }
      const loteId = [...candidates][0];
      grouped.set(loteId,(grouped.get(loteId) || 0) + qty);
    }
    for (const [loteId,qty] of grouped){
      rows.push({saleId:sale.id ?? 'sin-id-'+position,loteId,eventId:sale.eventId,eventName:sale.eventName || '',
        date:loteTraceSaleDatePOS(sale),timestamp:loteTraceSaleTimestampPOS(sale),productId:sale.productStableId || sale.productSnapshot?.productId || sale.productId || '',
        productName:sale.productNameSnapshot || sale.productName || sale.productSnapshot?.name || 'Producto histórico',
        qty:(sale.isReturn || qtyTotal < 0) ? -qty : qty,courtesy:!!sale.courtesy});
    }
  }
  return {rows,unresolved};
}

function buildLoteTraceReportPOS(lote,graph,data,matchedSales){
  const id = loteTraceIdPOS(lote), descendants = walkLoteTracePOS(graph,id,'children');
  const related = new Set(descendants);
  for (const child of descendants) for (const ancestor of walkLoteTracePOS(graph,child,'parents')) related.add(ancestor);
  const eventNames = new Map((data.events || []).map(e=>[String(e.id),e.name]));
  for (const record of graph.records.values()){
    for (const entry of (Array.isArray(record.posAssignments?.entries) ? record.posAssignments.entries : [])) if (entry?.eventName) eventNames.set(String(entry.eventId),entry.eventName);
    if (record.assignedEventName) eventNames.set(String(record.assignedEventId),record.assignedEventName);
    if (record.sourceEventName) eventNames.set(String(record.sourceEventId),record.sourceEventName);
    for (const event of (Array.isArray(record.assignmentHistory) ? record.assignmentHistory : [])) if (event.eventName) eventNames.set(String(event.eventId),event.eventName);
  }
  const eventName = key => key == null || key === '' ? 'Sin evento registrado' : (eventNames.get(String(key)) || ('Evento ' + key));
  const edges = graph.edges.filter(e=>related.has(e.parentId) && related.has(e.childId));
  const visits = [], seen = new Set();
  const visit = (lotId,eventId,at,type) => {
    if (eventId == null || eventId === '') return;
    const key = JSON.stringify([lotId,String(eventId),type,at || '']);
    if (seen.has(key)) return;
    seen.add(key); visits.push({loteId:lotId,eventId,eventName:eventName(eventId),at:at || '',type});
  };
  for (const lotId of related){
    const record = graph.records.get(lotId);
    if (!record) continue;
    for (const entry of (Array.isArray(record.assignmentHistory) ? record.assignmentHistory : [])) visit(lotId,entry.eventId,entry.at,entry.type === 'REVERSE_ASSIGN' ? 'Asignación reversada' : 'Carga al evento');
    if (!visits.some(v=>v.loteId===lotId && String(v.eventId)===String(record.assignedEventId) && v.type==='Carga al evento')) visit(lotId,record.assignedEventId,record.assignedAt,'Carga al evento');
    for (const entry of (Array.isArray(record.posAssignments?.entries) ? record.posAssignments.entries : [])){
      if (!entry) continue;
      const type = entry.reversed ? 'Asignación reversada' : 'Carga al evento';
      if (!visits.some(v => v.loteId === lotId && String(v.eventId) === String(entry.eventId) && v.type === type && v.at === (entry.at || ''))) visit(lotId,entry.eventId,entry.at,type);
    }
    for (const key of Object.keys(record.eventUsage || {})) if (!visits.some(v=>v.loteId===lotId && String(v.eventId)===key)) visit(lotId,key,'','Registro histórico de uso');
  }
  for (const edge of edges) visit(edge.childId,edge.eventId,edge.at,'Creación de sobrante');
  visits.sort((a,b)=>String(a.at || '9999').localeCompare(String(b.at || '9999')));
  const matched = matchedSales || buildLoteTraceSalesPOS(graph,data.sales || []);
  const sales = matched.rows.filter(row=>related.has(row.loteId)).map(row=>({...row,eventName:row.eventName || eventName(row.eventId),scope:row.loteId===id?'Este lote':'Lote vinculado'}));
  sales.sort((a,b)=>(a.timestamp ?? Infinity)-(b.timestamp ?? Infinity) || String(a.saleId).localeCompare(String(b.saleId)));
  const warnings = [];
  if (edges.some(edge=>edge.eventConflict)) warnings.push('Hay vínculos históricos con eventos de origen distintos para el mismo hijo; revisa sus registros.');
  if (!data.available) warnings.push(data.error || 'No se pudo consultar el detalle de ventas de POS.');
  if (data.available && !sales.some(row=>row.loteId===id) && Object.values(lote.eventUsage || {}).some(snapshot=>Number(snapshot?.soldTotal)>0)) warnings.push('Existe un resumen histórico de ventas sin detalle vinculado a este lote; no se inventan fechas ni cantidades.');
  if (matched.unresolved.some(row=>row.candidates.some(key=>related.has(key)))) warnings.push('Hay ventas históricas con código repetido: no se atribuyen a un lote sin un vínculo único.');
  if ([...related].some(key=>!graph.records.has(key))) warnings.push('Parte del recorrido conserva referencias a lotes que ya no están disponibles.');
  const visiting = new Set(), done = new Set();
  const cycle = key => {
    if (visiting.has(key)) return true;
    if (done.has(key)) return false;
    visiting.add(key);
    for (const edge of (graph.children.get(key) || [])) if (related.has(edge.childId) && cycle(edge.childId)) return true;
    visiting.delete(key); done.add(key); return false;
  };
  if ([...related].some(cycle)) warnings.push('Hay un vínculo circular en el histórico; se muestra una sola vez cada registro.');
  const lines = ['Orígenes y transferencias:'];
  if (!edges.length) lines.push('Sin transferencias registradas.');
  for (const edge of edges){
    const quantities = edge.products.map(p=>`${p.nombreSnapshot || p.Letra || p.productId || 'Producto'}: ${p.cantidad ?? p.unidades ?? p.qty ?? 'sin cantidad'}`).join(' · ');
    lines.push(`${loteTraceCodePOS(graph,edge.parentId)} → ${loteTraceCodePOS(graph,edge.childId)} · ${eventName(edge.eventId)} · ${edge.at ? formatDateTime(edge.at) : 'Sin fecha registrada'} · ${quantities || 'Sin cantidades históricas registradas'}`);
  }
  lines.push('Recorrido por eventos:');
  if (!visits.length) lines.push('Sin eventos registrados.');
  for (const row of visits) lines.push(`${loteTraceCodePOS(graph,row.loteId)} · ${row.eventName} · ${row.type} · ${row.at ? formatDateTime(row.at) : 'Sin fecha registrada'}`);
  lines.push('Ventas de este lote:');
  const direct = sales.filter(row=>row.scope==='Este lote');
  if (data.available && !direct.length) lines.push('No hay ventas con un vínculo de lote registrado en POS.');
  const saleLine = row => `${row.qty < 0 ? 'Devolución' : row.courtesy ? 'Cortesía' : 'Venta'} ${row.saleId} · ${row.date} · ${row.eventName} · Lote ${loteTraceCodePOS(graph,row.loteId)} · ${row.productName} · ${Math.abs(row.qty)} unidad(es)`;
  direct.forEach(row=>lines.push(saleLine(row)));
  lines.push('Ventas de lotes vinculados:');
  lines.push('Las cantidades corresponden al lote vendido indicado; no se suman como ventas de este lote.');
  const linked = sales.filter(row=>row.scope!=='Este lote');
  if (data.available && !linked.length) lines.push('Sin ventas vinculadas registradas.');
  linked.forEach(row=>lines.push(saleLine(row)));
  warnings.forEach(message=>lines.push(message));
  return {id,related,edges,visits,sales,warnings,lines};
}

function buildLoteTraceExportSheetsPOS(graph,data){
  const transfers = [['Lote origen','Lote hijo','Evento origen','Fecha transferencia','Producto','productId','Unidades','Costo unitario','Costo total']];
  const visits = [['Lote','Evento','Movimiento','Fecha']];
  const sales = [['Venta ID','Fecha','Evento','Lote vendido','Producto','productId','Movimiento','Unidades']];
  const warnings = new Set();
  const matchedSales = buildLoteTraceSalesPOS(graph,data.sales || []);
  const eventNames = new Map((data.events || []).map(e=>[String(e.id),e.name]));
  const visitsSeen = new Set();
  for (const lote of graph.records.values()){
    const report = buildLoteTraceReportPOS(lote,graph,data,matchedSales);
    for (const row of report.visits){
      const key = JSON.stringify([row.loteId,String(row.eventId),row.type,row.at]);
      if (visitsSeen.has(key)) continue;
      visitsSeen.add(key);
      visits.push([batchCodeExcelText(loteTraceCodePOS(graph,row.loteId)),row.eventName,row.type,row.at || 'Sin fecha registrada']);
    }
    report.warnings.forEach(warning=>warnings.add(warning));
  }
  for (const edge of graph.edges){
    const name = eventNames.get(String(edge.eventId)) || graph.records.get(edge.childId)?.sourceEventName || String(edge.eventId || 'Sin evento registrado');
    const products = edge.products.length ? edge.products : [{}];
    for (const item of products) transfers.push([batchCodeExcelText(loteTraceCodePOS(graph,edge.parentId)),batchCodeExcelText(loteTraceCodePOS(graph,edge.childId)),name,
      edge.at || 'Sin fecha registrada',item.nombreSnapshot || item.Letra || item.productId || '',item.productId || '',item.cantidad ?? item.unidades ?? item.qty ?? '',item.costoUnitario ?? '',item.costoTotal ?? '']);
  }
  // Cada venta aparece únicamente bajo el lote efectivamente vendido.
  for (const row of matchedSales.rows){
    if (!graph.records.has(row.loteId)) continue;
    sales.push([String(row.saleId),row.date,row.eventName || eventNames.get(String(row.eventId)) || String(row.eventId || ''),
      batchCodeExcelText(loteTraceCodePOS(graph,row.loteId)),row.productName,String(row.productId),row.qty < 0 ? 'Devolución' : row.courtesy ? 'Cortesía' : 'Venta',row.qty]);
  }
  const notes = [['Información'],['Las cantidades de venta corresponden al lote vendido; no se repiten bajo sus orígenes.'],
    ...[...warnings].map(warning=>[warning])];
  return [{name:'Transferencias',rows:transfers},{name:'Eventos',rows:visits},{name:'Ventas por lote',rows:sales},{name:'Avisos trazabilidad',rows:notes}];
}

async function appendLoteTraceDetailPOS(lote){
  const dialog = $('lote-detail-dialog'), body = $('lote-detail-body');
  if (!dialog || !body) return;
  const sequence = ++loteTraceDetailSequencePOS;
  const section = document.createElement('section'); section.className='lote-detail-section'; section.dataset.loteTrace='';
  const loading = document.createElement('p'); loading.textContent='Consultando recorrido y ventas…';section.appendChild(loading);body.insertBefore(section,body.children[1] || null);
  const exportButton = $('lote-detail-export'); if (exportButton) exportButton.disabled=true;
  let data;
  try { data = await readLoteTracePOSData(); }
  catch(error){ data={available:false,sales:[],events:[],error:error.message}; }
  if (sequence !== loteTraceDetailSequencePOS || !dialog.open) return;
  try{
    const graph = buildLoteTraceGraphPOS(getLotesForExcelExport(loadLotes(),loadArchivedLotes()).map(entry=>entry.lote));
    if (!graph.records.has(loteTraceIdPOS(lote))) graph.records.set(loteTraceIdPOS(lote),lote);
    const report = buildLoteTraceReportPOS(lote,graph,data);
    section.replaceChildren();
    for (const line of report.lines){
      const node = document.createElement(line.endsWith(':') ? 'h4' : 'p'); node.textContent=line; section.appendChild(node);
    }
  }catch(error){
    section.replaceChildren();
    const message = document.createElement('p');message.textContent='No se pudo completar el recorrido. Vuelve a consultar el detalle.';section.appendChild(message);
    console.warn('Consulta de trazabilidad de Lotes',error);
  }finally{
    if (exportButton) exportButton.disabled=false;
  }
}

function showLoteDetails(lote) {
  const lines = [];
  const st = effectiveLoteStatus(lote);
  const displaySt = getLoteDisplayStatus(lote);
  lines.push(`Lote: ${lote.codigo || ""}`);
  lines.push(`Estado: ${displaySt}`);

  const evName = lote.posAssignments != null ? loteAssignmentEventNames(lote) : (lote.assignedEventName || "").toString().trim();
  if (lote.posAssignments != null) appendLoteAssignmentDetail(lines,lote);
  if (evName) lines.push(`Evento asignado: ${evName}`);

  if (lote.closedAt) {
    try {
      const d = new Date(lote.closedAt);
      lines.push(`Cerrado: ${Number.isNaN(d.getTime()) ? lote.closedAt : d.toLocaleString('es-NI')}`);
    } catch {
      lines.push(`Cerrado: ${lote.closedAt}`);
    }
  }

  // Reverso de asignación (airbag anti-errores)
  if (lote.reversedAt) {
    try {
      const d = new Date(lote.reversedAt);
      lines.push(`Reversado: ${Number.isNaN(d.getTime()) ? lote.reversedAt : d.toLocaleString('es-NI')}`);
    } catch {
      lines.push(`Reversado: ${lote.reversedAt}`);
    }
    const rr = (lote.reversedReason || '').toString().trim();
    if (rr) lines.push(`Motivo: ${rr}`);
  }

  // Trazabilidad (lote hijo / sobrante)
  const parentId = (lote.parentLotId || "").toString().trim();
  if (parentId) {
    const all = loadLotes();
    const parent = all.find(l => l && String(l.id) === parentId) || null;
    const pcode = parent ? (parent.codigo || parent.name || parent.nombre || parentId) : parentId;
    lines.push(`Sobrante de: ${pcode}`);
  }
  const srcEv = (lote.sourceEventName || lote.sourceEventId || "").toString().trim();
  if (srcEv) lines.push(`Evento origen: ${srcEv}`);

  lines.push("");
  lines.push(`Fecha de elaboración: ${formatDate(lote.fecha) || 'Sin fecha registrada'}`);
  lines.push(`Fecha de caducidad: ${formatDate(lote.caducidad) || 'Sin fecha registrada'}`);
  lines.push("");
  lines.push("Volúmenes (ml):");
  lines.push(`  Total: ${lote.volTotal || "0"}`);
  lines.push(`  Vino: ${lote.volVino || "0"}`);
  lines.push(`  Vodka: ${lote.volVodka || "0"}`);
  lines.push(`  Jugo: ${lote.volJugo || "0"}`);
  lines.push(`  Sirope: ${lote.volSirope || "0"}`);
  lines.push(`  Agua: ${lote.volAgua || "0"}`);
  lines.push("");
  lines.push("Productos del lote:");
  const productosCreados = formatLoteProductSummary(lote, { includeLegacy: true, useRemaining: false });
  lines.push(`  ${productosCreados || 'Sin unidades registradas'}`);
  const productosRestantes = formatLoteProductSummary(lote, { includeLegacy: true, useRemaining: true });
  if (productosRestantes && productosRestantes !== productosCreados) {
    lines.push(`  Restante: ${productosRestantes}`);
  }
  const salidaPOSResumen = formatPOSAvailabilitySummary(lote);
  if (salidaPOSResumen) {
    lines.push('');
    lines.push(loteDetailPOSHeading);
    lines.push(`  ${salidaPOSResumen}`);
  }
  if (lote.notas) {
    lines.push("");
    lines.push("Notas:");
    lines.push(lote.notas);
  }
  openLoteDetailModal('Detalle de lote', lines);
  appendLoteTraceDetailPOS(lote);
}

function clearForm() {
  const form = $("lote-form");
  form.reset();
  // Los campos históricos no forman parte del formulario operativo.
  updateLegacyProductFieldsUI();
  const today = new Date().toISOString().slice(0, 10);
  $("fecha").value = today;
  $("caducidad").value = calculateCaducidad(today);
  editingId = null;
  editingCtx = null;
  renderDynamicProductInputs(null);
  $("save-btn").textContent = "Guardar lote";
}

function productionCriticalSignature(lote){
  const p = lote && typeof lote === 'object' ? lote : {};
  const products = normalizeDynamicLoteItems(p.productosProducidos)
    .map((item) => ({
      productId:String(item.productId || '').trim(),
      cantidad:normalizeQtyValue(item.cantidad ?? item.unidades),
      envaseId:String(item.envaseId || '').trim(),
      tapaId:String(item.tapaId || '').trim()
    }))
    .sort((a,b) => a.productId.localeCompare(b.productId));
  return JSON.stringify({
    codigo:canonicalBatchCode(p.codigo || p.batchCode || ''),
    fecha:formatDate(p.fecha || ''),
    volVino:coerceFiniteNumberString(p.volVino,'0'),
    volVodka:coerceFiniteNumberString(p.volVodka,'0'),
    volJugo:coerceFiniteNumberString(p.volJugo,'0'),
    volSirope:coerceFiniteNumberString(p.volSirope,'0'),
    volAgua:coerceFiniteNumberString(p.volAgua,'0'),
    products
  });
}

function readFormData() {
  const fecha = $("fecha").value;
  const codigo = $("codigo").value.trim();
  const batchCode = canonicalBatchCode(codigo);

  if (!fecha || !codigo) {
    window.A33Notice.alert("Fecha y código de lote son obligatorios.");
    return null;
  }

  const codeMeta = batchCodeMetadata(batchCode);
  const data = {
    id: editingId || `lote_${Date.now()}`,
    // Identidad estable (nuevo) + código canónico sin destruir las x minúsculas.
    loteId: editingId ? undefined : (batchCode ? `batch_${batchCode}` : undefined),
    batchCode: batchCode || undefined,
    codigoLoteData: codeMeta || undefined,
    fecha: formatDate(fecha),
    codigo: batchCode || codigo,
    caducidad: $("caducidad").value || calculateCaducidad(fecha),

    volTotal: $("volTotal").value || "",
    volVino: $("volVino").value || "",
    volVodka: $("volVodka").value || "",
    volJugo: $("volJugo").value || "",
    volSirope: $("volSirope").value || "",
    volAgua: $("volAgua").value || "",


    notas: $("notas").value.trim(),
  };

  const productosProducidos = buildProducedItemsFromForm(data);
  if (productosProducidos === null) return null;
  data.productosProducidos = productosProducidos;
  if (!productosProducidos.length){
    window.A33Notice.alert('Indica al menos un producto fabricable de Catálogos para guardar el lote.');
    return null;
  }
  if (productosProducidos.length){
    data.productosProducidosSchema = 1;
    data.contratoLotesDinamicos = {
      schema: 1,
      fuente: 'lotes-manual',
      campos: ['productId','nombreSnapshot','Letra','cantidad','cantidadDisponible','loteId','loteCodigo','envaseId','tapaId','fecha','codigo','costoUnitario','costoTotal']
    };
  }

  // Estado inicial (compatibilidad). Solo para lotes nuevos.
  if (!editingId){
    data.status = "DISPONIBLE";
    data.availabilityState = "DISPONIBLE";
    data.availabilityUpdatedAt = new Date().toISOString();
    data.assignedEventId = null;
    data.assignedEventName = "";
    data.assignedAt = null;
  }

  // Mantener createdAt estable (no borrarlo al editar). Agregamos updatedAt opcional.
  if (!editingId) {
    data.createdAt = new Date().toISOString();
  } else {
    data.updatedAt = new Date().toISOString();
  }

  return data;
}

function populateForm(lote) {
  $("fecha").value = formatDate(lote.fecha);
  $("codigo").value = lote.codigo || "";
  $("caducidad").value = formatDate(lote.caducidad);

  $("volTotal").value = lote.volTotal || "";
  $("volVino").value = lote.volVino || "";
  $("volVodka").value = lote.volVodka || "";
  $("volJugo").value = lote.volJugo || "";
  $("volSirope").value = lote.volSirope || "";
  $("volAgua").value = lote.volAgua || "";


  $("notas").value = lote.notas || "";

  editingId = lote.id;
  renderDynamicProductInputs(lote);

  // Contexto de edición (Etapa 2): detectar cambios externos del MISMO lote
  try {
    const { meta } = readLotesAndMetaFresh();
    editingCtx = {
      id: String(lote.id),
      metaRev: meta && typeof meta.rev === 'number' ? meta.rev : 0,
      metaUpdatedAt: meta && meta.updatedAt ? String(meta.updatedAt) : null,
      baseRecord:JSON.parse(JSON.stringify(lote)), fingerprint: nonEditableFingerprint(lote)
    };
  } catch (_){
    editingCtx = { id: String(lote.id), metaRev: 0, metaUpdatedAt: null, baseRecord:JSON.parse(JSON.stringify(lote)), fingerprint: nonEditableFingerprint(lote) };
  }
  $("save-btn").textContent = "Actualizar lote";
}

function buildLoteRow(lote){
  const tr = document.createElement("tr");

  // Estado y snapshot canónico por evento (para doble línea: Creado + Parcial/restante)
  const st = effectiveLoteStatus(lote);
  const eid = (lote?.assignedEventId != null) ? String(lote.assignedEventId).trim() : "";
  const sem = st === "EN_EVENTO" ? getLoteSemaforoState(lote) : "";
  const eu = (lote && typeof lote.eventUsage === "object" && !Array.isArray(lote.eventUsage)) ? lote.eventUsage : null;
  const snap = (eu && eid) ? eu[eid] : null;
  const remainingByKey = lote.posAssignments != null ? (getSnapshotRemainingInfo(lote).hasLetter ? getSnapshotRemainingInfo(lote).remainingByLetter : null) : ((snap && typeof snap === "object" && snap.remainingByKey && typeof snap.remainingByKey === "object") ? snap.remainingByKey : null);
  const showRemainingLine = (st === "EN_EVENTO" && sem === "PARCIAL" && !!remainingByKey);
  const createdByLetter = getLoteCreatedQuantitiesByLetter(lote);

  const labels = ["Fecha","Código","Vol. ML","P","M","D","L","G","Caducidad"];

  const fields = [
    formatDate(lote.fecha),
    lote.codigo || "",
    lote.volTotal || "",
    displayQtyFromMap(createdByLetter, "P", lote.pulso ?? ""),
    displayQtyFromMap(createdByLetter, "M", lote.media ?? ""),
    displayQtyFromMap(createdByLetter, "D", lote.djeba ?? ""),
    displayQtyFromMap(createdByLetter, "L", lote.litro ?? ""),
    displayQtyFromMap(createdByLetter, "G", lote.galon ?? ""),
    formatDate(lote.caducidad),
  ];

  fields.forEach((value, idx) => {
    const td = document.createElement("td");
    td.setAttribute('data-label', labels[idx] || '');

    // idx: 0 Fecha, 1 Código, 2 VolTotal, 3 Pulso, 4 Media, 5 Djeba, 6 Litro, 7 Galón, 8 Caducidad
    if (idx === 1) {
      td.classList.add("lote-codecell");

      const codeText = document.createElement("div");
      codeText.className = "lote-code-text";
      codeText.textContent = value;
      td.appendChild(codeText);

      const line = document.createElement("div");
      line.className = "lote-status-line";

      const displaySt = st === 'EN_EVENTO' && sem === 'VENDIDO' ? 'VENDIDO' : st;
      const stChip = document.createElement("span");
      stChip.className =
        "chip " +
        (displaySt === "VENDIDO"
          ? "chip--sold"
          : displaySt === "DISPONIBLE"
          ? "chip--available"
          : displaySt === "EN_EVENTO"
          ? "chip--in-event"
          : "chip--closed");
      stChip.textContent = displaySt === "EN_EVENTO" ? "EN EVENTO" : displaySt;
      line.appendChild(stChip);

      // Mientras exista disponible, conservar EN EVENTO + PARCIAL.
      // Al agotarse todo, el estado visible único pasa a VENDIDO (verde).
      if (st === "EN_EVENTO" && sem !== "VENDIDO") {
        if (showRemainingLine) {
          const br = document.createElement("span");
          br.className = "chip-break";
          br.setAttribute("aria-hidden", "true");
          line.appendChild(br);
        }

        const semChip = document.createElement("span");
        semChip.className = "chip chip--partial";
        semChip.textContent = "PARCIAL";
        line.appendChild(semChip);
      }

      // Lote hijo / SOBRANTE (trazabilidad)
      const isChild = !!lote.parentLotId || String(lote.loteType || '').trim().toUpperCase() === 'SOBRANTE';
      if (isChild){
        const childChip = document.createElement('span');
        childChip.className = 'chip chip--child';
        childChip.textContent = String(lote.loteType || '').trim().toUpperCase() === 'SOBRANTE' ? 'SOBRANTE' : 'HIJO';
        line.appendChild(childChip);

        appendLoteOriginChipPOS(line,lote);
      }

      if (lote.posAssignments == null && (st === "EN_EVENTO" || st === "CERRADO")) {
        const evName = (lote.assignedEventName || "").toString().trim();
        if (evName) {
          const evChip = document.createElement("span");
          evChip.className = "chip chip--event";
          evChip.textContent = "Evento: " + evName;
          evChip.title = evName;
          line.appendChild(evChip);
        }
      }

      if (lote.posAssignments != null) appendLoteAssignmentChips(line,lote);
      appendDynamicProductChips(line, lote, false);

      td.appendChild(line);
      tr.appendChild(td);
      return;
    }

    // Columnas de presentaciones: doble línea cuando el lote está PARCIAL y existe snapshot
    if (idx >= 3 && idx <= 7 && showRemainingLine) {
      const k = ["P", "M", "D", "L", "G"][idx - 3];
      const createdSpan = document.createElement("span");
      createdSpan.textContent = String(value ?? "");

      const remVal = hasOwnA33(remainingByKey, k) ? remainingByKey[k] : 0;
      const remainingSpan = document.createElement("span");
      remainingSpan.className = "qty-remaining";
      remainingSpan.textContent = String(remVal ?? "0");

      const stack = document.createElement("div");
      stack.className = "qty-stack";
      stack.appendChild(createdSpan);
      stack.appendChild(remainingSpan);

      td.appendChild(stack);
    } else if (idx === 8) {
      // caducidad: mostrar fecha + badge si vencido
      const dateStr = String(value ?? '');
      const dateSpan = document.createElement('span');
      dateSpan.textContent = dateStr;
      td.appendChild(dateSpan);

      if (dateStr) {
        const today = new Date().toISOString().slice(0, 10);
        if (dateStr < today) {
          const b = document.createElement('span');
          b.className = 'badge';
          b.style.marginLeft = '6px';
          b.textContent = 'Vencido';
          td.appendChild(b);
        }
      }
    } else {
      td.textContent = value;
    }

    if (idx >= 3 && idx <= 7) td.classList.add("col-producto-abbr");

    tr.appendChild(td);
  });

  const actionsTd = document.createElement("td");
  actionsTd.className = "actions-cell";
  actionsTd.setAttribute('data-label', 'Acciones');

  const actionsWrap = document.createElement("div");
  actionsWrap.className = "acciones";

  const viewBtn = document.createElement("button");
  viewBtn.type = "button";
  viewBtn.textContent = "Ver";
  viewBtn.title = "Ver";
  viewBtn.setAttribute("aria-label", "Ver");
  viewBtn.className = "btn icon";
  viewBtn.dataset.action = 'view';
  viewBtn.dataset.id = stableLoteRecordId(lote);

  const editBtn = document.createElement("button");
  editBtn.type = "button";
  editBtn.textContent = "Editar";
  editBtn.title = "Editar";
  editBtn.setAttribute("aria-label", "Editar");
  editBtn.className = "btn secondary icon";
  editBtn.dataset.action = 'edit';
  editBtn.dataset.id = stableLoteRecordId(lote);

  const deleteBtn = document.createElement("button");
  deleteBtn.type = "button";
  deleteBtn.textContent = effectiveLoteStatus(lote) === 'DISPONIBLE' ? "Anular" : "Borrar";
  deleteBtn.title = deleteBtn.textContent;
  deleteBtn.setAttribute("aria-label", deleteBtn.textContent);
  deleteBtn.className = "btn danger icon";
  deleteBtn.dataset.action = 'delete';
  deleteBtn.dataset.id = stableLoteRecordId(lote);

  actionsWrap.appendChild(viewBtn);
  actionsWrap.appendChild(editBtn);
  actionsWrap.appendChild(deleteBtn);

  actionsTd.appendChild(actionsWrap);
  tr.appendChild(actionsTd);

  return tr;
}

function buildLoteCard(lote){
  const card = document.createElement('div');
  card.className = 'lote-card';
  card.setAttribute('role','listitem');

  const st = effectiveLoteStatus(lote);
  const eid = (lote?.assignedEventId != null) ? String(lote.assignedEventId).trim() : '';
  const sem = st === 'EN_EVENTO' ? getLoteSemaforoState(lote) : '';
  const eu = (lote && typeof lote.eventUsage === 'object' && !Array.isArray(lote.eventUsage)) ? lote.eventUsage : null;
  const snap = (eu && eid) ? eu[eid] : null;
  const remainingByKey = lote.posAssignments != null ? (getSnapshotRemainingInfo(lote).hasLetter ? getSnapshotRemainingInfo(lote).remainingByLetter : null) : ((snap && typeof snap === 'object' && snap.remainingByKey && typeof snap.remainingByKey === 'object') ? snap.remainingByKey : null);
  const showRemainingLine = (st === 'EN_EVENTO' && sem === 'PARCIAL' && !!remainingByKey);
  const createdByLetter = getLoteCreatedQuantitiesByLetter(lote);

  const head = document.createElement('div');
  head.className = 'lote-card-head';

  const dateEl = document.createElement('div');
  dateEl.className = 'lote-card-date';
  dateEl.textContent = formatDate(lote.fecha);

  const codeEl = document.createElement('div');
  codeEl.className = 'lote-card-code';
  codeEl.textContent = (lote.codigo || '').toString();
  codeEl.title = codeEl.textContent;

  head.appendChild(dateEl);
  head.appendChild(codeEl);
  card.appendChild(head);

  // Chips de estado/evento
  const line = document.createElement('div');
  line.className = 'lote-status-line';

  const displaySt = st === 'EN_EVENTO' && sem === 'VENDIDO' ? 'VENDIDO' : st;
  const stChip = document.createElement('span');
  stChip.className = 'chip ' + (displaySt === 'VENDIDO' ? 'chip--sold' : displaySt === 'DISPONIBLE' ? 'chip--available' : displaySt === 'EN_EVENTO' ? 'chip--in-event' : 'chip--closed');
  stChip.textContent = displaySt === 'EN_EVENTO' ? 'EN EVENTO' : displaySt;
  line.appendChild(stChip);

  if (st === 'EN_EVENTO' && sem !== 'VENDIDO'){
    if (showRemainingLine){
      const br = document.createElement('span');
      br.className = 'chip-break';
      br.setAttribute('aria-hidden','true');
      line.appendChild(br);
    }
    const semChip = document.createElement('span');
    semChip.className = 'chip chip--partial';
    semChip.textContent = 'PARCIAL';
    line.appendChild(semChip);
  }

  // Lote hijo / SOBRANTE
  const isChild = !!lote.parentLotId || String(lote.loteType || '').trim().toUpperCase() === 'SOBRANTE';
  if (isChild){
    const childChip = document.createElement('span');
    childChip.className = 'chip chip--child';
    childChip.textContent = String(lote.loteType || '').trim().toUpperCase() === 'SOBRANTE' ? 'SOBRANTE' : 'HIJO';
    line.appendChild(childChip);

    appendLoteOriginChipPOS(line,lote);
  }

  if (lote.posAssignments == null && (st === 'EN_EVENTO' || st === 'CERRADO')){
    const evName = (lote.assignedEventName || '').toString().trim();
    if (evName){
      const evChip = document.createElement('span');
      evChip.className = 'chip chip--event';
      evChip.textContent = 'Evento: ' + evName;
      evChip.title = evName;
      line.appendChild(evChip);
    }
  }

  if (lote.posAssignments != null) appendLoteAssignmentChips(line,lote);
  appendDynamicProductChips(line, lote, false);
  card.appendChild(line);

  // Mini grid
  const grid = document.createElement('div');
  grid.className = 'lote-card-grid';

  const mk = (key, valNodeOrText) => {
    const box = document.createElement('div');
    box.className = 'mini-kpi';
    const k = document.createElement('div');
    k.className = 'mini-kpi-key';
    k.textContent = String(key);
    const v = document.createElement('div');
    v.className = 'mini-kpi-val';
    if (valNodeOrText && typeof valNodeOrText === 'object' && valNodeOrText.nodeType){
      v.appendChild(valNodeOrText);
    } else {
      v.textContent = String(valNodeOrText ?? '');
    }
    box.appendChild(k);
    box.appendChild(v);
    return box;
  };

  const qtyStack = (created, remaining) => {
    const stack = document.createElement('div');
    stack.className = 'qty-stack';
    const a = document.createElement('span');
    a.textContent = String(created ?? '');
    stack.appendChild(a);
    if (remaining != null){
      const b = document.createElement('span');
      b.className = 'qty-remaining';
      b.textContent = String(remaining ?? '0');
      stack.appendChild(b);
    }
    return stack;
  };

  grid.appendChild(mk('Vol', String(lote.volTotal || '')));

  const keys = legacyLettersForLoteCard(lote);
  const fallbackVals = { P: lote.pulso, M: lote.media, D: lote.djeba, L: lote.litro, G: lote.galon };
  for (const key of keys){
    const createdVal = displayQtyFromMap(createdByLetter, key, fallbackVals[key] ?? '');
    if (showRemainingLine){
      const rem = hasOwnA33(remainingByKey, key) ? remainingByKey[key] : 0;
      grid.appendChild(mk(key, qtyStack(createdVal, formatQtyForDisplay(rem))));
    } else {
      grid.appendChild(mk(key, createdVal));
    }
  }

  const extraItems = getLoteProducedItems(lote, { useRemaining: true }).filter((item) => item && item.letra && item.legacy !== true);
  for (const item of extraItems) {
    const val = Number(item.cantidad ?? item.unidades);
    if (Number.isFinite(val) && val > 0) grid.appendChild(mk(item.letra, formatQtyForDisplay(val)));
  }

  const cadStr = formatDate(lote.caducidad);
  const cadWrap = document.createElement('div');
  cadWrap.className = 'lote-card-expiry-value';
  const cadTxt = document.createElement('span');
  cadTxt.textContent = cadStr;
  cadWrap.appendChild(cadTxt);
  if (cadStr){
    const today = new Date().toISOString().slice(0,10);
    if (cadStr < today){
      const b = document.createElement('span');
      b.className = 'badge';
      b.textContent = 'Vencido';
      cadWrap.appendChild(b);
    }
  }
  const expiry = mk('Cad', cadWrap);
  expiry.classList.add('lote-card-expiry');
  grid.appendChild(expiry);

  const notesText = lote.notas?.trim();
  if (notesText){
    const notes = mk('Notas', notesText);
    notes.classList.add('lote-card-notes');
    grid.appendChild(notes);
  }

  card.appendChild(grid);

  // Acciones
  const actions = document.createElement('div');
  actions.className = 'lote-card-actions';

  const mkBtn = (txt, title, cls, action) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = txt;
    b.title = title;
    b.setAttribute('aria-label', title);
    b.className = cls;
    b.dataset.action = action;
    b.dataset.id = stableLoteRecordId(lote);
    return b;
  };

  actions.appendChild(mkBtn('Ver','Ver','btn icon','view'));
  actions.appendChild(mkBtn('Editar','Editar','btn secondary icon','edit'));
  const deleteLabel = effectiveLoteStatus(lote) === 'DISPONIBLE' ? 'Anular' : 'Borrar';
  actions.appendChild(mkBtn(deleteLabel,deleteLabel,'btn danger icon','delete'));

  card.appendChild(actions);

  return card;
}

function refreshListCacheIfNeeded(force){
  let fresh;
  try{
    fresh = readLotesAndMetaFresh();
  }catch(_){
    fresh = { lotes: [], meta: { rev: 0 } };
  }
  const meta = fresh && fresh.meta ? fresh.meta : {};
  const rev = (meta && typeof meta.rev === 'number') ? meta.rev : 0;

  if (!force && listView.metaRev === rev && Array.isArray(listView.allSorted) && listView.allSorted.length){
    return;
  }

  const lotes = Array.isArray(fresh.lotes) ? fresh.lotes : [];

  const sorted = [...lotes].sort(compareLotesNewestFirst);

  listView.metaRev = rev;
  listView.allSorted = sorted;
  listView.byId = new Map();
  sorted.forEach((lote) => {
    loteRecordIdentityCandidates(lote).forEach((identity) => listView.byId.set(identity, lote));
  });

  // Índice de búsqueda simple (lowercase) para filtrar rápido
  const idx = new Map();
  const traceGraph = buildLoteTraceGraphPOS(getLotesForExcelExport(sorted,loadArchivedLotes()).map(entry=>entry.lote));
  for (const l of sorted){
    const id = stableLoteRecordId(l);
    const dynamicSearch = getLoteProducedItems(l, { useRemaining: false })
      .map((item) => `${item.letra || ''} ${item.nombre || ''} ${item.productId || ''}`.trim())
      .filter(Boolean)
      .join(' ');
    const visibleCode = canonicalBatchCode(l?.codigo || l?.batchCode || l?.code || '');
    const s = [
      ...batchCodeSearchTerms(visibleCode), visibleCode, batchCodeIdentityKey(visibleCode), l?.codigo, l?.batchCode,
      l?.loteId, l?.id, l?.operationId, l?.productionOperationId,
      l?.fecha, l?.caducidad, l?.assignedEventName, ...(l?.posAssignments ? [loteAssignmentEventNames(l)] : []), l?.status, l?.loteType, l?.parentLotId,
      dynamicSearch, loteTraceSearchPOS(l,traceGraph)
    ].filter(Boolean).join(' ').toLowerCase();
    idx.set(id, s);
  }
  listView.searchIndex = idx;
}

function applyListFilter(){
  const q = (listView.query || '').toString().trim().toLowerCase();
  listView.filtered = listView.allSorted.filter((lote) => {
    if (getLoteDisplayStatus(lote) === 'VENDIDO') return false;
    return !q || (listView.searchIndex.get(stableLoteRecordId(lote)) || '').includes(q);
  });

  // Totales sobre el conjunto filtrado (no solo la página)
  listView.totals = computeRemainingTotals(listView.filtered);
  updateTotalsBarUI(listView.totals);
}

function setListMetaUI(){
  const metaEl = $("list-meta");
  if (!metaEl) return;
  const total = Array.isArray(listView.filtered) ? listView.filtered.length : 0;
  const shown = Math.min(listView.rendered, total);
  const q = (listView.query || '').toString().trim();
  metaEl.textContent = q ? `Mostrando ${shown} de ${total} · filtro: \"${q}\"` : `Mostrando ${shown} de ${total}`;
}

function updateLoadMoreUI(){
  const btn = $("load-more-btn");
  if (!btn) return;
  const total = Array.isArray(listView.filtered) ? listView.filtered.length : 0;
  const remaining = Math.max(0, total - listView.rendered);
  const canMore = remaining > 0;

  btn.style.display = canMore ? 'inline-flex' : 'none';
  btn.disabled = !canMore;
  if (canMore){
    const step = Math.min(listView.pageSize, remaining);
    btn.textContent = `Cargar ${step} más`;
  }
}

function renderTable(opts){
  const options = opts && typeof opts === 'object' ? opts : {};
  const reset = options.reset !== false && !options.append;
  const append = !!options.append;
  const forceRefresh = !!options.forceRefresh;

  const table = $("lotes-table");
  const cards = $("lotes-cards");
  const useCards = !!(cards && isCardMode());

  const tbody = table ? table.querySelector('tbody') : null;

  refreshListCacheIfNeeded(forceRefresh);

  const clearContainers = () => {
    if (tbody) tbody.innerHTML = '';
    if (cards) cards.innerHTML = '';
  };

  const renderMessage = (msg) => {
    if (useCards && cards){
      cards.innerHTML = '';
      const div = document.createElement('div');
      div.textContent = msg;
      div.style.textAlign = 'center';
      div.style.padding = '0.8rem';
      div.style.color = 'var(--color-text-muted)';
      cards.appendChild(div);
      return;
    }
    if (!tbody) return;
    tbody.innerHTML = '';
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 10;
    cell.textContent = msg;
    cell.style.textAlign = 'center';
    cell.style.padding = '0.8rem';
    row.appendChild(cell);
    tbody.appendChild(row);
  };

  // No hay data
  if (!listView.allSorted.length){
    listView.filtered = [];
    listView.wanted = listView.pageSize;
    listView.rendered = 0;
    updateTotalsBarUI(computeRemainingTotals([]));
    clearContainers();
    renderMessage('No hay lotes registrados todavía.');
    updateLegacyTableColumnVisibility([]);
    setListMetaUI();
    updateLoadMoreUI();
    return;
  }

  if (reset){
    listView.wanted = listView.pageSize;
    listView.rendered = 0;
    applyListFilter();
    clearContainers();
  }

  if (append){
    listView.wanted = Math.min(listView.filtered.length, listView.wanted + listView.pageSize);
  }

  // Filtrado vacío
  if (!listView.filtered.length){
    updateTotalsBarUI(computeRemainingTotals([]));
    clearContainers();
    renderMessage(listView.query ? 'No hay lotes que coincidan con la búsqueda.' : 'No hay lotes en la lista principal. Consulta el Histórico.');
    updateLegacyTableColumnVisibility([]);
    listView.rendered = 0;
    setListMetaUI();
    updateLoadMoreUI();
    return;
  }

  const target = Math.min(listView.filtered.length, listView.wanted);

  const frag = document.createDocumentFragment();
  for (let i = listView.rendered; i < target; i++){
    const item = listView.filtered[i];
    frag.appendChild(useCards ? buildLoteCard(item) : buildLoteRow(item));
  }

  if (useCards && cards){
    cards.appendChild(frag);
  } else if (tbody){
    tbody.appendChild(frag);
  }

  listView.rendered = target;
  updateLegacyTableColumnVisibility(listView.filtered.slice(0, target));
  setListMetaUI();
  updateLoadMoreUI();
}

function getLotesForExcelExport(current, archived){
  const seen = new Set();
  const rows = [];
  // El registro vigente prevalece si una eliminación no llegó a completarse.
  const entries = [
    ...current.map(lote => ({ lote, eliminado:false })),
    ...[...archived].sort((a,b) => (toTimestamp(b?.deletedAt) || 0) - (toTimestamp(a?.deletedAt) || 0))
      .map(lote => ({ lote, eliminado:true })),
  ];
  for (const entry of entries){
    const lote = entry.lote;
    if (!lote || typeof lote !== 'object') continue;
    const ids = [lote.originalId, lote.id, lote.loteId].map(id => String(id ?? '').trim()).filter(Boolean);
    const keys = ids.length ? ids.map(id => 'id:' + id)
      : [batchCodeIdentityKey(lote.codigo || lote.batchCode || '')].filter(Boolean).map(code => 'code:' + code);
    if (keys.some(key => seen.has(key))) continue;
    keys.forEach(key => seen.add(key));
    rows.push({ ...entry, lote: { ...lote, id:lote.originalId || lote.id || lote.loteId } });
  }
  return rows.sort((a,b) => compareLotesNewestFirst(a.lote, b.lote));
}

async function exportToCSV() {
  if (isExporting) return;

  const lotes = getLotesForExcelExport(loadLotes(), loadArchivedLotes());
  if (!lotes.length) {
    window.A33Notice.alert("No hay lotes para exportar.");
    return;
  }

  const btn = $("export-btn");
  const prevLabel = btn ? btn.textContent : "";

  isExporting = true;
  setExportHint("Exportando…", false);
  if (btn){
    btn.disabled = true;
    btn.textContent = "Exportando…";
    btn.setAttribute('aria-busy','true');
  }

  try {
    if (typeof XLSX === "undefined") {
      window.A33Notice.alert("No se pudo exportar: la librería XLSX no está disponible en esta instalación.");
      setExportHint("Error al exportar (XLSX no disponible).", true);
      return;
    }

    const headers = [
      "Código",
      "Estado",
      "Evento",
      "Creado",
      "Elaborado",
      "Caducidad",
      "Productos",
      "Notas",
    ];

    const states = { VENDIDO:'Vendido', EN_EVENTO:'En evento', DISPONIBLE:'Disponible', CERRADO:'Cerrado' };
    const rows = lotes.map(({ lote:l, eliminado }) => {
      const createdByLetter = getLoteCreatedQuantitiesByLetter(l);
      const created = getCreatedTimestamp(l);
      return [
        batchCodeExcelText(l.codigo || l.batchCode || ""),
        eliminado ? 'Eliminado' : (states[getLoteDisplayStatus(l)] || getLoteDisplayStatus(l)),
        l.posAssignments != null ? loteAssignmentEventNames(l) : (l.assignedEventName || "").toString().trim(),
        created ? formatDateTime(created) : '',
        l.fecha ? formatDate(l.fecha) : '',
        l.caducidad ? formatDate(l.caducidad) : '',
        Object.entries(createdByLetter).map(([letter, qty]) => `${letter}${qty}`).join(', '),
        String(l.notas ?? ''),
      ];
    });

    const aoa = [headers, ...rows];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = [24, 16, 28, 24, 16, 16, 36, 48].map(wch => ({ wch }));
    ws['!autofilter'] = { ref:ws['!ref'] };
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Lotes");
    let traceData;
    try { traceData = await readLoteTracePOSData(); }
    catch(error){ traceData = {available:false,sales:[],events:[],error:error.message}; }
    const graph = buildLoteTraceGraphPOS(lotes.map(entry=>entry.lote));
    const sheets = buildLoteTraceExportSheetsPOS(graph,traceData);
    for (const sheet of sheets){
      const extra = XLSX.utils.aoa_to_sheet(sheet.rows);
      extra['!cols'] = sheet.rows[0].map(()=>({wch:28}));
      extra['!autofilter'] = {ref:extra['!ref']};
      XLSX.utils.book_append_sheet(wb,extra,sheet.name);
    }

    const timestamp = new Date().toISOString().slice(0, 10);
    const filename = `arcano33_lotes_${timestamp}.xlsx`;

    XLSX.writeFile(wb, filename);

    setExportHint("Export listo ✅", false);
    if (btn) btn.textContent = "Export listo ✅";
    setTimeout(() => {
      if (btn && !isExporting){
        btn.textContent = prevLabel || "Exportar a Excel";
      }
      setExportHint("", false);
    }, 1200);
  } catch (err) {
    console.error('Export error', err);
    window.A33Notice.alert("Error al exportar. Intenta de nuevo.");
    setExportHint("Error al exportar.", true);
  } finally {
    isExporting = false;
    if (btn){
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      if (btn.textContent === "Exportando…") btn.textContent = prevLabel || "Exportar a Excel";
    }
  }
}

// ================================
// Histórico (Etapa 5)
// ================================

// Presentación de solo lectura: conserva las mismas líneas de detalle.
let loteDetailPreviousFocus = null;
let historyPreviousFocus = null;
const loteDetailPOSHeading = Symbol('Salida POS preparada:');

function openLoteDetailModal(title, lines){
  const dialog = $('lote-detail-dialog');
  const body = $('lote-detail-body');
  if (!dialog || !body) return;
  ++loteTraceDetailSequencePOS;
  const exportButton = $('lote-detail-export'); if (exportButton) exportButton.disabled=false;
  loteDetailPreviousFocus = document.activeElement;
  $('lote-detail-title').textContent = title;
  $('lote-detail-export-status').textContent = '';
  $('lote-detail-download').hidden = true;
  $('lote-detail-download').removeAttribute('href');
  body.replaceChildren();
  let section;
  const startSection = (heading) => {
    section = document.createElement('section');
    section.className = 'lote-detail-section';
    const h = document.createElement('h4');
    h.textContent = heading;
    section.appendChild(h);
    body.appendChild(section);
  };
  startSection('Identificación y trazabilidad');
  const headings = new Set(['Volúmenes (ml):','Productos del lote:','Notas:','Uso por evento (snapshot):']);
  let datesStarted = false;
  for (const raw of lines){
    if (raw === loteDetailPOSHeading) {
      startSection(raw.description);
      section.dataset.excludeFromImage = '';
      continue;
    }
    const line = String(raw);
    if (!line.trim()) continue;
    if (headings.has(line)) { startSection(line); continue; }
    if (!datesStarted && line.startsWith('Fecha de elaboración:')) {
      startSection('Fechas');
      datesStarted = true;
    }
    const p = document.createElement('p');
    p.textContent = line;
    section.appendChild(p);
  }
  dialog.showModal();
  $('lote-detail-close').focus();
}

function renderLoteDetailImage() {
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1920;
  const ctx = canvas.getContext('2d');
  const margin = 72;
  const width = canvas.width - margin * 2;
  const rows = [];
  let height = 0;

  const addText = (value, size, bold, color, spacing) => {
    const font = `${bold ? 'bold ' : ''}${size}px system-ui, sans-serif`;
    ctx.font = font;
    height += spacing;
    const addLine = (line) => {
      rows.push({ line, font, color, y: height });
      height += size * 1.3;
    };
    for (const paragraph of value.trim().split(/\r?\n/)) {
      let line = '';
      for (const word of paragraph.split(/\s+/)) {
        const next = line ? `${line} ${word}` : word;
        if (ctx.measureText(next).width <= width) {
          line = next;
          continue;
        }
        if (line) addLine(line);
        line = '';
        for (const char of word) {
          if (line && ctx.measureText(line + char).width > width) {
            addLine(line);
            line = '';
          }
          line += char;
        }
      }
      addLine(line);
    }
  };

  addText('Arcano 33', 28, true, '#6e4a28', 0);
  addText($('lote-detail-title').textContent, 54, true, '#201913', 8);
  for (const section of $('lote-detail-body').querySelectorAll('section:not([data-exclude-from-image])')) {
    for (const item of section.children) {
      const heading = item.tagName === 'H4';
      addText(item.textContent, heading ? 36 : 32, heading, heading ? '#6e4a28' : '#201913', heading ? 32 : 4);
    }
  }

  ctx.fillStyle = '#fffaf3';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const scale = Math.min(1, (canvas.height - margin * 2) / height);
  ctx.translate(margin, margin);
  ctx.scale(scale, scale);
  ctx.textBaseline = 'top';
  for (const { line, font, color, y } of rows) {
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.fillText(line, 0, y);
  }
  return canvas.toDataURL('image/png');
}

async function exportLoteDetailImage() {
  const button = $('lote-detail-export');
  const status = $('lote-detail-export-status');
  const link = $('lote-detail-download');
  button.disabled = true;
  link.hidden = true;
  link.removeAttribute('href');
  status.textContent = '';
  let url;
  try {
    url = renderLoteDetailImage();
    link.href = url;
    const bytes = Uint8Array.from(atob(url.split(',')[1]), char => char.charCodeAt(0));
    const file = new File([bytes], link.download, { type: 'image/png' });
    if (typeof window.showSaveFilePicker === 'function') {
      const handle = await window.showSaveFilePicker({
        suggestedName: file.name,
        types: [{ description: 'Imagen PNG', accept: { 'image/png': ['.png'] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(file);
      await writable.close();
      if (link.getAttribute('href') === url) status.textContent = 'Imagen guardada.';
      return;
    }
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file] });
      return;
    }
    status.textContent = 'Busca el archivo en las descargas de tu navegador.';
    link.hidden = false;
  } catch (error) {
    if (error.name === 'AbortError') return;
    if (url && link.getAttribute('href') !== url) return;
    link.hidden = !link.hasAttribute('href');
    status.textContent = link.hidden
      ? 'No se pudo generar la imagen. Intenta exportarla de nuevo.'
      : 'No se pudo guardar con el sistema. Puedes descargar el PNG desde aquí.';
  } finally {
    button.disabled = false;
  }
}

function isHistoryModalOpen(){
  const m = $("history-modal");
  return !!(m && m.classList.contains('is-open'));
}

function openHistoryModal(){
  const modal = $("history-modal");
  if (!modal) return;
  historyPreviousFocus = document.activeElement;
  modal.classList.add('is-open');
  modal.setAttribute('aria-hidden', 'false');
  renderHistoryModal();

  const inp = $("history-search");
  if (inp) {
    setTimeout(() => inp.focus(), 0);
  }
}

function closeHistoryModal(){
  const modal = $("history-modal");
  if (!modal) return;
  modal.classList.remove('is-open');
  modal.setAttribute('aria-hidden', 'true');
  if (historyPreviousFocus && historyPreviousFocus.isConnected) historyPreviousFocus.focus();
}

function archiveSortTs(a){
  const td = toTimestamp(a?.deletedAt);
  if (Number.isFinite(td)) return td;
  const tc = toTimestamp(a?.createdAt);
  if (Number.isFinite(tc)) return tc;
  // Fallback a ids/otros
  const id = (a?.archiveId || a?.originalId || "").toString();
  const m = id.match(/(\d{10,})/);
  return m ? Number(m[1]) : 0;
}

function makeChip(text, cls){
  const s = document.createElement('span');
  s.className = 'chip ' + (cls || '');
  s.textContent = text;
  return s;
}

function showArchivedDetails(arch){
  if (!arch) return;
  const lines = [];
  lines.push(`Código: ${(arch.codigo || '').toString()}`);
  if (arch.originalId) lines.push(`Lote ID: ${arch.originalId}`);
  if (arch.statusAtDelete){
    const archivedDisplay = String(arch.estadoAutomaticoAtDelete || ((String(arch.statusAtDelete).toUpperCase() === 'EN_EVENTO' && String(arch.semaforoAtDelete).toUpperCase() === 'VENDIDO') ? 'VENDIDO' : arch.statusAtDelete));
    lines.push(`Estado al borrar: ${archivedDisplay}`);
  }
  if (arch.posAssignments != null) appendLoteAssignmentDetail(lines,arch);
  if (arch.assignedEventName) lines.push(`Evento: ${arch.assignedEventName}`);
  lines.push(`Creado: ${formatDate(arch.createdAt)}${arch.createdAt ? ' (' + formatDateTime(arch.createdAt) + ')' : ''}`);
  lines.push(`Archivado: ${formatDate(arch.deletedAt)}${arch.deletedAt ? ' (' + formatDateTime(arch.deletedAt) + ')' : ''}`);
  lines.push('');
  lines.push('Productos del lote:');
  const productosArchivados = formatLoteProductSummary(arch, { includeLegacy: true, useRemaining: false });
  lines.push(`  ${productosArchivados || 'Sin unidades registradas'}`);
  if (arch.volTotal != null && String(arch.volTotal).trim() !== '') {
    lines.push(`\nVolumen total (ml): ${arch.volTotal}`);
  }

  // eventUsage (si existe)
  const eu = arch.eventUsage && typeof arch.eventUsage === 'object' && !Array.isArray(arch.eventUsage) ? arch.eventUsage : null;
  const keys = eu ? Object.keys(eu) : [];
  if (keys.length){
    const k = keys[0];
    const snap = eu[k];
    if (snap && typeof snap === 'object'){
      lines.push('');
      lines.push('Uso por evento (snapshot):');
      if (snap.remainingTotal != null) lines.push(`  RemainingTotal: ${snap.remainingTotal}`);
      if (snap.remainingByProduct) {
        try {
          lines.push(`  RemainingByProduct: ${JSON.stringify(snap.remainingByProduct)}`);
        } catch {}
      }
    }
  }

  openLoteDetailModal('Detalle de lote archivado', lines);
  appendLoteTraceDetailPOS(arch);
}

function renderHistoryModal(){
  const listEl = $("history-list");
  const metaEl = $("history-meta");
  const inp = $("history-search");
  if (!listEl || !metaEl) return;

  const sold = $("history-category").value === 'sold';
  const q = (inp ? inp.value : '').toString().trim().toLowerCase();

  const sorted = sold
    ? loadLotes().filter((lote) => getLoteDisplayStatus(lote) === 'VENDIDO').sort(compareLotesNewestFirst)
    : loadArchivedLotes().sort((a,b) => archiveSortTs(b) - archiveSortTs(a));
  const traceGraph = buildLoteTraceGraphPOS(getLotesForExcelExport(loadLotes(),loadArchivedLotes()).map(entry=>entry.lote));
  const filtered = q ? sorted.filter((r) => {
    const haystack = [
      ...batchCodeSearchTerms(r.codigo || r.batchCode || ''), r.codigo, r.batchCode, r.fecha, r.caducidad, r.assignedEventName, ...(r.posAssignments ? [loteAssignmentEventNames(r)] : []),
      sold ? 'VENDIDO' : r.statusAtDelete, r.semaforoAtDelete, r.estadoAutomaticoAtDelete,
      formatLoteProductSummary(r, { includeLegacy: true, useRemaining: false }),
      loteTraceSearchPOS(r,traceGraph)
    ].filter(Boolean).join(' ').toLowerCase();
    return haystack.includes(q);
  }) : sorted;

  metaEl.textContent = q
    ? `Mostrando ${filtered.length} de ${sorted.length} (filtro: "${(inp.value || '').toString().trim()}")`
    : `Total ${sold ? 'vendidos' : 'archivados'}: ${sorted.length}`;

  listEl.innerHTML = '';
  if (!filtered.length){
    const empty = document.createElement('div');
    empty.style.padding = '0.6rem 0.2rem';
    empty.style.color = 'var(--color-text-muted)';
    empty.style.fontSize = '0.82rem';
    empty.textContent = q ? 'Sin resultados.' : sold ? 'Aún no hay lotes vendidos.' : 'Aún no hay lotes archivados.';
    listEl.appendChild(empty);
    return;
  }

  for (const arch of filtered){
    const item = document.createElement('div');
    item.className = 'history-item';

    const main = document.createElement('div');
    main.className = 'history-main';

    const code = document.createElement('div');
    code.className = 'history-code';
    code.textContent = (arch.codigo || '').toString();

    const meta = document.createElement('div');
    meta.className = 'history-meta-line';

    // Estado / semáforo
    const st = (arch.statusAtDelete || '').toString().trim().toUpperCase();
    const sem = (arch.semaforoAtDelete || '').toString().trim().toUpperCase();
    const displaySt = sold ? 'VENDIDO' : (arch.estadoAutomaticoAtDelete || ((st === 'EN_EVENTO' && sem === 'VENDIDO') ? 'VENDIDO' : st)).toString().trim().toUpperCase();
    if (displaySt){
      const cls = displaySt === 'VENDIDO' ? 'chip--sold' : displaySt === 'DISPONIBLE' ? 'chip--available' : displaySt === 'EN_EVENTO' ? 'chip--in-event' : 'chip--closed';
      meta.appendChild(makeChip(displaySt === 'EN_EVENTO' ? 'EN EVENTO' : displaySt, cls));
    }
    if (sem === 'PARCIAL' && st === 'EN_EVENTO'){
      meta.appendChild(makeChip('PARCIAL', 'chip--partial'));
    }

    // Presentaciones/productos compactos desde la lectura canónica (legacy + dinámica sin duplicar)
    const archItems = getLoteCreatedItems(arch).filter((prod) => normalizeQtyValue(prod && prod.cantidad) > 0);
    for (const prod of archItems){
      const letter = normalizeProductLetter(prod.Letra || prod.letra);
      if (!letter) continue;
      meta.appendChild(makeChip(`${letter}: ${formatQtyForDisplay(prod.cantidad)}`, ''));
    }

    // Fechas
    const dates = document.createElement('span');
    dates.textContent = `Creado ${formatDate(arch.createdAt)}`;
    if (!sold) dates.textContent += ` · Archivado ${formatDate(arch.deletedAt)}`;
    meta.appendChild(dates);

    // Evento (si existe)
    const ev = arch.posAssignments != null ? loteAssignmentEventNames(arch) : (arch.assignedEventName || '').toString().trim();
    if (ev){
      const evSpan = document.createElement('span');
      evSpan.textContent = `Evento: ${ev}`;
      meta.appendChild(evSpan);
    }

    main.appendChild(code);
    main.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'history-actions';

    const viewBtn = document.createElement('button');
    viewBtn.type = 'button';
    viewBtn.className = 'btn secondary icon';
    viewBtn.title = 'Ver';
    viewBtn.setAttribute('aria-label', 'Ver');
    viewBtn.textContent = 'Ver';
    viewBtn.addEventListener('click', () => sold ? showLoteDetails(arch) : showArchivedDetails(arch));

    actions.appendChild(viewBtn);

    item.appendChild(main);
    item.appendChild(actions);

    listEl.appendChild(item);
  }
}

function registerServiceWorker() {
  // Etapa 3C: sin Service Worker; la Suite exige conexión y sesión (ver /assets/js/a33-cuenta.js).
}


try {
  window.A33LotesPOSContract = Object.freeze({
    schema: LOTES_POS_CONTRACT_SCHEMA,
    fields: LOTES_POS_CONTRACT_FIELDS.slice(),
    buildLote: buildLotePOSAvailabilityContract,
    buildAll: buildAllLotesPOSAvailabilityContract,
    getLotes(){ return loadLotes(); },
    getDisponiblePorProductId(){ return buildAllLotesPOSAvailabilityContract(loadLotes()).disponiblesPorProductId; },
  });
} catch(_){ }

document.addEventListener("DOMContentLoaded", async () => {
  if (document.body.dataset.a33Exports === 'lotes') return;
  // Inicializar fecha y caducidad
  const fechaInput = $("fecha");
  const cadInput = $("caducidad");

  const today = new Date().toISOString().slice(0, 10);
  fechaInput.value = today;
  cadInput.value = calculateCaducidad(today);

  fechaInput.addEventListener("change", () => {
    cadInput.value = calculateCaducidad(fechaInput.value);
  });

  $("lote-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (isSavingLote) return; // anti doble-acción

    const saveBtn = $("save-btn");
    const prevLabel = saveBtn ? saveBtn.textContent : "";
    isSavingLote = true;
    window.A33Notice.show('Guardando lote…', 'process');
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = "Guardando...";
    }

    let savedOk = false;
    try {
      const formData = readFormData();
      if (!formData) return;

      // Todo lote nuevo es una producción oficial: validación completa + Inventario + lote en una operación idempotente.
      if (!editingId){
        if (!window.A33Production || typeof A33Production.commitOfficialProduction !== 'function'){
          window.A33Notice.alert('No está disponible el contrato seguro de Producción.');
          return;
        }
        const currentCatalog = await A33Production.loadFabricableProducts();
        if (!currentCatalog.ok){
          window.A33Notice.alert((currentCatalog.errors || []).join('\n') || 'No se pudieron validar los Productos de Catálogos.');
          return;
        }
        if (currentCatalog.duplicateLetters && currentCatalog.duplicateLetters.length){
          window.A33Notice.alert('Corrige Letras repetidas en Catálogos: ' + currentCatalog.duplicateLetters.map((row) => row.letter).join(', ') + '.');
          return;
        }
        const byId = new Map(currentCatalog.items.map((item) => [String(item.productId), item]));
        const officialItems = [];
        for (const raw of formData.productosProducidos){
          const current = byId.get(String(raw.productId || ''));
          if (!current){
            window.A33Notice.alert((raw.nombreSnapshot || raw.productId || 'Producto') + ': ya no está activo con Receta en Catálogos.');
            return;
          }
          const recipeSnapshot = (current.recipeSnapshot && typeof current.recipeSnapshot === 'object') ? { ...current.recipeSnapshot } : {};
          if (!window.A33Production.recipeHasAmounts(recipeSnapshot)){
            window.A33Notice.alert(current.nombre + ': la Receta está habilitada, pero no tiene cantidades reales configuradas.');
            return;
          }
          officialItems.push({ ...raw, ...current, productId:current.productId, id:current.productId, cantidad:normalizeQtyValue(raw.cantidad), unidades:normalizeQtyValue(raw.cantidad), nombre:current.nombre, nombreSnapshot:current.nombre, recipeSnapshot, recetaSnapshot:{ ...recipeSnapshot }, legacy:false });
        }
        const loteId = String(formData.loteId || `batch_${canonicalBatchCode(formData.codigo)}`).trim();
        const operationId = `production:${loteId}`;
        const officialLote = normalizeLoteRecord({
          ...formData,
          loteId,
          operationId,
          productionOperationId:operationId,
          productosProducidos:officialItems.map((item) => getProductSnapshotForLote(item, item.cantidad, formData.fecha, formData.codigo, 'Producción')),
          productosProducidosSchema:2,
          origenProduccion:'Lotes',
          contratoLotesDinamicos:{ schema:2, fuente:'lotes', identidad:'productId', campos:['productId','nombreSnapshot','Letra','cantidad','envaseId','tapaId','recipeSnapshot','operationId','loteId','loteCodigo','fecha','codigo','costoUnitario','costoTotal'] }
        }) || formData;
        const result = await A33Production.commitOfficialProduction({
          operationId,
          lote:officialLote,
          items:officialItems,
          ingredientTotals:{
            vino:Number(formData.volVino || 0),
            vodka:Number(formData.volVodka || 0),
            jugo:Number(formData.volJugo || 0),
            sirope:Number(formData.volSirope || 0),
            agua:Number(formData.volAgua || 0)
          }
        });
        if (!result.ok){
          window.A33Notice.alert((result.errors && result.errors.length ? result.errors.join('\n') : result.message) || 'No se pudo guardar la producción.');
          return;
        }
        renderTable({ reset:true, forceRefresh:true });
        clearForm();
        savedOk = true;
        window.A33Notice.alert(result.duplicate ? 'La producción ya existía. No se duplicaron movimientos.' : 'Producción guardada con Inventario y Lote confirmados.');
        return;
      }

      // Etapa 2: siempre re-leer la data antes de guardar (evita pisadas Calculadora/POS)
      const fresh = readLotesAndMetaFresh();
      const lotes = Array.isArray(fresh.lotes) ? fresh.lotes : [];

      // Normalizar el patch (tolerar números raros/fechas)
      const data = normalizeLoteRecord(formData) || formData;

      const index = lotes.findIndex((l) => String(l?.id) === String(data.id));
      const cur = index >= 0 ? lotes[index] : null;
      if (editingId && (!cur || !editingCtx || !editingCtx.baseRecord || !A33Storage.recordFingerprint ||
        A33Storage.recordFingerprint(editingCtx.baseRecord)!==A33Storage.recordFingerprint(cur))){
        window.A33Notice.alert('Este lote cambió o fue eliminado. La edición se conserva; abre la versión vigente para revisarla.');
        return;
      }

      // Una producción ya aplicada a Inventario no puede cambiar cantidades, insumos, fecha ni código desde Lotes.
      if (cur && (cur.operationId || cur.productionOperationId || cur.posAssignments != null) && productionCriticalSignature(cur) !== productionCriticalSignature(data)){
        window.A33Notice.alert('Este lote ya fue aplicado a Inventario. Solo puedes editar Notas o Caducidad; las cantidades e insumos no se pueden reaplicar ni duplicar.');
        return;
      }

      // Resolver identidad estable (sin cambiar id del lote existente)
      const resolvedLoteId = (cur?.loteId || cur?.id)
        ? String(cur.loteId || cur.id)
        : String(data.loteId || data.id || deriveStableLoteId(data));
      data.loteId = resolvedLoteId;
      data.batchCode = canonicalBatchCode(data.codigo) || data.batchCode || undefined;
      data.codigo = data.batchCode || data.codigo;
      data.codigoLoteData = batchCodeMetadata(data.batchCode) || data.codigoLoteData || undefined;

      // Conflicto obvio: el mismo lote fue modificado en otro módulo/pestaña
      if (index >= 0 && editingCtx && String(editingCtx.id) === String(data.id)) {
        const nowFp = nonEditableFingerprint(cur);
        if (editingCtx.fingerprint && nowFp && editingCtx.fingerprint !== nowFp) {
          window.A33Notice.alert('Conflicto: este lote cambió desde otro módulo/pestaña. Recarga la página y vuelve a intentar (para evitar pisar cambios).');
          return;
        }
      }

      // Dedupe conservador (NO sobreescribir silenciosamente)
      const newId = stableLoteRecordId(data);
      const newBC = batchCodeIdentityKey(data.batchCode || data.codigo || '');
      const dup = lotes.find((l, i) => {
        if (index >= 0 && i === index) return false;
        const lid = stableLoteRecordId(l);
        const bc = batchCodeIdentityKey(l?.batchCode || l?.codigo || l?.code || '');
        return (newId && lid && lid === newId) || (newBC && bc && bc === newBC);
      });
      if (dup) {
        const shown = (dup?.codigo || dup?.batchCode || '').toString();
        window.A33Notice.alert(`Duplicado bloqueado: ya existe un lote con el mismo código/identidad (${shown}).`);
        return;
      }

      if (index >= 0) {
        // Merge conservador: solo campos editables; preservar refs/eventUsage/status/etc.
        const merged = { ...(cur || {}) };
        const editableKeys = [
          'fecha','codigo','caducidad',
          'volTotal','volVino','volVodka','volJugo','volSirope','volAgua',
          'productosProducidos','productosProducidosSchema','contratoLotesDinamicos','contratoPOS','disponibilidadPOS','salidaPOS',
          'notas','batchCode','loteId','codigoLoteData'
        ];
        for (const k of editableKeys) {
          if (data[k] !== undefined) merged[k] = data[k];
        }
        // Nunca cambiar el id visible (compat con POS)
        merged.id = cur.id;
        if (!merged.createdAt && data.createdAt) merged.createdAt = data.createdAt;
        merged.updatedAt = new Date().toISOString();
        lotes[index] = normalizeLoteRecord(merged) || merged;
      } else {
        const createdAt = data.createdAt || new Date().toISOString();
        const nuevo = normalizeLoteRecord({ ...data, createdAt }) || { ...data, createdAt };
        lotes.push(nuevo);
      }

      const ok = saveLotes(lotes,[data.id]);
      if (!ok) return;

      renderTable({ reset: true, forceRefresh: true });
      clearForm();
      savedOk = true;
      window.A33Notice.show('Lote actualizado correctamente.', 'success');
    } finally {
      isSavingLote = false;
      window.A33Notice.finish();
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = savedOk ? "Guardar lote" : (prevLabel || (editingId ? "Actualizar lote" : "Guardar lote"));
      }
    }
  });

  $("reset-btn").addEventListener("click", () => clearForm());

  // Etapa 3: búsqueda (debounce) + paginación
  const listSearch = $("list-search");
  const clearSearch = $("clear-search-btn");
  const loadMore = $("load-more-btn");

  const applySearch = debounce(() => {
    listView.query = (listSearch ? listSearch.value : '').toString();
    renderTable({ reset: true });
  }, 160);

  if (listSearch) listSearch.addEventListener('input', applySearch);
  if (clearSearch) clearSearch.addEventListener('click', () => {
    if (listSearch) listSearch.value = '';
    listView.query = '';
    renderTable({ reset: true });
    if (listSearch) listSearch.focus();
  });
  if (loadMore) loadMore.addEventListener('click', () => renderTable({ append: true, reset: false }));

  // Etapa 3: delegación de eventos para acciones (menos listeners con data grande)
  const lotesTable = $("lotes-table");
  if (lotesTable) {
    lotesTable.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('button[data-action]') : null;
      if (!btn) return;

      const action = (btn.dataset.action || '').toString();
      const id = (btn.dataset.id || '').toString();
      if (!action || !id) return;

      const lote = listView.byId.get(id) || null;
      if (!lote) return;

      if (action === 'view') {
        showLoteDetails(lote);
        return;
      }

      if (action === 'edit') {
        populateForm(lote);
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }

      if (action === 'delete') {
        if (effectiveLoteStatus(lote) === 'DISPONIBLE') {
          if (!confirm(`¿Anular la producción del lote ${lote.codigo || ''}?\n\nLos líquidos, envases y tapas descontados regresarán al inventario y se retirará el producto terminado.`)) return;
          const result = window.A33Production && window.A33Production.cancelOfficialProduction(lote, normalizeLoteRecord);
          if (!result || !result.ok) {
            window.A33Notice.alert(result && result.message || 'No está disponible la anulación segura. No se borró el lote.');
            return;
          }
          try { archiveLote(lote, new Date().toISOString()); } catch (error) { console.warn('El respaldo de la anulación está en Inventario', error); }
          if (editingId === lote.id) clearForm();
          renderTable({ reset:true, forceRefresh:true });
          if (isHistoryModalOpen()) renderHistoryModal();
          window.A33Notice.alert(result.message);
          return;
        }
        const code = (lote.codigo || '').toString().trim();
        const _stForDelete = effectiveLoteStatus(lote);
        const _semForDelete = _stForDelete === 'EN_EVENTO' ? getLoteSemaforoState(lote) : '';

        if (_semForDelete === 'PARCIAL') {
          const ok = confirm(
            `Este lote aún tiene remanente. No se recomienda borrar.\n\n` +
            `Si estás seguro, toca Aceptar para continuar.`
          );
          if (!ok) return;

          const typed = prompt(
            `Confirmación fuerte: escribe el CÓDIGO del lote para borrar:\n\n${code}`
          );
          if ((typed || '').toString().trim() !== code) {
            window.A33Notice.alert('Borrado cancelado: el código no coincide.');
            return;
          }
        } else {
          if (!confirm(`¿Borrar el lote ${code}?`)) return;
        }

        // Etapa 5: archivar snapshot antes de removerlo de activos
        const live=loadLotes().find(item=>String(item.id)===String(lote.id));
        if (!live || !A33Storage.recordFingerprint || A33Storage.recordFingerprint(live)!==A33Storage.recordFingerprint(lote)){
          window.A33Notice.alert('Este lote cambió o fue eliminado. Revisa la versión vigente antes de eliminarlo.');return;
        }
        const deletedAtIso = new Date().toISOString();
        try { archiveLote(lote, deletedAtIso); } catch (e){ console.warn('No se pudo archivar lote', e); }

        const current = loadLotes().filter((l) => String(l.id) !== String(lote.id));
        if (!saveLotes(current,[lote.id])) return;
        if (editingId === lote.id) clearForm();
        renderTable({ reset: true, forceRefresh: true });

        if (isHistoryModalOpen()) renderHistoryModal();
      }
    });
  }

  // Etapa 3: acciones también en vista tipo tarjeta (iPad-first)
  const lotesCards = $("lotes-cards");
  if (lotesCards) {
    lotesCards.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('button[data-action]') : null;
      if (!btn) return;

      const action = (btn.dataset.action || '').toString();
      const id = (btn.dataset.id || '').toString();
      if (!action || !id) return;

      const lote = listView.byId.get(id) || null;
      if (!lote) return;

      if (action === 'view') {
        showLoteDetails(lote);
        return;
      }

      if (action === 'edit') {
        populateForm(lote);
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }

      if (action === 'delete') {
        if (effectiveLoteStatus(lote) === 'DISPONIBLE') {
          if (!confirm(`¿Anular la producción del lote ${lote.codigo || ''}?\n\nLos líquidos, envases y tapas descontados regresarán al inventario y se retirará el producto terminado.`)) return;
          const result = window.A33Production && window.A33Production.cancelOfficialProduction(lote, normalizeLoteRecord);
          if (!result || !result.ok) {
            window.A33Notice.alert(result && result.message || 'No está disponible la anulación segura. No se borró el lote.');
            return;
          }
          try { archiveLote(lote, new Date().toISOString()); } catch (error) { console.warn('El respaldo de la anulación está en Inventario', error); }
          if (editingId === lote.id) clearForm();
          renderTable({ reset:true, forceRefresh:true });
          if (isHistoryModalOpen()) renderHistoryModal();
          window.A33Notice.alert(result.message);
          return;
        }
        const code = (lote.codigo || '').toString().trim();
        const _stForDelete = effectiveLoteStatus(lote);
        const _semForDelete = _stForDelete === 'EN_EVENTO' ? getLoteSemaforoState(lote) : '';

        if (_semForDelete === 'PARCIAL') {
          const ok = confirm(
            `Este lote aún tiene remanente. No se recomienda borrar.

` +
            `Si estás seguro, toca Aceptar para continuar.`
          );
          if (!ok) return;

          const typed = prompt(
            `Confirmación fuerte: escribe el CÓDIGO del lote para borrar:

${code}`
          );
          if ((typed || '').toString().trim() !== code) {
            window.A33Notice.alert('Borrado cancelado: el código no coincide.');
            return;
          }
        } else {
          if (!confirm(`¿Borrar el lote ${code}?`)) return;
        }

        const live=loadLotes().find(item=>String(item.id)===String(lote.id));
        if (!live || !A33Storage.recordFingerprint || A33Storage.recordFingerprint(live)!==A33Storage.recordFingerprint(lote)){
          window.A33Notice.alert('Este lote cambió o fue eliminado. Revisa la versión vigente antes de eliminarlo.');return;
        }
        const deletedAtIso = new Date().toISOString();
        try { archiveLote(lote, deletedAtIso); } catch (e){ console.warn('No se pudo archivar lote', e); }

        const current = loadLotes().filter((l) => String(l.id) !== String(lote.id));
        if (!saveLotes(current,[lote.id])) return;
        if (editingId === lote.id) clearForm();
        renderTable({ reset: true, forceRefresh: true });

        if (isHistoryModalOpen()) renderHistoryModal();
      }
    });
  }

  // Si cambia el layout (rotación / resize), re-render sin perder filtros.
  try{
    const mq = window.matchMedia('(max-width: 1024px)');
    mq.addEventListener('change', () => renderTable({ reset: true }));
  }catch(_){ }


  // Histórico (Etapa 5)
  const detailDialog = $('lote-detail-dialog');
  $('lote-detail-close')?.addEventListener('click', () => detailDialog.close());
  $('lote-detail-export')?.addEventListener('click', exportLoteDetailImage);
  detailDialog?.addEventListener('close', () => {
    if (loteDetailPreviousFocus && loteDetailPreviousFocus.isConnected) loteDetailPreviousFocus.focus();
  });

  const histBtn = $("history-btn");
  if (histBtn) histBtn.addEventListener('click', () => openHistoryModal());

  const histClose = $("history-close-btn");
  if (histClose) histClose.addEventListener('click', () => closeHistoryModal());

  const histModal = $("history-modal");
  if (histModal) {
    histModal.addEventListener('click', (e) => {
      const t = e.target;
      if (t && t.getAttribute && t.getAttribute('data-modal-close') === '1') {
        closeHistoryModal();
      }
    });
  }

  $("history-category").addEventListener('change', renderHistoryModal);
  const histSearch = $("history-search");
  if (histSearch) {
    histSearch.addEventListener('input', () => renderHistoryModal());
  }

  document.addEventListener('keydown', (e) => {
    if ($('lote-detail-dialog')?.open) return;
    if (e.key === 'Tab' && isHistoryModalOpen()) {
      const controls = [...$('history-modal').querySelectorAll('button,input,select')].filter(el => !el.disabled && el.getClientRects().length);
      const first = controls[0], last = controls[controls.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    }
    if (e.key === 'Escape' && isHistoryModalOpen()) {
      closeHistoryModal();
    }
  });

  $("clear-all-btn").addEventListener("click", () => {
    if (!confirm("¿Borrar todos los lotes registrados?")) return;
    A33Storage.removeItem(STORAGE_KEY);
    clearForm();
    renderTable({ reset: true, forceRefresh: true });
  });

  if (window.A33Production && typeof A33Production.recoverPendingTransactions === 'function'){
    try{ await A33Production.recoverPendingTransactions(); }catch(e){ console.error('No se pudo recuperar una producción pendiente:', e); }
  }
  refreshLoteProductCatalog(true)
    .then(() => renderTable({ reset: true, forceRefresh: true }))
    .catch((err) => {
      console.warn('No se pudo refrescar productos dinámicos para Lotes', err);
      updateLoteProductCatalogUI();
      renderTable({ reset: true, forceRefresh: true });
    });
  registerServiceWorker();
});
