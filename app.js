'use strict';
const APP_VERSION = '1.10.0';
/* Mind Map — local-first PWA.
   Data model shaped for collaboration later: every record carries
   id, workspace_id, created_by, created_at, updated_at. See ../SPEC.md */
/* Demo mode (v1.8): the public portfolio demo is this same app with
   window.MINDMAP_DEMO set and a sample workspace in window.DEMO_SEED. In demo
   mode nothing ever leaves the browser: sync and AI suggestions are switched
   off in code, and the demo keeps its data under its own names so it can never
   touch a real workspace. */
/* v1.10: the demo has two workspaces — the visitor's own map (starts empty) and
   the sample map — kept under separate names and switched from the banner. AI
   suggestions in the demo are optional: only when window.DEMO_AI_URL is set,
   only after the visitor agrees, and through a relay that holds the key. The
   answers are checked in the browser with the server's own rules (mm-validate.js,
   generated from server/extract.js). Sync stays off. */
const DEMO = typeof window !== 'undefined' && !!window.MINDMAP_DEMO;
const DEMO_SAMPLE_KEY = 'mindmap.observatory.v1', DEMO_OWN_KEY = 'mindmap.observatory.own.v1';
function demoWs(){ return lsGet('mindmap.observatory.ws') === 'own' ? 'own' : 'sample'; }
let LS_KEY = DEMO ? DEMO_SAMPLE_KEY : 'mindmap.v1';
const REL_TYPES = ['supports','challenges','contradicts','explains','part-of','example-of','influences','derived-from','contributes-to','depends-on','joint-venture-partner','owned-by','operates-in','mining-operations-in','party-to','resulted-from','associated-with'];
const OBJ_TYPES = ['concept','entity','group','place','claim','argument','question','event','document','work','method','custom'];
// work = a creative or published work: book, game, film, series, article, album.

function uid(p){ return p + '_' + (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2,9)); }
function now(){ return new Date().toISOString(); }
function esc(s){ return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function normName(s){ return String(s||'').trim().toLowerCase().replace(/\s+/g,' '); }
function fmtDate(iso){ try { return new Date(iso).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}); } catch { return ''; } }

/* ---------- Storage (v1.8) ----------
   The workspace, the sync snapshot and the pre-sync safety backup are large
   (each is a full copy of the data), so they live in IndexedDB, which browsers
   allow to grow to hundreds of MB. Small settings (device id, sync config)
   stay in localStorage. Existing data is moved over automatically the first
   time v1.8 runs; a localStorage copy is removed only after the IndexedDB
   copy has been read back and matches.
   A failed save is never silent: a warning bar stays up until a save succeeds.
   Without IndexedDB (old browsers, test harnesses) it falls back to
   localStorage exactly as before. */
const BIG_KEYS = DEMO ? [DEMO_SAMPLE_KEY, DEMO_OWN_KEY] : [LS_KEY, 'mindmap.syncBase', 'mindmap.preSyncBackup'];
const store = { mode: 'localStorage', db: null, cache: {}, writing: {}, again: {}, failed: false, migrated: false };
function idbAvailable(){ try { return typeof indexedDB !== 'undefined' && !!indexedDB && typeof indexedDB.open === 'function'; } catch(e){ return false; } }
function idbOpen(){
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DEMO ? 'mindmap-observatory' : 'mindmap', 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv'); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
    req.onblocked = () => reject(new Error('IndexedDB blocked by another tab'));
  });
}
function idbReq(mode, fn){
  return new Promise((resolve, reject) => {
    let out;
    const tx = store.db.transaction('kv', mode);
    const r = fn(tx.objectStore('kv'));
    if (r) r.onsuccess = () => { out = r.result; };
    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error || (r && r.error) || new Error('IndexedDB error'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB write aborted'));
  });
}
const idbGet = k => idbReq('readonly', st => st.get(k));
const idbPut = (k, v) => idbReq('readwrite', st => st.put(v, k));
function lsGet(k){ try { return localStorage.getItem(k); } catch(e){ return null; } }
function storageInitLocal(){ store.mode = 'localStorage'; BIG_KEYS.forEach(k => { store.cache[k] = lsGet(k); }); }
async function storageInitIdb(){
  try {
    store.db = await idbOpen(); store.mode = 'idb';
    for (const k of BIG_KEYS) {
      let v = await idbGet(k);
      if (!DEMO && (v === undefined || v === null)) {
        const old = lsGet(k);
        if (old !== null) {                      // move it over, verify, then free the space
          await idbPut(k, old);
          if ((await idbGet(k)) === old) { try { localStorage.removeItem(k); } catch(e){} store.migrated = true; }
          v = old;
        }
      }
      store.cache[k] = (v === undefined) ? null : v;
    }
  } catch (e) { store.db = null; storageInitLocal(); }
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch(e){}
}
function bigGet(k){ return store.cache[k] === undefined ? null : store.cache[k]; }
function bigSet(k, str){ store.cache[k] = str; return persistKey(k); }
async function persistKey(k){
  if (store.mode !== 'idb') {
    try { if (store.cache[k] === null) localStorage.removeItem(k); else localStorage.setItem(k, store.cache[k]); storageOk(); }
    catch (e) { storageFailed(e); }
    return;
  }
  if (store.writing[k]) { store.again[k] = true; return; }
  store.writing[k] = true;
  try {
    do { store.again[k] = false;
      try { await idbPut(k, store.cache[k]); storageOk(); } catch (e) { storageFailed(e); }
    } while (store.again[k]);
  } finally { store.writing[k] = false; }
}
// Wipe the stored workspace (used by the demo's Reset button).
async function storageClearKey(k){
  store.cache[k] = null; try { localStorage.removeItem(k); } catch(e){}
  if (store.mode === 'idb') { try { await idbReq('readwrite', st => st.delete(k)); } catch(e){} }
}
async function storageClearAll(){
  for (const k of BIG_KEYS) { store.cache[k] = null; try { localStorage.removeItem(k); } catch(e){} }
  if (store.mode === 'idb') { for (const k of BIG_KEYS) { try { await idbReq('readwrite', st => st.delete(k)); } catch(e){} } }
}
function storageFailed(e){
  store.failed = true;
  const bar = typeof document !== 'undefined' && document.getElementById('storageWarn');
  if (bar) { bar.hidden = false; bar.innerHTML = '<b>Mind Map could not save your latest changes on this device</b> (storage full or blocked). They are still on screen: use <b>Export → JSON backup</b> now, then free some space. This message goes away once saving works again.'; }
}
function storageOk(){
  if (!store.failed) return;
  store.failed = false;
  const bar = typeof document !== 'undefined' && document.getElementById('storageWarn'); if (bar) bar.hidden = true;
}
async function storageEstimate(){
  try { if (navigator.storage && navigator.storage.estimate) { const e = await navigator.storage.estimate(); return { used: e.usage || 0, quota: e.quota || 0 }; } } catch(e){}
  return null;
}
function fmtBytes(n){ return n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB'; }

let state = null;
function blankState(){
  const ws = uid('ws');
  return { version:1, workspace:{ id:ws, name:'Personal', owner_id:'owner' },
    sync_meta:{ updated_at: now(), device_id: deviceId() },
    sources:[], objects:[], relationships:[], proposals:[], explorations:[], readings:[] };
}
function deviceId(){
  try { let d = localStorage.getItem('mindmap.device'); if (!d) { d = uid('dev'); localStorage.setItem('mindmap.device', d); } return d; } catch(e){ return 'device'; }
}
function load(){
  try { const raw = bigGet(LS_KEY); if (raw) { const s = JSON.parse(raw);
    // Demo: a visitor's saved copy of an older sample workspace is replaced when the sample is updated.
    if (DEMO && LS_KEY === DEMO_SAMPLE_KEY && window.DEMO_SEED && s && s.seed_version !== window.DEMO_SEED.seed_version) { store.seedReplaced = true; throw new Error('newer sample'); }
    if (s && s.version === 1) { if (!s.sync_meta) s.sync_meta = { updated_at: now(), device_id: deviceId() }; return s; } } } catch(e){}
  if (DEMO && LS_KEY === DEMO_SAMPLE_KEY && window.DEMO_SEED) { try { return JSON.parse(JSON.stringify(window.DEMO_SEED)); } catch(e){} }
  if (DEMO) { const b = blankState(); b.workspace.name = 'My map'; return b; }
  return blankState();
}
let applyingRemote = false;
function save(){
  if (!applyingRemote) { state.sync_meta = state.sync_meta || {}; state.sync_meta.updated_at = now(); state.sync_meta.device_id = deviceId(); }
  bigSet(LS_KEY, JSON.stringify(state)); updateReviewBadge();
  scheduleAutoSync();
}
function base(){ return { workspace_id: state.workspace.id, created_by:'owner', created_at:now(), updated_at:now() }; }
function touch(r){ r.updated_at = now(); }

// An exact name wins over an alias: "Ragnarök" finds the event called Ragnarök before
// the game that also goes by "Ragnarök". With a type, an alias match must agree on type.
function findObjectByName(name, type){ const n = normName(name);
  return state.objects.find(o => normName(o.name) === n) || state.objects.find(o => (o.aliases || []).some(a => normName(a) === n) && (!type || o.type === type)); }
function getObject(id){ return state.objects.find(o => o.id === id); }
function getSource(id){ return state.sources.find(s => s.id === id); }
/* Name-and-type dialog for objects you make yourself (v1.7). Used by "Save as
   object" on a selection, promoting from an exploration, and editing an
   object. Never gated by object-worthiness: whatever you choose is saved. */
function defaultTypeFor(text){
  const t = String(text || '').trim();
  if (/\?\s*$/.test(t)) return 'question';
  if (t.split(/\s+/).length > 6) return 'custom';
  const g = guessType(t);
  return OBJ_TYPES.includes(g) ? g : 'custom';
}
function modalHTML(html){ const card = document.getElementById('modalCard'); card.innerHTML = html; document.getElementById('modal').hidden = false; }
function closeModal(){ document.getElementById('modal').hidden = true; }
function objectDialog(opts){
  const modal = document.getElementById('modal'), card = document.getElementById('modalCard');
  card.innerHTML = `<h3>${esc(opts.heading)}</h3>
    ${opts.passage ? `<p class="evidence">“${esc(opts.passage.length > 400 ? opts.passage.slice(0, 400) + '…' : opts.passage)}”</p>` : ''}
    <label>Name</label><input id="odName" value="${esc(opts.name || '')}" maxlength="200">
    <label>Type</label><select id="odType">${OBJ_TYPES.map(t => `<option${t === opts.type ? ' selected' : ''}>${t}</option>`).join('')}</select>
    ${opts.note ? `<p class="muted small">${esc(opts.note)}</p>` : ''}
    <div class="row"><button class="btn" id="odSave">${esc(opts.saveLabel || 'Save')}</button><button class="btn ghost" id="odCancel">Cancel</button></div>`;
  modal.hidden = false;
  document.getElementById('odCancel').addEventListener('click', () => { modal.hidden = true; });
  document.getElementById('odSave').addEventListener('click', () => {
    const name = document.getElementById('odName').value.replace(/\s+/g, ' ').trim();
    if (!name) { toast('Give it a name first'); return; }
    if (opts.onSave(name, document.getElementById('odType').value) !== false) modal.hidden = true;
  });
}
// Rename and/or retype an object. The old name becomes an alias, so searches,
// re-extraction and "already a knowledge object" matching still find it.
function editObject(o, newName, newType){
  const clash = newName && normName(newName) !== normName(o.name) ? findObjectByName(newName) : null;
  if (clash && clash.id !== o.id) return 'An object called “' + clash.name + '” already exists — choose another name.';
  if (newName && newName !== o.name) {
    o.aliases = o.aliases || [];
    if (!o.aliases.some(a => normName(a) === normName(o.name))) o.aliases.push(o.name);
    o.aliases = o.aliases.filter(a => normName(a) !== normName(newName));
    o.edits = o.edits || []; o.edits.push({ at: now(), from_name: o.name, to_name: newName });
    o.name = newName;
  }
  if (newType && newType !== o.type) {
    o.edits = o.edits || []; o.edits.push({ at: now(), from_type: o.type, to_type: newType });
    o.type = newType;
  }
  touch(o); return null;
}
function createObject(name, type, sourceId, evidence, strictType){
  // strictType: an alias only counts as "the same object" when the type agrees
  // (accepting a suggested object). Exact names always match.
  const existing = findObjectByName(name, strictType ? type : undefined);
  if (existing) {
    if (sourceId && !existing.source_ids.includes(sourceId)) existing.source_ids.push(sourceId);
    if (evidence && !existing.passages.includes(evidence)) existing.passages.push(evidence);
    touch(existing); return existing;
  }
  const o = Object.assign(base(), { id:uid('obj'), name:String(name).trim(), type:type||'concept',
    status:'established', synthesis:{ current:'', versions:[] }, stance:'', as_of:now().slice(0,10),
    source_ids: sourceId ? [sourceId] : [], passages: evidence ? [evidence] : [] });
  if (o.type === 'claim') { o.provenance = 'user'; o.verification_status = 'unverified'; }
  state.objects.push(o); return o;
}
/* Relationship classes (v1.7 QC). Every relationship records how it is
   known: explicit (stated by a source), inferred (the system's labelled
   conclusion, with a basis), user (added or promoted by you), or contextual
   (two objects share a source passage — a source-context association, NOT a
   graph edge). Relationships saved before v1.7 have no class; they are shown
   exactly as before and labelled "unclassified". Contextual associations
   never appear in the graph or the connection counts unless you promote one. */
const CLASS_LABEL = { explicit:'stated in source', inferred:'inferred', user:'added by you', contextual:'source context' };
function isContextual(r){ return r && r.relation_class === 'contextual'; }
function semanticRelationships(){ return state.relationships.filter(r => !isContextual(r)); }
function createRelationship(fromId, toId, type, evidence, meta){
  if (fromId === toId) return null;
  meta = meta || {};
  const dup = state.relationships.find(r => r.from_id===fromId && r.to_id===toId && r.type===type);
  if (dup) {
    // A stronger class (stated/inferred/user) supersedes a contextual record of the same pair+type.
    if (isContextual(dup) && meta.relation_class && meta.relation_class !== 'contextual') { Object.assign(dup, meta); if (evidence) dup.evidence = evidence; touch(dup); }
    return dup;
  }
  const r = Object.assign(base(), { id:uid('rel'), from_id:fromId, to_id:toId, type:type||'associated-with', evidence:evidence||'', status:'accepted' }, meta);
  state.relationships.push(r); return r;
}
// Semantic neighbours (graph edges). Pass { contextual:true } for source-context associations instead.
function neighbours(id, opts){
  const wantCtx = !!(opts && opts.contextual);
  const out = [];
  state.relationships.forEach(r => {
    if (isContextual(r) !== wantCtx) return;
    if (r.from_id === id) out.push({ other:r.to_id, type:r.type, dir:'out', rel:r });
    if (r.to_id === id) out.push({ other:r.from_id, type:r.type, dir:'in', rel:r });
  });
  return out;
}
function relClassChip(r){
  if (!r.relation_class) return '<span class="chip rel-legacy" title="Saved before v1.7 — origin not recorded">unclassified</span>';
  const basis = r.basis && r.relation_class === 'inferred' ? ' · ' + r.basis : '';
  return `<span class="chip rel-${esc(r.relation_class)}">${esc(CLASS_LABEL[r.relation_class] || r.relation_class)}${esc(basis)}</span>`;
}
// Deliberate user promotion of a source-context association to a typed graph relationship.
function promoteContextual(relId, newType, note){
  const r = state.relationships.find(x => x.id === relId); if (!r || !isContextual(r)) return null;
  const clash = state.relationships.find(x => x !== r && x.from_id === r.from_id && x.to_id === r.to_id && x.type === newType && !isContextual(x));
  if (clash) { state.relationships = state.relationships.filter(x => x !== r); return clash; }
  r.promoted = { from_class:'contextual', from_type:r.type, from_reason:r.reason || '', at:now() };
  r.relation_class = 'user'; r.basis = 'user'; r.type = newType;
  if (note) r.note = note;
  touch(r); return r;
}

/* ---------- Extraction engine v2 (heuristic; proposal shape is the
   contract a future LLM extraction service will reuse) ----------
   Principles (from the owner's refinement feedback, 2026-12-01):
   - Identifying a phrase is not the same as deserving a knowledge object.
     Every candidate gets TWO scores: extraction confidence and
     object-worthiness, and a classification-aware gate decides what may
     be proposed as a persistent object.
   - The gate applies ONLY to automatic extraction. User-directed
     selection branching (createObject via the selection bar) is never
     gated: the user may investigate anything.
   - Explicit and AI-inferred proposals are labelled, with reasons.
   - Complete propositions are routed to CLAIMS, not suppressed: the
     verb/clause gate applies to object names, never to claims. */
const STOP_PHRASES = new Set(['The','This','That','These','Those','When','Then','And','But','For','With','From','Into','Over','Under','After','Before','However','Therefore','In Addition','Of Course','For Example','As Well','One Of','Some Of','Many Of','It Is','There Is','There Are']);
const PLACE_LEXICON = new Set(('botswana|nigeria|niger delta|london|liverpool|bristol|accra|lagos|abuja|niger|democratic republic of the congo|congo|central america|west africa|central africa|southern africa|south africa|africa|europe|france|guatemala|gaborone|biafra|chad|ghana|kenya|angola|zambia|zimbabwe|mozambique|ethiopia|sudan|egypt|libya|algeria|morocco|senegal|mali|cameroon|uganda|tanzania|somalia|india|pakistan|bangladesh|japan|korea|vietnam|iraq|iran|afghanistan|israel|palestine|ukraine|russia|germany|britain|england|scotland|wales|ireland|spain|portugal|italy|greece|turkey|brazil|argentina|chile|peru|colombia|venezuela|mexico|cuba|canada|united states|america|australia|indonesia|malaysia|thailand|myanmar|philippines|china|siberia|sahara|middle east|latin america|caribbean|scandinavia|balkans|amazon|nile|danube|himalayas|andes').split('|'));
const ENTITY_LEXICON = new Set(('de beers|debswana|shell|shell plc|glencore|totalenergies|chiquita brands international|united fruit company').split('|'));
const DEMONYMS = { 'central american':'Central America', 'central african':'Central Africa', 'nigerian':'Nigeria', 'botswanan':'Botswana', 'british':'Britain' };
const NAME_ALIASES = { 'drc':'Democratic Republic of the Congo', 'royal dutch':'Shell plc', 'total':'TotalEnergies' };
const SECTION_WORDS = new Set(['history','introduction','conclusion','summary','overview','background','significance','notes','references','contents','strategic']);
const FRAGMENT_VERBS = /\b(lost|lose|loses|losing|would|could|should|shall|will|flows?|controls?|controlled|became|become|is|are|was|were|has|have|had|do|does|did|gets?|got|makes?|made|takes?|took|gives?|gave|remains?|sits?|began|begins)\b/i;
const ORG_SIGNALS = /\b(plc|Ltd|Inc|Corp|Corporation|Company|Brands|Group|Holdings|Industries|Bank|University|Institute|Government|Ministry|Commission|Agency|Council|Party|Union|Association|Foundation|Church|Army|Parliament|Court|Airlines)\b/;

/* v1.7: structural understanding is semantic, not formatting-based.
   A segment is "framing" when it does discourse work (signposting, summarising,
   introducing) rather than carrying substance — judged by meta-discourse cues
   and by being a short verbless label, in any genre. */
const FRAMING_RE = /\b(short version|in short|to summari[sz]e|bottom line|key (points?|takeaways?)|worth noting|it (helps|is useful) to|let (us|me) (consider|examine|turn|look)|this (essay|article|chapter|response|section|paper) (argues|examines|discusses|considers|shows)|in this (essay|article|paper|chapter)|to be (accurate|rigorous|fair)|the argument is|what happened|why it matters|what (developed|followed)|long[- ]term effects?|this connects to|important nuance|having said that|with that said)\b/i;
const GENERIC_TERMS = new Set(['version','impact','example','examples','country','countries','infrastructure','wealth','capital','institution','institutions','structure','structures','system','systems','point','points','debate','benefit','benefits','legacy','effect','effects','today','systems']);
const DISCOURSE_WORDS = new Set(['what','why','how','when','where','who','which','these','those','this','that','many','some','both','each','other','another','during','while','early','later','first','second','final','former','latter','more','most','much','such','same','own','not','no','yes','well','now','then','here','there','today','enslaved','january','february','march','april','may','june','july','august','september','october','november','december',
  // v1.7 blind-test fix: weekdays are time words too
  'monday','tuesday','wednesday','thursday','friday','saturday','sunday','mondays','tuesdays','wednesdays','thursdays','fridays','saturdays','sundays']);
// Time expressions that must never be glued onto a name ("Keswick for Friday").
const TEMPORAL_WORD = /^(?:(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)days?|January|February|March|April|May|June|July|August|September|October|November|December|Christmas|Easter|Weekends?|Tonight|Tomorrow|Today)$/;
// "for" belongs inside a name only after an organisational head noun
// ("Institute for Fiscal Studies", "Department for Education").
const FOR_HEAD = /(Institute|Centre|Center|Department|Society|Council|Foundation|Committee|Commission|Office|Ministry|Agency|Fund|Association|Alliance|Coalition|Campaign|Trust|Union|League|Network|Partnership|Board|School|College|Programme|Program|Movement|Organi[sz]ation|Federation|Forum|Secretary|Minister|Commissioner|Coalition|Party)$/;
const ABBR_PLACES = new Set(['uk','us','usa','uae']);
// Named instruments: agreements, treaties, accords, pacts, charters,
// constitutions, declarations, protocols, decrees, memoranda, and "X Act".
const DOCUMENT_RE = /\b(Agreement|Accord|Treaty|Pact|Charter|Constitution|Declaration|Protocol|Memorandum|Decree)\b|\b[A-Z][a-z]+\s+Act\b/;
let lastRejections = [];
function getLastRejections(){ return lastRejections; }
function segRole(seg){
  if (/^\s*[•\-\*–]\s/.test(seg)) return 'substantive'; // list items carry content
  const fm = seg.match(FRAMING_RE);
  if (fm && (fm.index < 60 || seg.trim().split(/\s+/).length <= 14)) return 'framing';
  const words = seg.trim().split(/\s+/).filter(Boolean).length;
  const hasVerb = /\b(is|are|was|were|has|have|had|will|would|can|could|should|may|might|do|does|did|says?|said|argues?|shows?|means?|remains?|became|becomes|gave|made|built|kept|held|insured|received|produced|controlled|extracted|contributed|depended|accumulated|excluded|discovered|founded|operated|dominated|financed|created|established|shaped|persist|tends?|flows?|owns?|sits)\b/i.test(seg);
  if (words <= 7 && !hasVerb) return 'framing';
  return 'substantive';
}
function canonicalName(raw){
  let n = String(raw || '').trim().replace(/\s+/g, ' ').replace(/[\s.,;:]+$/, '').replace(/['’]s$/i, '');
  for (let i = 0; i < 3; i++) n = n.replace(/^(If|In|But|To|When|Then|And|Even|The|A|An|Also|So|Maybe|Perhaps|Actually|Plus|Oh|Anyway|Besides|Meanwhile|However|Though)\s+/i, '');
  n = n.replace(/^(Lieutenant-Colonel|Colonel|General|Professor|Dr|Mr|Mrs|Miss|Sir|Dame)\s+/, '');
  const key = normName(n);
  if (DEMONYMS[key]) return DEMONYMS[key];
  if (NAME_ALIASES[key]) return NAME_ALIASES[key];
  return n;
}
function identityKey(name){ return normName(name).replace(/\s+(plc|ltd|inc|gmbh)$/, ''); }
function classifyName(name){
  const key = identityKey(name);
  if (ABBR_PLACES.has(key)) return 'place';
  if (PLACE_LEXICON.has(key) || PLACE_LEXICON.has(normName(name))) return 'place';
  // v1.7 QC: an agreement/treaty is an instrument (document), not the
  // conference or negotiations that produced it — those stay events.
  if (DOCUMENT_RE.test(name)) return 'document';
  if (/^(Northern|Southern|Eastern|Western|Central|North|South|East|West)\s+[A-Z]/.test(name)) return 'place'; // Western Europe, Eastern Region
  if (/\b(Republic|Kingdom|Delta|Peninsula|Islands?|Strait|Desert|Lake|River|Mount|Mountain|National Park|Falls|Bay|Cape|Region|Province|District|Territory)\b/.test(name) && !ORG_SIGNALS.test(name)) return 'place';
  if (/(?:ans|ians|eans|ese)$/.test(name.split(/\s+/).pop()) && !ORG_SIGNALS.test(name)) return 'group'; // peoples and collectives: Africans, Europeans, Nigerians
  if (ENTITY_LEXICON.has(key) || ORG_SIGNALS.test(name)) return 'entity';
  if (/\b(War|Battle|Conference|Revolution|Election|Crisis|Coup|Summit|Negotiations?|Talks|Festival|Carnival|Olympics|Tournament|Championships?)\b/.test(name)) return 'event';
  return 'entity'; // an unknown proper noun is a thing/actor far more often than an idea; concepts come from the inferred lexicon or lowercase phrases
}
function worthinessOf(c){
  let w = 0.45;
  if (c.known) w = 0.85;
  if (/\s/.test(c.name)) w += 0.1;                    // a full multiword name is rarely accidental
  if (c.count >= 3) w += 0.1; else if (c.count === 2) w += 0.05;
  if (c.inHeading) w += 0.05;
  if (c.inListStrong) w += 0.15;                      // one meaningful mention can be enough: a list, example or citation
  if (c.cited) w += 0.15;
  return Math.min(w, 0.97);
}

/* Inferred-concept lexicon: a signal match alone is NOT enough — a concept
   is proposed only with its supporting passage(s), a reason, and a
   centrality judgement (central = 2+ distinct signals or the source's
   organising theme; peripheral = a single passing signal). */
const CONCEPT_LEXICON = [
  { name:'Capital accumulation', signals:[/capital accumulation/i, /foundational capital/i, /became foundational capital/i], why:'The source argues that wealth extracted under slavery became the founding capital of modern economies.' },
  { name:'Intergenerational wealth', signals:[/intergenerational wealth/i, /wealth passed down/i, /passed down generations/i], why:'The source traces present wealth gaps to assets accumulated under slavery and transmitted across generations.' },
  { name:'Racial wealth gap', signals:[/racial wealth gaps?/i, /wealth gaps persist/i], why:'The source links historical exclusion from property ownership to wealth gaps that persist today.' },
  { name:'Economic imperialism', centralSignals:[/imperialism/i], signals:[/imperial-style|imperialism|Françafrique/i, /formal empire/i], why:'The source repeatedly frames corporate leverage over sovereign states as a modern form of imperial power.' },
  { name:'Resource sovereignty', centralSignals:[/formal sovereignty/i, /control without full ownership/i], signals:[/formal sovereignty/i, /owns \d+\s?% of/i, /technically own resources/i], why:'The source contrasts formal state ownership of resources with who actually controls them — the sovereignty question.' },
  { name:'Vertical integration', signals:[/vertically integrated/i, /controlled:\s*•?\s*land/i], why:'A single firm controlling land, transport and ports in one chain is the textbook pattern of vertical integration.' },
  { name:'Technological dependency', signals:[/technical and capital dependency/i, /controls technology/i, /technology, logistics, and expertise/i, /expertise/i], why:'Host states are described as relying on foreign firms for technology and expertise they cannot easily replace.' },
  { name:'Capital dependency', signals:[/technical and capital dependency/i, /foreign capital/i], why:'Host countries are described as relying on foreign capital as one leg of the dependency loop.' },
  { name:'Corporate market power', signals:[/market-making power/i, /controlled global pricing/i, /price-setting influence/i, /control of markets/i], why:'Firms are described as setting prices and deciding who may buy — power over the market itself, not just a share of it.' },
  { name:'Resource nationalism', signals:[/pushed back/i, /moving aggregation/i], why:'Host states renegotiating or repatriating control (Botswana) is the resource-nationalism response.' },
  { name:'Global commodity chains', signals:[/global trading networks/i, /distribution channels/i], why:'Value is shown flowing through global distribution and trading networks controlled elsewhere.' },
];
const CONCEPT_LINKS = [
  { from:'Resource sovereignty', to:'Economic imperialism', type:'challenges', why:'Resource sovereignty is the counterpoint the source sets against economic imperialism: formal ownership without effective control.' },
  { from:'Technological dependency', to:'Resource control', type:'contributes-to', why:'The source argues dependency on foreign technology is one mechanism by which effective resource control stays abroad.' },
];
const EXPLICIT_CONCEPTS = [ { re:/resource[ -]control|resource leverage/i, name:'Resource control' } ];

function extractProposals(source){
  const text = source.raw_text.split(/\n/).map(l => /^([A-Z][A-Za-z]+):\s/.test(l) ? '⸻ ' + l : l).join('\n');
  const flat = text.replace(/\s+/g, ' ');
  const rejected = [];
  const rawLines = text.split(/\n/);
  const isStructuralLine = l => /^\s*[•\-\*–]\s+/.test(l) ? false : (/^#{1,4}\s+/.test(l) || /^\s*(?:\S+\s+)?\d+\)\s+/.test(l) || (/^([A-Z][A-Za-z0-9 ,&'’\-]{3,60}):\s*$/.test(l) && l.trim().split(/\s+/).length <= 6) || segRole(l) === 'framing');
  const listLines = rawLines.filter(l => /^\s*[•\-\*–]\s+/.test(l) || /(like|including|such as)\s+[A-Z]/.test(l));
  const allSegs = flat.split(/⸻/).flatMap(part => part.split(/(?<=[.!?])\s+/));
  const esc = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const framingOnly = name => {
    const lines = rawLines.filter(l => l.includes(name));
    if (lines.length && lines.every(isStructuralLine)) return true;
    const segsWith = allSegs.filter(x => x.includes(name));
    return segsWith.length > 0 && segsWith.every(x => segRole(x) === 'framing');
  };
  const inList = name => listLines.some(l => l.includes(name)) || allSegs.some(x => /(like|including|such as)\s+[^.]*$/.test(x) && x.includes(name));
  const citedIn = name => new RegExp(esc(name) + '\\s*\\(\\d{4}\\)').test(flat);
  const candidates = new Map(); // identityKey -> candidate
  const addCand = (rawName, evidence, opts) => {
    opts = opts || {};
    const name = canonicalName(rawName);
    if ((name.length < 3 && !ABBR_PLACES.has(normName(name))) || name.length > 60) return;
    if (source && normName(name) === normName(source.title || '')) return; // a source never proposes itself
    if (STOP_PHRASES.has(name)) return;
    if (FRAGMENT_VERBS.test(name)) return;            // object names are not clauses
    if (/[:;—]/.test(name) || name.split(/\s+/).length > 6) return;
    if (/\s(No|Mr|Mrs|Dr|St)$/.test(name)) return;
    if (!/\s/.test(name) && (SECTION_WORDS.has(normName(name)) || ['western','eastern','northern','southern','foreign','local','global'].includes(normName(name)))) return;
    const key = identityKey(name);
    const cur = candidates.get(key) || { name, count:0, midCount:0, evidence:'', inHeading:false, quoted:false };
    cur.count++; if (opts.mid) cur.midCount++;
    if (opts.heading) cur.inHeading = true;
    if (opts.quoted) cur.quoted = true;
    if (!cur.evidence && evidence) cur.evidence = evidence;
    if (name.length > cur.name.length) cur.name = name; // keep the fullest form (Shell -> Shell plc)
    candidates.set(key, cur);
  };
  const harvestPhrases = (chunk, opts) => {
    let m;
    const re = /[A-Z][A-Za-zÀ-ÿ'’-]*(?:[ \t]+(?:(?:of|the|and|de|da|di|van|von|for)[ \t]+)*[A-Z][A-Za-zÀ-ÿ'’-]*)+/g;
    while ((m = re.exec(chunk)) !== null) {
      // v1.7 blind-test fix: "Keswick for Friday and Saturday" is a place plus
      // a time, not one name. Split at "for" unless it follows an organisational
      // head noun, and drop any piece made only of time words and connectors.
      const pieces = m[0].split(/[ \t]+for[ \t]+/);
      const keep = (pieces.length > 1 && FOR_HEAD.test(pieces[0])) ? [m[0]] : pieces;
      keep.forEach(pc => {
        const words = pc.split(/[ \t]+/).filter(w => !/^(of|the|and|de|da|di|van|von|for)$/.test(w));
        if (!words.length || words.every(w => TEMPORAL_WORD.test(w))) return;
        if (!/\s/.test(pc.trim())) return; // single words are handled (with their own evidence tests) by the word scan below
        addCand(pc, sentenceContaining(text, pc), opts);
      });
    }
    const are = /\b[A-Z]{2,4}\b/g;
    while ((m = are.exec(chunk)) !== null) { if (ABBR_PLACES.has(normName(m[0]))) addCand(m[0], sentenceContaining(text, m[0]), Object.assign({}, opts, { mid:true })); }
    const wre = /\b[A-Z][a-z]{2,}\b/g;
    while ((m = wre.exec(chunk)) !== null) {
      if (chunk[m.index + m[0].length] === '/') continue;
      const before = chunk.slice(Math.max(0, m.index - 2), m.index);
      addCand(m[0], sentenceContaining(text, m[0]), Object.assign({}, opts, { mid: /[a-z0-9,)>]\s$/.test(before) }));
    }
  };
  // Headings: markdown, "N) Title" section heads, short colon lines
  const headingPairs = []; // [entityName, placeName] from "X in Y" / "X & Y" headings
  text.split(/\n/).forEach(line => {
    const hm = line.match(/^#{1,4}\s+(.+)$/) || line.match(/^\s*(?:\S+\s+)?\d+\)\s+(.+)$/) || line.match(/^([A-Z][A-Za-z0-9 ,&'’\-]{3,60}):\s*$/);
    if (hm) {
      const h = hm[1].replace(/\s*\(.*\)\s*$/, '');
      harvestPhrases(hm[1], { heading:true });
      const inM = h.match(/^(.+?)\s+in\s+(.+)$/); const ampM = h.match(/^(.+?)\s*&\s*(.+)$/);
      const pair = inM || ampM;
      if (pair) headingPairs.push([canonicalName(pair[1]), canonicalName(pair[2].replace(/\s+(diamonds|oil and gas|cobalt)$/i, ''))]);
    }
  });
  // Body
  harvestPhrases(text, {});
  // Quoted terms are explicit concepts ("banana republic", "Françafrique")
  let qm; const qre = /["“]([^"”]{3,40})["”]/g;
  while ((qm = qre.exec(text)) !== null) { if (/^[A-ZÀ-Þ]/.test(qm[1]) || /\s/.test(qm[1])) addCand(qm[1], sentenceContaining(text, qm[1]), { quoted:true }); }
  let nm; const nre = /(?:called|known as)\s+([A-Za-z][A-Za-z ]{2,40}?)(?=\s*[.:,;—]|\s+\(|$)/gi;
  while ((nm = nre.exec(flat)) !== null) { const nn = nm[1].trim(); if (nn.split(/\s+/).length <= 5 && !/^(the|a|an)\s/i.test(nn) || /^the\s/i.test(nn)) addCand(nn.charAt(0).toUpperCase() + nn.slice(1), sentenceContaining(text, nm[0]), { quoted:true }); }
  // Joint-venture partners: "joint venture, Debswana (Botswana government + De Beers)"
  const jvLinks = [];
  const jv = flat.match(/joint venture,\s*([A-Z][A-Za-z]+)\s*\(([^)]+)\+\s*([^)]+)\)/);
  if (jv) {
    addCand(jv[1], sentenceContaining(text, jv[1]), {});
    [jv[2], jv[3]].forEach(p => { const pn = canonicalName(p.trim().replace(/government$/i, 'government')); addCand(pn, sentenceContaining(text, p.trim()), {}); jvLinks.push([canonicalName(jv[1]), pn]); });
  }
  // Known names are worth proposing even when a note writes them in
  // lowercase — scan the lexicons case-insensitively before finalising.
  const ENTITY_DISPLAY = { 'de beers':'De Beers', 'debswana':'Debswana', 'shell':'Shell', 'shell plc':'Shell plc', 'glencore':'Glencore', 'totalenergies':'TotalEnergies', 'chiquita brands international':'Chiquita Brands International', 'united fruit company':'United Fruit Company' };
  [...PLACE_LEXICON].forEach(k => { if (new RegExp('\\b' + esc(k) + '\\b', 'i').test(flat)) addCand(k.replace(/\b\w/g, ch => ch.toUpperCase()), sentenceContaining(text, k), { mid:true }); });
  [...ENTITY_LEXICON].forEach(k => { if (new RegExp('\\b' + esc(k) + '\\b', 'i').test(flat)) addCand(ENTITY_DISPLAY[k] || k, sentenceContaining(text, k), { mid:true }); });
  // Split "A and B" only when both sides are independently recognisable
  // entities (multiword, lexicon-known, or used elsewhere on their own) —
  // legitimate names containing "and" are left whole.
  [...candidates.values()].filter(c => /\s+and\s+/i.test(c.name)).forEach(c => {
    const parts = c.name.split(/\s+and\s+/i);
    if (parts.length !== 2) return;
    const independent = p => /\s/.test(p) || PLACE_LEXICON.has(identityKey(p)) || ENTITY_LEXICON.has(identityKey(p)) || ABBR_PLACES.has(identityKey(p)) ||
      (flat.match(new RegExp('\\b' + esc(p) + '\\b', 'g')) || []).length > (flat.match(new RegExp('\\b' + esc(c.name) + '\\b', 'g')) || []).length;
    if (parts.every(independent)) {
      parts.forEach(p => addCand(p, sentenceContaining(text, p), {}));
      candidates.delete(identityKey(c.name));
      rejected.push({ name: c.name, reason: 'Split into separate entities: ' + parts.join(' · ') });
    }
  });
  // Single-word candidates need evidence of real use: lexicon, quotation,
  // heading, repetition, or mid-sentence occurrence — not just capitalisation.
  const multiCands = [...candidates.values()].filter(c => /\s/.test(c.name));
  candidates.forEach((c, key) => {
    if (/\s/.test(c.name)) return;
    const hosts = multiCands.filter(n => new RegExp('(^|\\s)' + c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\s|$)', 'i').test(n.name));
    if (!hosts.length) return;
    const sumHosts = hosts.reduce((a, h) => a + h.count, 0);
    const signalHost = hosts.find(h => ORG_SIGNALS.test(h.name) || /\b(War|Battle|Agreement|Treaty|Conference|Revolution|Election|Crisis|Coup|Summit|Republic|Kingdom|Delta|Accord)\b/.test(h.name));
    const ofHost = hosts.find(h => new RegExp('of\\s+' + c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i').test(h.name) && classifyName(h.name) === 'place');
    // A surname that is the final word of a full person name is the same person.
    const personHost = hosts.find(h => h.name.split(/\s+/).pop() === c.name && h.name.split(/\s+/).length <= 3 && !ORG_SIGNALS.test(h.name) && !/['’]|\bof\b/i.test(h.name) && classifyName(h.name) === 'entity');
    // A short form used only with the definite article ("the Volta") is the
    // long form shortened, not a separate object.
    const standalone = flat.split(c.name).length - 1 - hosts.reduce((a, h) => a + (flat.split(h.name).length - 1), 0);
    const defRef = standalone > 0 && (flat.match(new RegExp('\\b' + c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'g')) || []).length - hosts.reduce((a, h) => a + h.count, 0) <= standalone &&
      [...flat.matchAll(new RegExp('(?<!Lake |River |Mount )\\b' + c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'g'))].every(m => /the\s$/i.test(flat.slice(Math.max(0, m.index - 5), m.index)) || /of\s$/i.test(flat.slice(Math.max(0, m.index - 4), m.index)));
    const host = personHost || ofHost || signalHost || (sumHosts >= c.count ? hosts.sort((a, b) => b.count - a.count)[0] : null) || (defRef ? hosts.sort((a, b) => b.name.length - a.name.length)[0] : null);
    if (host) { host.aliases = host.aliases || []; if (!host.aliases.includes(c.name)) host.aliases.push(c.name); candidates.delete(key); }
  });
  candidates.forEach((c, key) => {
    const single = !/\s/.test(c.name);
    c.type = c.quoted && !PLACE_LEXICON.has(identityKey(c.name)) && !ENTITY_LEXICON.has(identityKey(c.name)) ? 'concept' : classifyName(c.name);
    c.known = PLACE_LEXICON.has(identityKey(c.name)) || ENTITY_LEXICON.has(identityKey(c.name)) || c.quoted || ABBR_PLACES.has(identityKey(c.name));
    if (!c.known && (ORG_SIGNALS.test(c.name) || /\b(Republic|Kingdom|Delta|Peninsula|War|Battle|Agreement|Treaty|Conference|Revolution|Election|Crisis|Coup|Summit|Accord)\b/.test(c.name))) c.known = true;
    c.cited = citedIn(c.name);
    const listBullet = rawLines.some(l => /^\s*[•\-\*–]\s+/.test(l) && l.includes(c.name) && new RegExp(esc(c.name) + '\\s+(has|is|was|were|insured|received|holds?|operates|runs?)\\b').test(l));
    c.inListStrong = (inList(c.name) && (!single || c.known)) || listBullet || c.cited;
    c.framingOnly = !c.known && framingOnly(c.name);
    if (single && DISCOURSE_WORDS.has(normName(c.name))) { rejected.push({ name: c.name, reason: 'Discourse or framing word, not a name — its passages stay on the source.' }); candidates.delete(key); return; }
    if (single && GENERIC_TERMS.has(normName(c.name)) && !c.known) { rejected.push({ name: c.name, reason: 'Generic term without a qualifier — the substance is carried by claims, not a standalone object.' }); candidates.delete(key); return; }
    if (c.framingOnly) { rejected.push({ name: c.name, reason: 'Appears only in structural/framing text (signposts, headings), never in a substantive passage.' }); candidates.delete(key); return; }
    if (single && !c.known && !c.inHeading && c.count < 2 && c.midCount < 1 && !c.inListStrong) { rejected.push({ name: c.name, reason: 'Single mention with no corroborating context (not a list item, citation, heading or known name).' }); candidates.delete(key); return; }
    // A bare institution noun ("University") capitalised only by sentence
    // position has no independent identity in the source.
    if (single && ['university','bank','hospital','school','company','government','church','court'].includes(normName(c.name)) && c.midCount < 1) { rejected.push({ name: c.name, reason: 'Generic institution noun with no specific identity in this source.' }); candidates.delete(key); return; }
    // Place-leaning usage: mentioned with place prepositions and never as
    // the subject of a verb (Kakum, Osu) — reclassify from entity to place.
    // v1.7 QC: the preposition must be a whole word ("cousin Efua" is not
    // "in Efua"); a clause subject may follow a transcript speaker label
    // ("Tunde: Efua said…"); and a clear person cue — kinship/role noun,
    // "a woman called X", a person-only verb, or X as the object of
    // message/call/ask — keeps the name a person whatever geography is nearby.
    if (c.type === 'entity' && !c.known) {
      const n = esc(c.name);
      const mentions = allSegs.filter(x => x.includes(c.name));
      const prep = mentions.filter(x => new RegExp('\\b(to|in|at|near|from|into|towards|for)\\s+' + n + '\\b').test(x)).length;
      const subj = mentions.some(x => new RegExp('^\\s*(?:[•\\-\\*]\\s*)?(?:[A-Z][A-Za-z]+:\\s+)?' + n + '\\s+(is|was|has|had|said|says|lives|lived|runs|works|owns|did|insisted|thinks|told|recommended|wants|knows)\\b').test(x));
      const personCue = mentions.some(x =>
        new RegExp('\\b(?:my|his|her|their|our|your)\\s+(?:cousin|friend|brother|sister|mother|mum|mom|father|dad|aunt|auntie|uncle|wife|husband|partner|colleague|boss|son|daughter|niece|nephew|grandmother|grandfather|grandma|grandpa|neighbou?r|flatmate|housemate|classmate|teacher|doctor)\\s+' + n + '\\b', 'i').test(x) ||
        new RegExp('\\b(?:woman|man|person|guy|girl|boy|lady|gentleman)\\s+(?:called|named)\\s+' + n + '\\b', 'i').test(x) ||
        new RegExp('\\b' + n + '\\s+(?:said|says|told|recommended|thinks|thought|asked|replied|texted|messaged|lives|lived|works|worked)\\b').test(x) ||
        new RegExp('\\b(?:message|text|call|ring|email|ask|tell|thank)\\s+' + n + '\\b', 'i').test(x));
      if (mentions.length && prep >= 1 && !subj && !personCue) c.type = 'place';
    }
  });

  const proposals = [];
  const push = (kind, payload, extra) => proposals.push(Object.assign(base(), Object.assign({ id:uid('prop'), kind, status:'pending', created_by:'extraction', source_id:source.id }, extra, { payload })));
  const proposedNames = new Map(); // identityKey -> display name
  const candList = [...candidates.values()].map(c => Object.assign({}, c, { worthiness: worthinessOf(c) }))
    .filter(c => { if (c.worthiness < 0.5) { rejected.push({ name: c.name, reason: 'Worthiness ' + Math.round(worthinessOf(c) * 100) + '% — evidence too weak: ' + (c.count <= 1 ? 'a single uncorroborated mention' : 'mentions do not establish an independent object') + '.' }); return false; } return true; })
    .sort((a, b) => b.worthiness - a.worthiness || b.count - a.count).slice(0, 25);
  candList.forEach(c => {
    proposedNames.set(identityKey(c.name), c.name);
    const conf = Math.min(0.5 + c.count * 0.1, 0.95);
    if (findObjectByName(c.name)) {
      push('link-existing', { name:c.name }, { evidence:c.evidence, confidence:conf, worthiness:c.worthiness, origin:'explicit', reason:'Already a knowledge object — this source mentions it too.' });
    } else {
      push('object', { name:c.name, type:c.type, aliases:c.aliases || [] }, { evidence:c.evidence, confidence:conf, worthiness:c.worthiness, origin:'explicit',
        reason: c.type === 'place' ? 'An independently identifiable place, named in the source.' : c.type === 'entity' ? 'An independently identifiable organisation/actor, named in the source.'
          : c.type === 'document' ? 'A named agreement or instrument in the source — a document, distinct from the meeting or negotiations that produced it.' : 'A named subject in the source that can be investigated independently.' });
    }
  });
  // Explicit concept phrases (e.g. "resource control")
  EXPLICIT_CONCEPTS.forEach(ec => {
    if (ec.re.test(flat) && !proposedNames.has(identityKey(ec.name)) && !findObjectByName(ec.name)) {
      proposedNames.set(identityKey(ec.name), ec.name);
      push('object', { name:ec.name, type:'concept' }, { evidence: sentenceContaining(text, flat.match(ec.re)[0]), confidence:0.7, worthiness:0.65, origin:'explicit', reason:'The source uses this term for the pattern it describes.' });
    }
  });
  // Inferred concepts: signals + supporting passages + centrality
  const inferredNames = new Set();
  const blocks = flat.split(/⸻/).map(b => b.trim()).filter(Boolean);
  const isSynthBlock = b => /big pattern|final reality|reality check|conclusion/i.test(b.slice(0, 140));
  CONCEPT_LEXICON.forEach(entry => {
    const hits = entry.signals.filter(re => re.test(flat));
    if (!hits.length) return;
    const passages = [...new Set(hits.map(re => sentenceContaining(text, flat.match(re)[0])).filter(Boolean))].slice(0, 3);
    /* Importance is explanatory, not a mention count: is the concept part of
       the source's own synthesis (pattern/conclusion blocks)? Is it developed
       (several distinct signals in one place) or spread across examples?
       Is it the source's subject (title / thesis-level signal)? */
    const perBlock = blocks.map(b => entry.signals.filter(re => re.test(b)).length);
    const synthHit = blocks.some((b, i) => isSynthBlock(b) && perBlock[i] > 0);
    const exBlocks = blocks.filter((b, i) => !isSynthBlock(b) && perBlock[i] > 0).length;
    const developed = perBlock.some(n => n >= 2);
    const titleHit = entry.signals.some(re => re.test(source.title || ''));
    const centralSignal = (entry.centralSignals || []).some(re => re.test(flat));
    const score = (synthHit ? 2 : 0) + (hits.length >= 2 ? 1 : 0) + (developed ? 1 : 0) + (exBlocks >= 2 ? 1 : 0);
    let centrality, conf, worth;
    if ((titleHit || centralSignal) && (synthHit || developed || hits.length >= 2)) { centrality = 'central'; conf = 0.65; worth = 0.7; }
    else if (score >= 3) { centrality = 'supporting'; conf = 0.55; worth = 0.6; }
    else { centrality = 'peripheral'; conf = 0.45; worth = 0.45; }
    inferredNames.add(entry.name);
    if (proposedNames.has(identityKey(entry.name)) || findObjectByName(entry.name)) return;
    proposedNames.set(identityKey(entry.name), entry.name);
    push('object', { name:entry.name, type:'concept' }, { evidence: passages[0] || '', evidence_passages: passages, confidence: conf, worthiness: worth, origin:'inferred', centrality,
      reason: entry.why + ' [Importance: ' + centrality + ' — ' + [synthHit ? 'used in the source\'s own synthesis' : '', developed ? 'developed with several distinct signals' : '', exBlocks >= 2 ? 'recurs across examples' : '', (titleHit || centralSignal) ? 'thesis-level for this source' : ''].filter(Boolean).join('; ') + ']' });
  });
  // Claims: complete declarative propositions (the verb gate does NOT apply)
  const claimTexts = [];
  const segs = flat.split(/⸻/).flatMap(part => part.split(/(?<=[.!?])\s+/));
  segs.flatMap(x => x.split('•')).forEach(s => {
    s = s.trim().replace(/^.*?👉\s*/, '').replace(/\s+/g, ' ');
    const frame = s.match(/^([\s\S]{0,120}:)\s+(?=[A-Z])/);
    if (frame && /\b(is|are|was|were)$/.test(frame[1].replace(/:$/, '').trim())) s = s.slice(frame[0].length);
    if (/[•]/.test(s) || /^\s*\d+\)/.test(s)) return;
    const colon = s.match(/^([^:]{3,60}):\s*(.+)$/);
    let body = colon ? colon[2] : s;
    body = body.charAt(0).toUpperCase() + body.slice(1);
    if (colon && !/\b(is|are|was|were|be|been|should|would|must|can|cannot|can't|argues?|shows?|means?|proves?|keeps?|defends?|benefits?|dominates?|rises?|falls?|flows?|controls?|rely|relies|own|owns|sits|remains?|often|tends?|depends?|contributes?|becomes?|became|did|does|got|gets)\b/i.test(body) && /\b(rely|own|controls?|is|are)\b/i.test(colon[1])) body = (colon[1] + ' ' + body).trim();
    body = body.replace(/\s+\d+\s*$/, '').replace(/\s+(Long-term effects?|Why it matters( today)?|What happened|What developed)\s*$/i, '');
    const words = body.split(/\s+/);
    const pos0 = flat.indexOf(body.slice(0, 40)) / Math.max(flat.length, 1);
    if (words.length < 6 || words.length > 45) return;
    if (words.length > 34 && !(pos0 < 0.25 || /\b(that|because|although|even though|while|since)\b/i.test(body))) return; // long claims must be thesis-like: early or explicitly qualified
    if (!/^[A-Z]/.test(body) || /:$/.test(body)) return;
    body = body.split(/\s+\d+\)\s+/)[0];
    if (/^(If|When|To|But|And|It would|This is|These are not identical)/i.test(body)) return;
    if (/\?$/.test(body)) return; // questions are proposed as questions, below
    if (!/\b(is|are|was|were|be|been|should|would|must|can|cannot|can't|argues?|shows?|means?|proves?|keeps?|defends?|benefits?|dominates?|rises?|falls?|flows?|controls?|rely|relies|own|owns|sits|remains?|often|tends?|depends?|contributes?|becomes?|became|did|does|got|gets)\b/i.test(body)) return;
    const kw = (body.match(/control|power|sovereignt|depend|market|capital|technolog|empire|ownership|resources?/gi) || []).length;
    const pos = flat.indexOf(body.slice(0, 40)) / Math.max(flat.length, 1);
    const marker = /\b(often|still|even|despite|therefore|thus|in fact)\b/i.test(body) ? 1 : 0;
    claimTexts.push({ text: body.charAt(0).toUpperCase() + body.slice(1), score: kw * 2 + (pos > 0.6 ? 1 : 0) + marker + (pos < 0.15 && /\b(argue|argues|built on|persist|partly built)\b/i.test(body) ? 3 : 0) });
  });
  /* Speech acts (v1.7 QC). "decision" is reserved for an explicit, already-
     made commitment ("we've decided", "I booked", "we're going with") so that
     nothing can later become a task or commitment on the strength of a
     suggestion. "We should…", "let's…", "how about…" are proposals. When
     unsure, the conservative label wins: proposal, never decision. */
  const speechAct = t => {
    if (/\b(?:we|I)(?:'ve| have)?\s+(?:now\s+|already\s+|finally\s+)?(?:decided|agreed to|settled on|committed to|chosen|booked|confirmed|signed up)\b/i.test(t) ||
        /\b(?:we|I)(?:'re| are|'m| am)\s+going with\b/i.test(t) || /\b(?:it's|it is|that's|that is)\s+(?:decided|settled|agreed)\b/i.test(t)) return 'decision';
    if (/\b(I|We)\b[^.]*\b(prefer|rather|like|love|hate)\b/i.test(t)) return 'preference';
    if (/\b(I|We)\b[^.]*\b(want|intend|plan|hope to)\b/i.test(t) || /\b(?:I|we)(?:['’]ll| will| shall)\b/i.test(t) ||
        /\b(?:I|we)(?:['’]re| are|['’]m| am)\s+(?:going to|gonna|planning to)\b/i.test(t)) return 'intention';
    if (/\b(?:we|I|you)\s+(?:should|could|ought to|might want to|may want to)\b/i.test(t) || /\blet'?s\b/i.test(t) || /\b(?:how|what) about\b/i.test(t) ||
        /\bwhy (?:don't|not)\b/i.test(t) || /\bshall we\b/i.test(t) || /\b(?:I|we)\s+(?:suggest|recommend|propose)\b/i.test(t)) return 'proposal';
    return 'assertion';
  };
  [...new Map(claimTexts.map(c => [normName(c.text), c])).values()].sort((a, b) => b.score - a.score).slice(0, 5).forEach(cl => {
    const sa = speechAct(cl.text);
    push('object', { name: cl.text.replace(/[.\s]+$/, ''), type:'claim', speech_act: sa }, { evidence: cl.text, confidence:0.65, worthiness:0.6, origin:'explicit',
      reason: sa === 'assertion' ? 'A complete proposition stated in the source — stored as a claim with provenance “extracted” and status “unverified”; accepting it does not establish it as fact.'
        : sa === 'proposal' ? 'A proposal or suggestion expressed in the source — stored as a claim with speech-act “proposal”: nobody has committed to it, and it is not a factual assertion or a decision.'
        : (/^[aeiou]/.test(sa) ? 'An ' : 'A ') + sa + ' expressed in the source — stored as a claim with speech-act “' + sa + '”, not as a factual assertion.' });
  });
  // Questions: preserved as questions wherever they occur in the argument
  const questionSegs = [];
  // In notes and transcripts, line breaks are boundaries too — a question
  // rarely spans lines, and lines without punctuation must not merge.
  text.split(/\n/).flatMap(l => l.split(/(?<=[.!?])\s+/)).flatMap(x => x.split('•')).forEach(s => {
    const t = s.trim().replace(/^.*?👉\s*/, '').replace(/^[A-Z][A-Za-z]+:\s*/, '').replace(/\s+/g, ' ');
    if (!/\?/.test(t)) return;
    const qm = t.match(/\b(?:Was|Were|Is|Are|Do|Does|Did|Can|Could|Should|Would|Why|How|What|When|Where|Who|Which|Will|Have|Has|Had)\b[^?]*\?/i) || (/\?$/.test(t) ? [t] : null);
    if (!qm) return;
    const w = qm[0].split(/\s+/).length;
    if (w < 5 || w > 30) return;
    questionSegs.push(qm[0].replace(/^[-•*]\s*/, '').charAt(0).toUpperCase() + qm[0].replace(/^[-•*]\s*/, '').slice(1));
  });
  [...new Set(questionSegs)].slice(0, 3).forEach(q => {
    push('object', { name: q, type:'question' }, { evidence: q, confidence:0.6, worthiness:0.55, origin:'explicit',
      reason:'A question posed in the source, preserved as a question — not converted into a claim.' });
  });
  // Relationships: only source-supported pairs, or clearly-labelled inferred ones
  const linkKeys = new Set();
  /* Relationship classes (v1.7 QC):
     explicit   — one source sentence states it (basis "stated")
     inferred   — the system's conclusion, labelled as such, with a basis:
                  "passage-supported" (the passage's content supports it but
                  no sentence states it) or "interpretive" (an analytical
                  reading of the source's argument)
     contextual — same passage, no stated relationship (basis "co-occurrence");
                  kept as a source-context association, never a graph edge
                  unless the user promotes it. */
  const addLink = (fromName, toName, type, evidence, rclass, reason, conf, basis) => {
    const a = proposedNames.get(identityKey(fromName)) || fromName, b = proposedNames.get(identityKey(toName)) || toName;
    if (identityKey(a) === identityKey(b)) return;
    const key = [identityKey(a), identityKey(b)].sort().join('|') + '|' + type;
    if (linkKeys.has(key)) return; linkKeys.add(key);
    basis = basis || (rclass === 'explicit' ? 'stated' : rclass === 'contextual' ? 'co-occurrence' : 'interpretive');
    push('link', { from:a, to:b, type, from_type: classifyName(a), to_type: classifyName(b) }, { evidence: evidence || '', confidence: conf || 0.55, worthiness: rclass === 'explicit' ? 0.7 : rclass === 'inferred' ? 0.5 : 0.4, origin: rclass, relation_class: rclass, basis, reason });
  };
  // Explicit semantic relationships — directly established by the source
  jvLinks.forEach(([a, b]) => addLink(a, b, 'joint-venture-partner', sentenceContaining(text, a), 'explicit', 'Named as joint-venture partners in the source.', 0.85));
  const own = flat.match(/([A-Z][A-Za-z]*(?:\s+[A-Z][A-Za-z]*)*)\s+owns\s+(\d+)\s?%\s+of\s+([A-Z][A-Za-z]+)/);
  if (own) addLink(own[3], canonicalName(own[1]), 'owned-by', ((text.split(/\n/).find(l => l.includes(own[3]) && /\bowns\s+\d+\s?%/.test(l)) || '').replace(/^[\s•\-*]+/, '').trim() || sentenceContaining(text, own[3])), 'explicit', 'The source states ' + own[1].trim() + ' owns ' + own[2] + '% of ' + own[3] + '.', 0.85);
  headingPairs.forEach(([a, b]) => {
    if (!(proposedNames.has(identityKey(a)) && proposedNames.has(identityKey(b)))) return;
    let type = 'associated-with', reason = 'Paired in a section heading of the source.', rclass = 'explicit', basis;
    if (classifyName(b) === 'place') {
      const blk = blocks.find(x => x.includes(a)) || flat;
      // A heading alone does not establish a relationship. The section body
      // must actually describe operations there; otherwise this is contextual.
      // Even then no single sentence says "A operates in B": the link is the
      // system's inference from the passage — well supported, but inferred.
      if (/\b(operat|joint venture|mines?|mining|extract|drill|plantation|production|exploration)\b/i.test(blk)) {
        type = /\b(mine|mining|cobalt|minerals?)\b/i.test(blk) ? 'mining-operations-in' : 'operates-in';
        rclass = 'inferred'; basis = 'passage-supported';
        reason = 'Inferred from the passage: the section on ' + a + ' describes its operations in ' + b + ', but no single sentence states this relationship.';
      } else { rclass = 'contextual'; reason = 'The source devotes a section to ' + a + ' in ' + b + ', but does not state a specific relationship.'; }
    }
    // Evidence for an inference = the passage sentences it rests on: one that
    // names both, or else the sentence naming the place plus the sentence
    // describing the firm's operations (headings excluded).
    let ev = sentenceContaining(text, a);
    if (rclass === 'inferred') {
      const aShort = a.split(/\s+/)[0];
      const sents = (blocks.find(x => x.includes(a)) || '').split(/(?<=[.!?])\s+|•/).map(x => x.trim()).filter(x => x && !/\d\)\s/.test(x));
      const hasA = x => x.includes(a) || x.includes(aShort), hasB = x => x.includes(b), ops = x => /\b(operat|joint venture|mines?|mining|extract|drill|plantation|production|exploration|stakes?|dominated)\b/i.test(x);
      const both = sents.find(x => hasA(x) && hasB(x) && ops(x)) || sents.find(x => hasA(x) && hasB(x));
      if (both) ev = both;
      else { const bS = sents.find(hasB), aS = sents.find(x => hasA(x) && ops(x)); ev = [bS, aS].filter(Boolean).join(' … ') || ev; }
    }
    addLink(a, b, type, ev.slice(0, 280), rclass, reason, rclass === 'contextual' ? 0.45 : 0.65, basis);
  });
  // Verb-stated relationships: the verb must sit between the two objects in
  // the same passage, in subject -> verb -> object order. A verb elsewhere in
  // the text is not proof of a relationship between any particular pair.
  const REL_VERBS = [ { re:/\bdepended (?:heavily |largely )?on\b/i, type:'depends-on' }, { re:/\bdepends on\b/i, type:'depends-on' }, { re:/\bcontributed to\b/i, type:'contributes-to' }, { re:/\bcontributes to\b/i, type:'contributes-to' } ];
  segs.flatMap(x => x.split(/[•;]/)).forEach(sg => { REL_VERBS.forEach(rv => { const m = sg.match(rv.re); if (!m) return; const idx = m.index;
    const before = candList.filter(c => sg.lastIndexOf(c.name, idx) >= 0).sort((a, b) => sg.lastIndexOf(b.name, idx) - sg.lastIndexOf(a.name, idx))[0];
    const after = candList.filter(c => sg.indexOf(c.name, idx) > idx).sort((a, b) => sg.indexOf(a.name, idx) - sg.indexOf(b.name, idx))[0];
    if (before && after && before.name !== after.name) addLink(before.name, after.name, rv.type, sg.trim().slice(0, 280), 'explicit', 'The source states this relationship directly: \u201C' + sg.trim().slice(0, 120) + '\u2026\u201D', 0.7);
  }); });
  // Contextual relationships — same passage, no stated relationship.
  // Labelled as such so they can be kept as references without becoming edges.
  let contextualCount = 0;
  segs.flatMap(x => x.split('•')).forEach(s => {
    if (segRole(s) === 'framing' || contextualCount >= 10) return;
    const present = candList.filter(c => s.includes(c.name) || s.includes(c.name.replace(/\s+plc$/i, '')));
    // A shared passage is meaningful when it contains several proposed
    // objects, or one of the source's major objects. Links form a star from
    // the passage's most prominent object rather than a clique.
    if (!(present.length >= 3 || present.some(c => c.count >= 3)) || present.length < 2) return;
    const hub = [...present].sort((a, b) => b.count - a.count)[0];
    present.filter(c => c !== hub && !normName(c.name).includes(normName(hub.name)) && !normName(hub.name).includes(normName(c.name))).slice(0, 4).forEach(c => { contextualCount++;
      addLink(hub.name, c.name, 'associated-with', s.trim().slice(0, 280), 'contextual', 'Appear in the same passage; the source does not state a specific relationship. The passage itself stays on the source either way.', 0.45); });
  });
  // Inferred relationships — the system's interpretation, labelled
  CONCEPT_LINKS.forEach(cl => {
    if (proposedNames.has(identityKey(cl.from)) && proposedNames.has(identityKey(cl.to))) addLink(cl.from, cl.to, cl.type, '', 'inferred', cl.why, 0.5);
  });
  // A pair with a real (explicit/inferred) relationship does not also need a contextual one
  const strongPairs = new Set(proposals.filter(p => p.kind === 'link' && p.relation_class !== 'contextual').map(p => [identityKey(p.payload.from), identityKey(p.payload.to)].sort().join('|')));
  for (let i = proposals.length - 1; i >= 0; i--) { const p = proposals[i]; if (p.kind === 'link' && p.relation_class === 'contextual' && strongPairs.has([identityKey(p.payload.from), identityKey(p.payload.to)].sort().join('|'))) proposals.splice(i, 1); }
  lastRejections = rejected;
  const rank = p => p.kind !== 'link' ? 0 : p.relation_class === 'explicit' ? 1 : p.relation_class === 'inferred' ? (p.basis === 'passage-supported' ? 2 : 2.5) : 3;
  proposals.sort((a, b) => rank(a) - rank(b));
  return proposals.slice(0, 60);
}
function guessType(name){ return classifyName(canonicalName(name)); }

/* ---------- Suggestions on request (v1.7) ----------
   Nothing is suggested automatically. "Suggest objects" on a source asks the
   AI on your own server (Anthropic or Google — whichever key the server has);
   if that is unavailable, you can choose the offline rule-based suggestions.
   Either way the proposals go to the Review Queue and nothing enters the
   graph until you accept it. */
function speakerLabel(speaker, src){
  if (speaker === 'user') return 'You';
  if (speaker === 'assistant') return (src && src.platform && !/^(Other|Personal note|Article \/ book|Google \/ web|X|Reddit)$/.test(src.platform)) ? src.platform + ' (AI)' : 'the AI assistant';
  return 'another participant or the author';
}
function supersedePending(sourceId){
  state.proposals.forEach(p => { if (p.status === 'pending' && p.source_id === sourceId) { p.status = 'superseded'; p.updated_at = now(); } });
}
// Convert the server's checked suggestions into ordinary Review Queue proposals.
function suggestionsToProposals(source, r){
  const by = 'ai:' + (r.provider || '?') + '/' + (r.model || '?');
  const props = [];
  const push = (kind, payload, extra) => props.push(Object.assign(base(), Object.assign({ id:uid('prop'), kind, status:'pending', created_by:by, source_id:source.id }, extra, { payload })));
  const score = { central:[0.9, 0.9], supporting:[0.8, 0.75], peripheral:[0.65, 0.6] };
  const typeOf = new Map();
  (r.objects || []).forEach(o => {
    typeOf.set(normName(o.name), o.type);
    const [conf, worth] = score[o.importance] || score.supporting;
    const existing = findObjectByName(o.name, o.type) || (o.aliases || []).map(a => findObjectByName(a, o.type)).find(x => x && x.type === o.type);
    if (existing) { push('link-existing', { name: existing.name }, { evidence: o.quote, confidence: conf, worthiness: worth, origin: o.origin, reason: 'Already a knowledge object — this source mentions it too. ' + (o.reason || '') }); return; }
    push('object', { name: o.name, type: o.type, aliases: o.aliases || [] }, { evidence: o.quote, confidence: conf, worthiness: worth, origin: o.origin, centrality: o.importance, reason: o.reason || '' });
  });
  (r.claims || []).forEach(c => {
    const who = speakerLabel(c.speaker, source);
    push('object', { name: c.text.replace(/^[-•*\s]+/, '').replace(/[.\s]+$/, ''), type:'claim', speech_act: c.speech_act || 'assertion', speaker: c.speaker }, { evidence: c.text, confidence: 0.75, worthiness: 0.7, origin:'explicit',
      reason: (c.speech_act && c.speech_act !== 'assertion' ? 'A ' + c.speech_act + ' — not a factual assertion. ' : 'A proposition stated in the source. ') + 'Said by ' + who + '. Stored with provenance “extracted” and status “unverified”; accepting it does not make it a fact or your view.' });
  });
  (r.questions || []).forEach(q => {
    push('object', { name: q.text.replace(/^[-•*\s]+/, ''), type:'question', speaker: q.speaker }, { evidence: q.text, confidence: 0.7, worthiness: 0.65, origin:'explicit',
      reason: 'A question asked by ' + speakerLabel(q.speaker, source) + ', preserved as a question.' });
  });
  (r.relationships || []).forEach(l => {
    push('link', { from: l.from, to: l.to, type: l.type, from_type: l.from_type || typeOf.get(normName(l.from)) || guessType(l.from), to_type: l.to_type || typeOf.get(normName(l.to)) || guessType(l.to) },
      { evidence: l.quote, confidence: l.class === 'explicit' ? 0.8 : 0.6, worthiness: l.class === 'explicit' ? 0.7 : 0.5, origin: l.class, relation_class: l.class, basis: l.basis, reason: l.reason || '' });
  });
  return props;
}
async function suggestFor(source){
  if (DEMO) return demoSuggestFor(source);
  const c = syncConfig();
  if (!c.url || !c.token) throw Object.assign(new Error('AI suggestions run on your Mind Map server, and this device is not connected to it yet (Sync settings).'), { code:'no_server' });
  const existing = [];
  state.objects.forEach(o => { if (!['claim','question'].includes(o.type)) existing.push(o.name, ...(o.aliases || [])); });
  let res;
  try { res = await syncFetch('/api/extract', { method:'POST', body: JSON.stringify({ source: { title: source.title, platform: source.platform, raw_text: source.raw_text }, existing }) }); }
  catch (e) { throw Object.assign(new Error('Could not reach your Mind Map server.'), { code:'offline' }); }
  let out = null; try { out = await res.json(); } catch (e) { out = null; }
  if (!res.ok) throw Object.assign(new Error((out && out.error) || ('Server error ' + res.status)), { code: (out && out.code) || 'error' });
  const props = suggestionsToProposals(source, out);
  supersedePending(source.id);
  state.proposals.push(...props);
  source.suggestion_runs = (source.suggestion_runs || []).concat([{ at: now(), by:'ai', provider: out.provider, provider_label: out.provider_label, model: out.model,
    tokens_in: out.tokens_in, tokens_out: out.tokens_out, cost_usd: out.cost_usd, proposals: props.length, dropped: out.dropped || [] }]);
  touch(source); save();
  return { proposals: props.length, dropped: (out.dropped || []).length, cost: out.cost_usd, label: out.provider_label + ' · ' + out.model };
}
function suggestOffline(source){
  const props = extractProposals(source);
  supersedePending(source.id);
  state.proposals.push(...props);
  source.suggestion_runs = (source.suggestion_runs || []).concat([{ at: now(), by:'rules', proposals: props.length, dropped: getLastRejections().map(r => ({ kind:'candidate', name: r.name, reason: r.reason })) }]);
  touch(source); save();
  return props.length;
}
function hasBeenSuggested(source){ return (source.suggestion_runs || []).length > 0 || state.proposals.some(p => p.source_id === source.id); }

function sentenceContaining(text, phrase){
  const idx = text.indexOf(phrase); if (idx < 0) return '';
  const start = Math.max(text.lastIndexOf('.', idx), text.lastIndexOf('\n', idx)) + 1;
  let end = text.indexOf('.', idx); if (end < 0) end = Math.min(text.length, idx + 240); else end += 1;
  return text.slice(start, end).trim().slice(0, 280);
}

/* ---------- Navigation / rendering ---------- */
let view = 'home';
let currentObjectId = null, currentSourceId = null, currentExplorationId = null, graphFocusId = null;
const app = document.getElementById('app');
document.getElementById('tabs').addEventListener('click', e => {
  const b = e.target.closest('button[data-view]'); if (!b) return;
  view = b.dataset.view; syncTabs(); render();
});
function syncTabs(){ document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.view === view)); }
function go(v, params){
  view = v; if (params) Object.assign({ }, params);
  if (params && params.objectId) currentObjectId = params.objectId;
  if (params && params.sourceId) currentSourceId = params.sourceId;
  if (params && params.explorationId) currentExplorationId = params.explorationId;
  if (params && params.graphId) { graphFocusId = params.graphId; mapView.sel = params.graphId; mapView.centreNext = true; }
  syncTabs(); render(); window.scrollTo(0,0);
}
function toast(msg){ const t = document.getElementById('toast'); clearTimeout(toastAction.timer); t.classList.remove('has-action'); t.textContent = msg; t.hidden = false; clearTimeout(toast.timer); toast.timer = setTimeout(() => t.hidden = true, 2400); }
function updateReviewBadge(){
  const n = state.proposals.filter(p => p.status === 'pending').length;
  const el = document.getElementById('reviewCount'); el.hidden = n === 0; el.textContent = n;
}
function render(){
  if (!state) return;
  updateReviewBadge();
  if (DEMO) publicSafetyBar();
  document.body.classList.toggle('wide', view === 'graph' && mapView.mode === 'map');
  if (view === 'home') renderHome();
  else if (view === 'capture') renderCapture();
  else if (view === 'review') renderReview();
  else if (view === 'library') renderLibrary();
  else if (view === 'object') renderObjectPage();
  else if (view === 'source') renderSourcePage();
  else if (view === 'graph') renderGraphPage();
  else if (view === 'explorations') renderExplorations();
  else if (view === 'exploration') renderExplorationPage();
}

function renderHome(){
  const pending = state.proposals.filter(p => p.status === 'pending').length;
  const recentObjs = [...state.objects].sort((a,b) => b.updated_at.localeCompare(a.updated_at)).slice(0,6);
  const recentSrcs = [...state.sources].sort((a,b) => b.created_at.localeCompare(a.created_at)).slice(0,5);
  const old = state.objects.filter(o => (Date.now() - new Date(o.updated_at).getTime()) > 7*864e5);
  const resurface = old.length ? old[Math.floor(Math.random()*old.length)] : null;
  app.innerHTML = `
  <div class="card"><h2>Your knowledge universe</h2>
    <input id="homeSearch" class="searchbar" placeholder="Search your knowledge…">
    <div class="stats">
      <div class="stat"><b>${state.objects.length}</b>Objects</div>
      <div class="stat"><b>${state.sources.length}</b>Sources</div>
      <div class="stat"><b>${semanticRelationships().length}</b>Links</div>
      <div class="stat"><b>${pending}</b>To review</div>
    </div>
    ${state.objects.length >= 3 && !DEMO ? `<p class="small" style="margin:10px 0 0"><a href="#" onclick="startTour();return false;">How Mind Map works — 2-minute tour</a></p>` : ''}
    ${pending ? `<p style="margin-top:12px"><button class="btn" onclick="go('review')">Review ${pending} proposal${pending>1?'s':''}</button></p>` : ''}
    ${state.objects.length === 0 ? `<p class="muted">Start by capturing a conversation or note — paste a ChatGPT / Claude chat, or import a file. Mind Map will propose knowledge objects for you to review. Nothing is added to your graph without your say-so.</p><p><button class="btn" onclick="go('capture')">Capture your first source</button></p>` : ''}
  </div>
  ${resurface ? `<div class="card"><h3>Resurface</h3><p class="muted small">You haven't revisited this in a while:</p><div class="list-item" onclick="go('object',{objectId:'${resurface.id}'})"><span class="item-title">${esc(resurface.name)}</span> <span class="chip">${glyphSVG(resurface.type, 12)}${esc(resurface.type)}</span></div></div>` : ''}
  <div class="card"><h3>Recently explored</h3>
    ${recentObjs.length ? recentObjs.map(o => `<div class="list-item" onclick="go('object',{objectId:'${o.id}'})"><span class="item-title">${esc(o.name)}</span> <span class="chip">${glyphSVG(o.type, 12)}${esc(o.type)}</span><div class="muted small">${neighbours(o.id).length} connection(s) · updated ${fmtDate(o.updated_at)}</div></div>`).join('') : '<p class="muted">No objects yet.</p>'}
  </div>
  <div class="card"><h3>Recent sources</h3>
    ${recentSrcs.length ? recentSrcs.map(s => `<div class="list-item" onclick="go('source',{sourceId:'${s.id}'})"><span class="item-title">${esc(s.title)}</span><div class="muted small">${esc(s.platform)} · ${fmtDate(s.created_at)}</div></div>`).join('') : '<p class="muted">No sources yet.</p>'}
  </div>
  ${DEMO ? demoAboutCard() : `<div class="card"><h3>Sync across your devices</h3>
    <p class="muted small" id="syncStatus">${syncStatusText()}</p>
    <label>Sync server URL</label><input id="syncUrl" placeholder="https://your-server.example.com" value="${esc(syncConfig().url)}">
    <label>Sync token</label><input id="syncToken" type="password" placeholder="Token printed by the sync server" value="${esc(syncConfig().token)}">
    <label>This device's name</label><input id="syncDevice" placeholder="e.g. Phone, Laptop" value="${esc(syncConfig().device)}">
    <label>Workspace ID (same on every device)</label><input id="syncWs" value="${esc(effectiveWorkspaceId())}">
    <div class="row"><button class="btn" id="syncSaveCfg">Save sync settings</button><button class="btn ghost" id="syncNowBtn">Sync now</button></div>
    <p class="muted small" style="margin-top:8px">Use the same server URL, token and (importantly) the same Workspace ID on each device — copy the ID above from your main device into the other devices. Devices merge automatically: a device with nothing on it downloads the workspace instead of uploading, and changes made on two devices are merged rather than overwriting each other. Before any download overwrites this device, a safety backup is kept in this browser.</p>
    <p><a href="admin.html">Open the Admin page</a> <span class="muted small">(works when hosted by the sync server)</span></p>
  </div>
  <div class="card" id="aiCard"><h3>AI suggestions</h3>
    <p class="muted small">Used only when you press “Suggest objects” on a source. The API keys stay on your server; here you choose which one it uses — the choice is stored on the server, so all your devices follow it.</p>
    <div id="aiStatus" class="muted small">${syncConfig().url && syncConfig().token ? 'Checking your server…' : 'Connect this device to your server (Sync, above) to use AI suggestions.'}</div>
  </div>`}
  <div class="card"><h3>Your data</h3><p class="muted small">Everything lives in this browser on this device. Export a backup regularly. Import restores a previous export.</p>
    <p class="muted small" id="storageInfo"></p>
    <div class="row"><button class="btn ghost" onclick="exportJSON()">Download JSON backup</button>
    <button class="btn ghost" onclick="exportMarkdown()">Download Markdown summary</button></div>
    <label style="margin-top:10px">Restore from JSON backup</label><input type="file" id="restoreFile" accept=".json">
  </div>`;
  const hs = document.getElementById('homeSearch');
  hs.addEventListener('keydown', e => { if (e.key === 'Enter') { go('library'); setTimeout(() => { const lb = document.getElementById('libSearch'); if (lb) { lb.value = hs.value; lb.dispatchEvent(new Event('input')); } }, 50); } });
  const rf = document.getElementById('restoreFile');
  if (rf) rf.addEventListener('change', () => restoreBackup(rf.files[0]));
  const sc = document.getElementById('syncSaveCfg');
  if (sc) sc.addEventListener('click', () => {
    setSyncConfig({ url: document.getElementById('syncUrl').value.trim().replace(/\/$/,''), token: document.getElementById('syncToken').value.trim(), device: document.getElementById('syncDevice').value.trim() || 'This device', workspace: document.getElementById('syncWs').value.trim() });
    toast('Sync settings saved'); render();
  });
  const sn = document.getElementById('syncNowBtn');
  if (sn) sn.addEventListener('click', () => syncNow(true));
  if (!DEMO) loadAiCard();
  showStorageInfo();
}
function demoAboutCard(){
  return `${demoWs() === 'own' ? publicSafetyCard() : ''}<div class="card"><h3>How Mind Map works here</h3>
    <p class="muted small">Mind Map runs in your browser. It has two maps, switched from the bar at the top: <b>My map</b>, for your own notes, articles, AI chats and PDFs, and the <b>Example map</b>, a researcher's finished map to explore.</p>
    <p class="muted small">${DEMO_AI ? '<b>Nothing you add is sent anywhere unless you ask for AI suggestions.</b> Then the document goes to Anthropic (Claude), which does not use it for training, and the answers are checked against your document here in your browser. Everyone has a few AI runs a day; when AI is not available, free rule-based suggestions are used instead.' : 'Nothing you add is sent anywhere. Suggestions come from free rule-based extraction, which runs in your browser.'}</p>
    <p class="muted small">Your maps are kept in this browser on this device — there is no account or sync between devices yet. “Reset” in the bar clears the map you are on (the example map goes back to how it was).</p>
    <p><button class="btn small" onclick="demoStartTour()">Take the 2-minute tour</button> <button class="btn small ghost" onclick="demoSwitch('own', 'capture')">Add a document to my map</button>${demoVideoUrl() ? ' <button class="btn small ghost" onclick="demoPlayVideo()">Watch the video</button>' : ''}</p></div>`;
}
/* ---------- Keeping your map safe (v1.10, public version; no account yet) ----------
   The map lives only in this browser. Installing the app protects it from browsers
   that clear site data (Safari clears sites that are not on the home screen after
   7 days without a visit), and a backup file protects it from everything else.
   A reminder appears once a fair amount of new work has no backup. */
const SAFETY_KEY = 'mindmap.observatory.backup';
function publicItems(){ return state ? state.objects.length + state.sources.length : 0; }
function publicBackupInfo(){ try { return JSON.parse(lsGet(SAFETY_KEY) || 'null') || { at: null, items: 0, snooze: 0 }; } catch (e) { return { at: null, items: 0, snooze: 0 }; } }
function publicBackupDone(){ if (demoWs() !== 'own') return; try { localStorage.setItem(SAFETY_KEY, JSON.stringify({ at: now(), items: publicItems(), snooze: 0 })); } catch (e) {} publicSafetyBar(); }
function isInstalled(){ try { return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true; } catch (e) { return false; } }
function isApple(){ return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
function installHint(){
  if (isInstalled()) return '<b>Installed.</b> Your browser keeps an installed app\'s data.';
  if (isApple()) return 'Install it: in Safari, tap <b>Share</b>, then <b>Add to Home Screen</b>. Safari can clear a website\'s data after 7 days without a visit; an app on your home screen is kept.';
  return deferredPrompt ? 'Install it with <b>Install app</b> at the top, so it opens like an app and its data is kept.' : 'Install it from your browser\'s menu (<b>Install app</b> or <b>Add to Home screen</b>), so it opens like an app and its data is kept.';
}
function publicSafetyCard(){
  const info = publicBackupInfo(), n = publicItems();
  return `<div class="card"><h3>Keep your map safe</h3>
    <p class="muted small">Your map is stored only in this browser on this device. Two things keep it safe:</p>
    <p class="small">1. ${installHint()}</p>
    <p class="small">2. Download a backup now and then. ${info.at ? 'Last backup: ' + esc(fmtDate(info.at)) + (n > info.items ? ' — ' + (n - info.items) + ' new item' + (n - info.items === 1 ? '' : 's') + ' since.' : ' — up to date.') : n ? 'You have no backup yet.' : ''} You can restore a backup under “Your data” below.</p>
    <p><button class="btn small" onclick="exportJSON()">Download a backup</button></p></div>`;
}
function publicSafetyBar(){
  let bar = document.getElementById('safetyBar');
  const info = publicBackupInfo(), n = publicItems(), fresh = n - (info.items || 0);
  const show = DEMO && demoWs() === 'own' && n >= 5 && fresh >= (info.at ? 10 : 5) && Date.now() > (info.snooze || 0);
  if (!show) { if (bar) bar.hidden = true; return; }
  if (!bar) { bar = document.createElement('div'); bar.id = 'safetyBar'; bar.className = 'safety-bar'; const ref = document.getElementById('demoBanner') || document.getElementById('tabs'); ref.parentNode.insertBefore(bar, ref === document.getElementById('tabs') ? ref : ref.nextSibling); }
  bar.hidden = false;
  bar.innerHTML = `<span><b>${info.at ? fresh + ' new items since your last backup.' : 'Your map is only in this browser.'}</b> ${isInstalled() ? 'Download a backup to keep it safe.' : 'Install Mind Map and download a backup to keep it safe.'}</span>
    <span class="row"><button class="btn small" id="sbBackup" type="button">Download backup</button>${isInstalled() ? '' : '<button class="btn small ghost" id="sbHow" type="button">How to install</button>'}<button class="btn small ghost" id="sbLater" type="button">Later</button></span>`;
  document.getElementById('sbBackup').addEventListener('click', exportJSON);
  const how = document.getElementById('sbHow'); if (how) how.addEventListener('click', () => { modalHTML(`<h3 style="margin-top:0">Install Mind Map</h3><p>${installHint()}</p><div class="row">${deferredPrompt ? '<button class="btn" id="sbInstall">Install now</button>' : ''}<button class="btn ghost" id="sbClose">Close</button></div>`);
    document.getElementById('sbClose').addEventListener('click', closeModal);
    const ib = document.getElementById('sbInstall'); if (ib) ib.addEventListener('click', async () => { closeModal(); deferredPrompt.prompt(); try { await deferredPrompt.userChoice; } catch (e) {} deferredPrompt = null; publicSafetyBar(); }); });
  document.getElementById('sbLater').addEventListener('click', () => { const i = publicBackupInfo(); i.snooze = Date.now() + 24 * 3600 * 1000; try { localStorage.setItem(SAFETY_KEY, JSON.stringify(i)); } catch (e) {} bar.hidden = true; });
}
async function showStorageInfo(){
  const el = document.getElementById('storageInfo'); if (!el) return;
  const where = store.mode === 'idb' ? 'browser database (IndexedDB)' : 'browser local storage (about 5 MB limit)';
  const est = await storageEstimate();
  let txt = 'Mind Map ' + APP_VERSION + ' · stored in the ' + where;
  let low = false;
  if (est && est.quota) {
    txt += ' · ' + fmtBytes(est.used) + ' used of ' + fmtBytes(est.quota) + ' available to this site';
    low = est.used / est.quota > 0.8;
  }
  el.textContent = txt + '.';
  if (low) el.insertAdjacentHTML('beforeend', ' <b>Space is running low — download a JSON backup and free some space.</b>');
}
async function loadAiCard(){
  let box = document.getElementById('aiStatus'); if (!box) return;
  const c = syncConfig(); if (!c.url || !c.token) return;
  let st;
  try { const r = await syncFetch('/api/extract/status'); if (!r.ok) throw new Error('server said ' + r.status); st = await r.json(); }
  catch (e) { box.textContent = 'Could not reach your server to check AI suggestions (' + e.message + '). Older servers without AI support also show this.'; return; }
  box = document.getElementById('aiStatus'); if (!box) return;
  const opt = (id, label, enabled) => `<option value="${id}"${st.chosen === id ? ' selected' : ''}${enabled ? '' : ' disabled'}>${esc(label)}</option>`;
  const avail = st.available || [];
  box.innerHTML = `<label>Use</label><select id="aiProvider">
      ${opt('auto', 'Automatic (whichever key the server has; Anthropic first)', true)}
      ${avail.map(p => opt(p.id, p.label + ' — ' + p.model + (p.free ? ' (free tier)' : '') + (p.configured ? '' : ' — no key on the server'), p.configured)).join('')}
    </select>
    ${avail.some(p => p.id === 'google' && p.configured) ? '<p class="muted small" style="margin-top:4px">Google’s free tier: Google may use what you send to improve its products, and people may review it. Anthropic’s API does not train on what you send by default.</p>' : ''}
    <div class="row"><button class="btn small" id="aiSave">Save</button></div>
    <div class="small" style="margin-top:6px">${st.configured ? 'Currently using: <b>' + esc(st.provider_label) + '</b> (' + esc(st.model) + ')' : '<b>Off</b> — ' + esc(st.problem || '')}
    · this month: $${Number(st.month_spend_usd || 0).toFixed(4)} of $${esc(String(st.monthly_cap_usd))} cap, ${st.month_runs || 0} run(s)</div>`;
  document.getElementById('aiSave').addEventListener('click', async () => {
    const provider = document.getElementById('aiProvider').value;
    try {
      const r = await syncFetch('/api/extract/settings', { method:'POST', body: JSON.stringify({ provider }) });
      const out = await r.json();
      if (!r.ok) { toast(out.error || ('Server error ' + r.status)); return; }
      toast('AI suggestions will use ' + (out.configured ? out.provider_label : 'nothing (no key)')); loadAiCard();
    } catch (e) { toast('Could not reach your server'); }
  });
}

function renderCapture(){
  app.innerHTML = `${DEMO && demoArticles().length ? `<div class="card"><h3>Nothing to hand? Try a sample article</h3>
    <p class="muted small">Two short articles written for Mind Map. Add the first, then the second — it mentions some of the same people and things, so you can see links form between documents.</p>
    <div class="row">${demoArticles().map((a, i) => `<button class="btn small ghost" data-article="${i}">${esc(a.label || a.title)}</button>`).join('')}</div></div>` : ''}
  <div class="card"><h2>Capture a source</h2>
    <p class="muted small">The original is preserved exactly as pasted/imported. Extraction only ever <em>proposes</em> objects and links.</p>
    <label>Title</label><input id="capTitle" placeholder="e.g. Immigration in the UK — ChatGPT chat">
    <div class="row"><div><label>Platform / origin</label>
      <select id="capPlatform"><option>ChatGPT</option><option>Claude</option><option>Gemini</option><option>Google / web</option><option>X</option><option>Reddit</option><option>Personal note</option><option>Article / book</option><option>Other</option></select></div>
      <div><label>Date of original</label><input id="capDate" type="date" value="${now().slice(0,10)}"></div></div>
    <label>Paste the conversation, note or article</label><textarea id="capText" style="min-height:200px" placeholder="Paste here…"></textarea>
    <label>…or import a file (PDF, .txt, .md, or a ChatGPT conversations.json export)</label>
    <input type="file" id="capFile" accept=".pdf,application/pdf,.txt,.md,.json">
    <p class="muted small" id="capFileStatus" hidden></p>
    <label class="small" style="display:block;margin:8px 0"><input type="checkbox" id="capSuggest" style="width:auto"${DEMO ? ' checked' : ''}> ${DEMO ? 'Also suggest objects now' : 'Also suggest objects now (AI on your server)'}</label>
    <button class="btn" id="capSave">Save source</button>
  </div>
  <div class="card"><h3>Create a knowledge object manually</h3>
    <div class="row"><input id="objName" placeholder="Name — e.g. Paris Agreement"><select id="objType">${OBJ_TYPES.map(t => `<option>${t}</option>`).join('')}</select></div>
    <button class="btn ghost" id="objCreate">Create object</button>
  </div>`;
  let capImport = null;   // details of an imported PDF, kept on the source when saved
  app.querySelectorAll('[data-article]').forEach(b => b.addEventListener('click', () => { demoFillArticle(+b.dataset.article); capImport = null; }));
  document.getElementById('capFile').addEventListener('change', async e => {
    const f = e.target.files[0]; if (!f) return;
    // Text left by a previously imported PDF must not be mistaken for this file's.
    if (capImport) { document.getElementById('capText').value = ''; document.getElementById('capTitle').value = ''; }
    capImport = null;
    if (isPdfFile(f)) {
      const status = document.getElementById('capFileStatus'); status.hidden = false;
      const setStatus = t => { status.textContent = t; };
      try {
        setStatus('Reading the PDF…');
        const r = await pdfToText(f, (i, n) => setStatus('Reading page ' + i + ' of ' + n + '…'));
        if (!r.textChars && r.cjk) { setStatus('This PDF uses Chinese, Japanese or Korean character encodings that this version of Mind Map cannot read yet. Copy and paste the text instead.'); return; }
        if (!r.textChars) { setStatus('This PDF has no text layer — it looks like scanned images of pages. Run it through OCR (text recognition) first, then import the result.'); return; }
        document.getElementById('capTitle').value = r.title || f.name.replace(/\.pdf$/i, '');
        document.getElementById('capText').value = r.text;
        document.getElementById('capPlatform').value = 'Article / book';
        if (r.date) document.getElementById('capDate').value = r.date;
        capImport = { file_name: f.name, file_type: 'pdf', pages: r.pages };
        let msg = 'Imported ' + r.pages + ' page' + (r.pages === 1 ? '' : 's') + ' (' + r.textChars.toLocaleString('en-GB') + ' characters). Check the title, then save. Page markers like “[Page 3]” stay in the text so you can find passages later.';
        if (r.emptyPages.length) msg += ' ' + r.emptyPages.length + ' page' + (r.emptyPages.length === 1 ? ' has' : 's have') + ' no text (' + (r.cjk ? 'possibly Chinese, Japanese or Korean text this version cannot read' : 'scanned or image-only') + '): ' + compactPages(r.emptyPages) + '.';
        setStatus(msg);
      } catch (err) {
        setStatus(err && err.name === 'PasswordException' ? 'This PDF is password-protected. Open it, save an unprotected copy, and import that.'
          : 'Could not read this PDF (' + ((err && err.message) || 'unknown error') + '). If it opens elsewhere, try exporting it again or copy-paste the text.');
      }
      return;
    }
    const text = await f.text();
    const parsed = parseChatGPTExport(text, f.name);
    if (parsed) { document.getElementById('capTitle').value = parsed.title; document.getElementById('capText').value = parsed.text; toast('ChatGPT export parsed — review and save'); }
    else { if (!document.getElementById('capTitle').value) document.getElementById('capTitle').value = f.name.replace(/\.[^.]+$/,''); document.getElementById('capText').value = text; }
  });
  document.getElementById('capSave').addEventListener('click', () => {
    const title = document.getElementById('capTitle').value.trim();
    const raw = document.getElementById('capText').value;
    if (!title || !raw.trim()) { toast('Give it a title and some content first'); return; }
    const src = Object.assign(base(), { id:uid('src'), title, platform:document.getElementById('capPlatform').value,
      original_date: document.getElementById('capDate').value, raw_text: raw });
    if (capImport) Object.assign(src, capImport);
    state.sources.push(src);
    save();
    if (document.getElementById('capSuggest').checked) { go('source', { sourceId: src.id }); runSuggest(src); }
    else { toast('Saved. Use “Suggest objects” on the source when you want suggestions.'); go('source', { sourceId: src.id }); }
  });
  document.getElementById('objCreate').addEventListener('click', () => {
    const n = document.getElementById('objName').value.trim(); if (!n) return;
    const o = createObject(n, document.getElementById('objType').value, null, '');
    save(); go('object', { objectId:o.id });
  });
}
/* ---------- PDF import (v1.8) ----------
   Uses Mozilla's pdf.js, vendored in vendor/pdfjs and loaded only when a PDF is
   chosen. Text only: the PDF is read on this device and never uploaded. Lines are
   rejoined into paragraphs from their positions on the page, and each page starts
   with a “[Page N]” marker so a passage can be traced back to the original. */
function isPdfFile(f){ return f && (f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '')); }
let pdfjsLib = null;
async function loadPdfJs(){
  if (pdfjsLib) return pdfjsLib;
  const base = new URL('vendor/pdfjs/', location.href).href;
  const lib = await import(base + 'pdf.min.js');
  lib.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.js';
  pdfjsLib = { lib, base };
  return pdfjsLib;
}
function compactPages(list){
  const out = []; let a = null, b = null;
  list.forEach(n => { if (a === null) { a = b = n; } else if (n === b + 1) b = n; else { out.push(a === b ? a : a + '–' + b); a = b = n; } });
  if (a !== null) out.push(a === b ? a : a + '–' + b);
  return out.join(', ');
}
// Predefined CJK encodings are named in the font dictionaries (e.g. /UniJIS-UCS2-H, /UniGB-UCS2-H).
function pdfUsesCjkMaps(bytes){
  let head = ''; const n = Math.min(bytes.length, 4000000);
  for (let i = 0; i < n; i += 65536) head += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(n, i + 65536)));
  return /\/(Uni(JIS|GB|CNS|KS)[\w-]*|90m?s?p?-RKSJ[\w-]*|GBK?p?-EUC[\w-]*|GBT-EUC[\w-]*|B5pc[\w-]*|ETen-B5[\w-]*|KSCm?s?-UHC[\w-]*|KSC-EUC[\w-]*)\b/.test(head);
}
function pdfDate(d){ const m = /^D:(\d{4})(\d{2})?(\d{2})?/.exec(String(d || '')); return m ? m[1] + '-' + (m[2] || '01') + '-' + (m[3] || '01') : ''; }
// Turn one page's text items into paragraphs.
function pdfPageText(items){
  const lines = []; let cur = null;
  items.forEach(it => {
    if (typeof it.str !== 'string') return;
    const y = it.transform ? it.transform[5] : 0, h = Math.abs(it.height || (it.transform ? it.transform[3] : 0)) || 0;
    if (!cur) cur = { text: '', y, h };
    if (it.str) { cur.text += it.str; if (h > cur.h) cur.h = h; }
    if (it.hasEOL) { lines.push(cur); cur = null; }
  });
  if (cur) lines.push(cur);
  const kept = lines.filter(l => l.text.trim());
  if (!kept.length) return '';
  const gaps = [];
  for (let i = 1; i < kept.length; i++) { const g = kept[i - 1].y - kept[i].y; if (g > 0) gaps.push(g); }
  gaps.sort((a, b) => a - b);
  const typical = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0;
  const longest = Math.max(...kept.map(k => k.text.trim().length));
  let out = kept[0].text.trim();
  for (let i = 1; i < kept.length; i++) {
    const prev = kept[i - 1], line = kept[i], gap = prev.y - line.y, p = prev.text.trim();
    // New paragraph: a bigger-than-usual gap, or a short line ending a sentence. A jump back up the page
    // (the next column) only starts a paragraph if the sentence had ended; otherwise the text carries on.
    const ended = /[.:!?"”]$/.test(p);
    const newPara = !typical || (gap <= 0 ? ended : (gap > typical * 1.5 || (ended && p.length < 0.6 * longest)));
    const t = line.text.trim();
    if (newPara) out += '\n\n' + t;
    else if (/[A-Za-z]-$/.test(out) && /^[a-z]/.test(t)) out = out.slice(0, -1) + t;   // re-join a word hyphenated across lines
    else out += ' ' + t;
  }
  return out;
}
async function pdfToText(file, onPage){
  const { lib, base } = await loadPdfJs();
  const data = new Uint8Array(await file.arrayBuffer());
  // Text only, so pdf.js's font files are not needed. Its Chinese/Japanese/Korean character
  // maps are binary files that are not shipped yet: such PDFs are detected and named below.
  const cjk = pdfUsesCjkMaps(data);
  const task = lib.getDocument({ data, isEvalSupported: false, verbosity: 0 });
  let doc;
  try { doc = await task.promise; } catch (e) { try { task.destroy(); } catch(_){} throw e; }
  try {
    let title = '', date = '';
    try { const md = await doc.getMetadata(); title = ((md && md.info && md.info.Title) || '').trim(); date = pdfDate(md && md.info && md.info.CreationDate); } catch(e){}
    const parts = [], emptyPages = []; let textChars = 0;
    for (let i = 1; i <= doc.numPages; i++) {
      if (onPage) onPage(i, doc.numPages);
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      const t = pdfPageText(tc.items);
      if (!t.trim()) emptyPages.push(i);
      textChars += t.replace(/\s/g, '').length;
      parts.push('[Page ' + i + ']\n' + t);
      page.cleanup();
    }
    title = title.replace(/^microsoft word - /i, '').replace(/\.docx?$/i, '').trim();
    if (/^(untitled|document\d*)$/i.test(title)) title = '';
    return { title, date, pages: doc.numPages, emptyPages, textChars, cjk, text: textChars ? parts.join('\n\n') : '' };
  } finally { try { task.destroy(); } catch(e){} }
}
function parseChatGPTExport(text, filename){
  try {
    const data = JSON.parse(text);
    if (!Array.isArray(data) || !data[0] || !data[0].mapping) return null;
    const conv = data[0];
    const parts = [];
    Object.values(conv.mapping).forEach(node => {
      const msg = node && node.message;
      if (msg && msg.content && Array.isArray(msg.content.parts)) {
        const t = msg.content.parts.filter(p => typeof p === 'string').join('\n').trim();
        if (t) parts.push(((msg.author && msg.author.role) || 'unknown') + ':\n' + t);
      }
    });
    if (!parts.length) return null;
    return { title: conv.title || filename, text: parts.join('\n\n---\n\n') };
  } catch(e){ return null; }
}

function renderReview(){
  const pending = state.proposals.filter(p => p.status === 'pending');
  const unprocessed = state.sources.filter(s => !hasBeenSuggested(s));
  const batchHTML = unprocessed.length && !DEMO ? `<div class="row" style="margin-top:8px"><button class="btn small ghost" id="batchSuggest"${suggestBusy ? ' disabled' : ''}>Suggest for ${unprocessed.length} source(s) not yet looked at</button><span class="muted small" id="batchStatus"></span></div>` : '';
  if (!pending.length) { app.innerHTML = `<div class="card"><h2>Review Queue</h2><p class="muted">Nothing waiting. Suggestions appear here only when you ask for them — use “Suggest objects” on a source.</p>${batchHTML}</div>`; wireBatch(unprocessed); return; }
  app.innerHTML = `<div class="card"><h2>Review Queue</h2>
    <p class="muted small">Suggestions propose — you decide. Accepting a link whose objects don't exist yet creates them.</p>
    <div class="row"><button class="btn" id="acceptAll">Accept all (${pending.length})</button><button class="btn ghost" id="rejectAll">Reject all</button></div>${batchHTML}</div>
    ${pending.map(p => {
      const src = getSource(p.source_id);
      let label = '';
      if (p.kind === 'object') label = `New object: <b>${esc(p.payload.name)}</b> <span class="chip">${glyphSVG(p.payload.type, 12)}${esc(p.payload.type)}</span>${p.payload.speaker ? ` <span class="muted small">· said by ${esc(speakerLabel(p.payload.speaker, src))}</span>` : ''}`;
      if (p.kind === 'link-existing') label = `Link source to existing object: <b>${esc(p.payload.name)}</b>`;
      if (p.kind === 'link' && p.relation_class === 'contextual') label = `Source context: <b>${esc(p.payload.from)}</b> · mentioned alongside · <b>${esc(p.payload.to)}</b> <span class="chip rel-contextual">contextual — not a graph link</span><div class="muted small">Accepting keeps this as a source-context association on both object pages. It is not drawn in the graph unless you later promote it to a typed relationship.</div>`;
      else if (p.kind === 'link') label = `Link: ${p.payload.from_type ? glyphSVG(p.payload.from_type, 12) : ''}<b>${esc(p.payload.from)}</b> — ${esc(p.payload.type.replace(/-/g, ' '))} → ${p.payload.to_type ? glyphSVG(p.payload.to_type, 12) : ''}<b>${esc(p.payload.to)}</b> <span class="chip rel-${esc(p.relation_class || 'explicit')}">${esc(p.relation_class || 'explicit')}${p.basis && p.relation_class === 'inferred' ? ' · ' + esc(p.basis) : ''}</span>`;
      return `<div class="card proposal"><div>${label}</div>
        <div class="muted small">From: ${esc(src ? src.title : 'unknown source')}${String(p.created_by || '').startsWith('ai:') ? ' · AI suggestion (' + esc(p.created_by.slice(3)) + ')' : p.created_by === 'extraction' ? ' · offline rules' : ''} · extraction confidence ${Math.round((p.confidence||0.5)*100)}% · object-worthiness ${Math.round((p.worthiness ?? p.confidence ?? 0.5)*100)}%${p.origin === 'inferred' ? ' · <b>AI-inferred</b>' + (p.centrality ? ' (' + esc(p.centrality) + ' to this source)' : '') + (p.basis === 'passage-supported' ? ' — supported by the passage, not stated in it' : p.basis === 'interpretive' ? ' — an interpretation of the source\'s argument' : '') : p.origin === 'contextual' ? ' · <b>contextual</b> — same passage, no stated relationship' : ' · stated in source'}${p.payload && p.payload.speech_act && p.payload.speech_act !== 'assertion' ? ' · speech act: <b>' + esc(p.payload.speech_act) + '</b>' : ''}</div>
        ${p.reason ? `<div class="small" style="font-style:italic">${esc(p.reason)}</div>` : ''}
        ${(p.evidence_passages && p.evidence_passages.length > 1) ? p.evidence_passages.slice(1).map(e => `<div class="evidence">“${esc(e)}”</div>`).join('') : ''}
        ${p.evidence ? `<div class="evidence">“${esc(p.evidence)}”</div>` : ''}
        <div class="row"><button class="btn small" onclick="decideProposal('${p.id}', true)">Accept</button>
        <button class="btn small ghost" onclick="decideProposal('${p.id}', false)">Reject</button></div></div>`;
    }).join('')}`;
  wireBatch(unprocessed);
  document.getElementById('acceptAll').addEventListener('click', () => {
    pending.forEach(p => applyProposal(p)); save();
    const srcs = [...new Set(pending.map(p => p.source_id).filter(Boolean))];
    if (srcs.length === 1 && getSource(srcs[0])) showDocumentOnMap(srcs[0], 'All suggestions accepted');
    else { render(); toast('All proposals accepted'); }
    srcs.forEach(id => reviewAccepted.delete(id));
  });
  document.getElementById('rejectAll').addEventListener('click', () => {
    pending.forEach(p => { p.status = 'rejected'; p.updated_at = now(); }); save();
    const srcs = [...new Set(pending.map(p => p.source_id).filter(Boolean))];
    if (srcs.length === 1 && reviewDoneFor(srcs[0])) return;
    render();
  });
}
function wireBatch(list){
  const b = document.getElementById('batchSuggest'); if (!b) return;
  b.addEventListener('click', async () => {
    if (suggestBusy) return;
    if (!confirm('Ask the AI on your server for suggestions on ' + list.length + ' source(s)? Each one is a separate request.')) return;
    b.disabled = true; let done = 0, total = 0;
    for (const s of list) {
      suggestBusy = s.id;
      const st = document.getElementById('batchStatus'); if (st) st.textContent = ' ' + (done + 1) + ' of ' + list.length + ': ' + s.title;
      try { const r = await suggestFor(s); done++; total += r.proposals; }
      catch (e) { suggestBusy = null; toast('Stopped after ' + done + ' source(s): ' + e.message); render(); return; }
    }
    suggestBusy = null; toast('Done: ' + total + ' suggestion(s) from ' + done + ' source(s)'); render();
  });
}
function applyProposal(p){
  p.status = 'accepted'; p.updated_at = now();
  if (p.kind === 'object' && p.payload.aliases && p.payload.aliases.length) { const tmp = createObject(p.payload.name, p.payload.type, p.source_id, p.evidence, true); tmp.aliases = [...new Set([...(tmp.aliases || []), ...p.payload.aliases])]; }
  const src = getSource(p.source_id);
  if (p.kind === 'object') { const o = createObject(p.payload.name, p.payload.type, p.source_id, p.evidence, true);
    if (o.type === 'claim') { o.provenance = p.origin === 'inferred' ? 'inferred' : 'extracted'; o.verification_status = 'unverified'; o.original_wording = p.payload.name; o.speech_act = p.payload.speech_act || 'assertion'; touch(o); }
    if (p.payload.speaker && ['claim','question'].includes(o.type)) { o.attributed_to = speakerLabel(p.payload.speaker, src); touch(o); } }
  if (p.kind === 'link-existing') createObject(p.payload.name, 'concept', p.source_id, p.evidence);
  if (p.kind === 'link') {
    const a = createObject(p.payload.from, p.payload.from_type || guessType(p.payload.from), p.source_id, p.evidence);
    const b = createObject(p.payload.to, p.payload.to_type || guessType(p.payload.to), p.source_id, p.evidence);
    createRelationship(a.id, b.id, p.payload.type, p.evidence, { relation_class: p.relation_class || p.origin || 'explicit', basis: p.basis || '', reason: p.reason || '', source_id: p.source_id || null });
  }
  if (src) touch(src);
}
function decideProposal(id, accept){
  const p = state.proposals.find(x => x.id === id); if (!p) return;
  if (accept) { applyProposal(p); if (p.source_id) reviewAccepted.add(p.source_id); } else { p.status = 'rejected'; p.updated_at = now(); }
  save();
  if (reviewDoneFor(p.source_id)) return;
  render();
}
/* v1.10: once every suggestion from a source has been decided — by Accept all, one by
   one, or ending with a reject — open the map on that source if anything from it was
   accepted during this review. Suggestions still waiting from other sources stay in
   the queue. */
const reviewAccepted = new Set();
function reviewDoneFor(sourceId){
  if (!sourceId || !getSource(sourceId) || !reviewAccepted.has(sourceId)) return false;
  if (state.proposals.some(x => x.status === 'pending' && x.source_id === sourceId)) return false;
  if (!state.objects.some(o => (o.source_ids || []).includes(sourceId))) return false;
  reviewAccepted.delete(sourceId);
  const left = state.proposals.filter(x => x.status === 'pending').length;
  showDocumentOnMap(sourceId, left ? 'Review done for this source (' + left + ' still to review from others)' : 'Review done');
  return true;
}

function renderLibrary(){
  app.innerHTML = `<div class="card"><h2>Library</h2><input id="libSearch" class="searchbar" placeholder="Search objects, sources, passages…"><div id="libResults"></div></div>`;
  const input = document.getElementById('libSearch');
  const draw = () => {
    const q = normName(input.value);
    const objs = state.objects.filter(o => !q || normName(o.name).includes(q) || normName(o.synthesis.current).includes(q) || o.passages.some(p => normName(p).includes(q)));
    const srcs = state.sources.filter(s => !q || normName(s.title).includes(q) || normName(s.raw_text).includes(q));
    document.getElementById('libResults').innerHTML =
      `<h3>Knowledge objects (${objs.length})</h3>` +
      (objs.length ? objs.map(o => `<div class="list-item" onclick="go('object',{objectId:'${o.id}'})"><span class="item-title">${esc(o.name)}</span> <span class="chip">${glyphSVG(o.type, 12)}${esc(o.type)}</span><div class="muted small">${neighbours(o.id).length} connection(s) · ${o.source_ids.length} source(s)</div></div>`).join('') : '<p class="muted">None match.</p>') +
      `<h3>Sources (${srcs.length})</h3>` +
      (srcs.length ? srcs.map(s => `<div class="list-item" onclick="go('source',{sourceId:'${s.id}'})"><span class="item-title">${esc(s.title)}</span><div class="muted small">${esc(s.platform)} · ${fmtDate(s.created_at)}</div></div>`).join('') : '<p class="muted">None match.</p>');
  };
  input.addEventListener('input', draw); draw();
}

function localGraphSVG(focusId, depth){
  const focus = getObject(focusId); if (!focus) return '<p class="muted">No object selected.</p>';
  const ids = new Map([[focusId, 0]]);
  let frontier = [focusId];
  for (let d = 1; d <= depth; d++) {
    const next = [];
    frontier.forEach(id => neighbours(id).forEach(n => { if (!ids.has(n.other)) { ids.set(n.other, d); next.push(n.other); } }));
    frontier = next;
  }
  const W = 720, H = 460, cx = W/2, cy = H/2;
  const pos = new Map([[focusId, [cx, cy]]]);
  const ring1 = [...ids.entries()].filter(([,d]) => d === 1).map(([id]) => id);
  ring1.forEach((id, i) => { const a = (2*Math.PI*i)/Math.max(ring1.length,1) - Math.PI/2; pos.set(id, [cx + 210*Math.cos(a), cy + 150*Math.sin(a)]); });
  const ring2 = [...ids.entries()].filter(([,d]) => d === 2).map(([id]) => id);
  ring2.forEach((id, i) => { const a = (2*Math.PI*i)/Math.max(ring2.length,1); pos.set(id, [cx + 320*Math.cos(a), cy + 200*Math.sin(a)]); });
  const edges = [];
  semanticRelationships().forEach(r => { if (pos.has(r.from_id) && pos.has(r.to_id)) edges.push(r); });
  return `<svg class="graph" viewBox="0 0 ${W} ${H}" role="img">
    ${edges.map(r => { const [x1,y1] = pos.get(r.from_id), [x2,y2] = pos.get(r.to_id);
      const colour = REL_COLOUR[r.type] || '#7A8899';
      const dashVal = r.relation_class === 'explicit' ? '' : r.relation_class === 'inferred' ? '7 5' : r.relation_class === 'user' ? '12 4 2 4' : '2 4';
      const dash = dashVal ? ` stroke-dasharray="${dashVal}"` : '';
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2, ang = (Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI).toFixed(1);
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${colour}" stroke-width="1.8"${dash}/><g transform="translate(${mx},${my}) rotate(${ang})"><g class="mk">${markerPath(r.type, colour)}</g></g><text x="${mx}" y="${my - 8}" text-anchor="middle" fill="#6b756f">${esc(r.type)}</text>`; }).join('')}
    ${[...pos.entries()].map(([id,[x,y]]) => { const o = getObject(id); const isF = id === focusId;
      const label = o.name.length > 26 ? o.name.slice(0,25) + '…' : o.name;
      const glyph = isF ? `<g transform="translate(${x - 24},${y - 24}) scale(2)">${glyphPaths(o.type)}</g>` : `<g transform="translate(${x - 17},${y - 17}) scale(1.42)">${glyphPaths(o.type)}</g>`;
      const ring = hasUnderstanding(o) ? `<circle cx="${x}" cy="${y}" r="${isF ? 30 : 21}" fill="none" stroke="#E8B84A" stroke-width="1.8"/>` : '';
      /* Claim status, identical to the whole map: claimStatusSVG is centred
         on 0,0, so wrap it in a translate to this node's absolute position.
         r matches the glyph scale above (focus 24, others 17). */
      const status = `<g transform="translate(${x},${y})"><g class="mn-status">${claimStatusSVG(o, isF ? 24 : 17)}</g></g>`;
      const R = 32;
      const reticle = isF ? `<g class="reticle mn-sel" fill="none" stroke="#F2EDDF" stroke-width="1.6"><path d="M${x - R} ${y - R + 6} V${y - R} H${x - R + 6} M${x + R - 6} ${y - R} H${x + R} V${y - R + 6} M${x + R} ${y + R - 6} V${y + R} H${x + R - 6} M${x - R + 6} ${y + R} H${x - R} V${y + R - 6}"/></g>` : '';
      return `<g class="node" onclick="go('object',{objectId:'${id}'})"><g class="mn-ring">${ring}</g><g class="mn-glyph">${glyph}</g>${status}${reticle}<text x="${x}" y="${y + 48}" text-anchor="middle" font-weight="${isF ? '700' : '400'}">${esc(label)}</text></g>`; }).join('')}
  </svg>`;
}

function renderObjectPage(){
  const o = getObject(currentObjectId);
  if (!o) { app.innerHTML = '<div class="card"><p class="muted">Object not found.</p></div>'; return; }
  const rels = neighbours(o.id);
  const ctx = neighbours(o.id, { contextual:true });
  const readings = state.readings.filter(r => r.object_id === o.id);
  const exps = state.explorations.filter(e => e.anchor.object_id === o.id);
  app.innerHTML = `
  <div class="card"><h2>${esc(o.name)}</h2>
    <span class="chip">${glyphSVG(o.type, 12)}${esc(o.type)}</span><span class="chip">${esc(o.status)}</span> <button class="btn small ghost" id="editObj">Edit name / type</button>
    ${(o.aliases || []).length ? `<div class="muted small">Also known as: ${o.aliases.map(esc).join(', ')}</div>` : ''}
    <span class="muted small">As of ${esc(o.as_of || '')} · ${o.source_ids.length} source(s)</span>
    ${o.type === 'claim' ? `<div class="evidence" style="margin-top:10px"><b>Claim</b>${o.attributed_to ? ' · said by: ' + esc(o.attributed_to) : ''} · provenance: ${esc(o.provenance || 'user')} · kind: ${esc(o.speech_act || 'assertion')} · status: <b>${esc(o.verification_status || 'unverified')}</b>${o.original_wording ? `<br>Original wording: “${esc(o.original_wording)}”` : ''}<br><span class="muted small">An extracted claim is stored as unverified — accepting it into the graph does not make it an established fact. Mark it as evidence accumulates, and link contradictory claims with a “contradicts” connection.</span>
    <div class="row" style="margin-top:8px">${['supported','challenged','qualified','verified'].map(st => `<button class="btn small ghost" data-claim-status="${st}">Mark ${st}</button>`).join('')}</div></div>` : ''}
    <h3 style="margin-top:16px">Current understanding <span class="muted small">(synthesis — versioned)</span></h3>
    ${o.synthesis.current ? `<p>${esc(o.synthesis.current)}</p>` : '<p class="muted">No synthesis yet. Write what you currently understand — you can revise it, old versions are kept.</p>'}
    <textarea id="synthText" placeholder="Write or revise the synthesis…">${esc(o.synthesis.current)}</textarea>
    <button class="btn small" id="saveSynth">Save as new version</button>
    ${o.synthesis.versions.length ? `<details style="margin-top:10px"><summary class="small muted">Previous versions (${o.synthesis.versions.length})</summary>${o.synthesis.versions.map(v => `<div class="evidence">${esc(fmtDate(v.at))} — ${esc(v.text)}</div>`).join('')}</details>` : ''}
    <h3>Your stance</h3>
    <textarea id="stanceText" placeholder="What do YOU conclude? (kept separate from sources and synthesis)">${esc(o.stance)}</textarea>
    <button class="btn small ghost" id="saveStance">Save stance</button>
  </div>
  <div class="card"><h3>Connections</h3>
    ${rels.length ? rels.map(n => { const other = getObject(n.other); return other ? `<div class="list-item" onclick="go('object',{objectId:'${other.id}'})"><span class="item-title">${esc(other.name)}</span> <span class="chip">${esc(n.type)}</span> ${relClassChip(n.rel)} <span class="muted small">${n.dir === 'out' ? '→' : '←'}</span>${n.rel.reason ? `<div class="muted small">${esc(n.rel.reason)}</div>` : ''}${n.rel.promoted ? `<div class="muted small">Promoted by you from a source-context association on ${esc(fmtDate(n.rel.promoted.at))}.</div>` : ''}${n.rel.evidence ? `<div class="evidence">“${esc(n.rel.evidence)}”</div>` : ''}<button class="btn small ghost conn-remove" data-unlink="${esc(n.rel.id)}" title="Remove this link">Remove</button></div>` : ''; }).join('') : '<p class="muted">No connections yet.</p>'}
    <h4>Add a connection</h4>
    <div class="row"><select id="relTo">${state.objects.filter(x => x.id !== o.id).map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select>
    <select id="relType">${REL_TYPES.map(t => `<option>${t}</option>`).join('')}</select></div>
    <input id="relEvidence" placeholder="Evidence / why (optional) — a quote or note">
    <button class="btn small" id="addRel">Add connection</button>
    <p style="margin-top:12px"><button class="btn ghost small" onclick="go('graph',{graphId:'${o.id}'})">Open in Graph</button>
    <button class="btn ghost small" id="branchBtn">Start an exploration from this object</button></p>
    ${localGraphSVG(o.id, 1)}
  </div>
  ${ctx.length ? `<div class="card"><h3>Mentioned alongside in sources <span class="chip rel-contextual">source context — not graph links</span></h3>
    <p class="muted small">These objects appear in the same source passage as ${esc(o.name)}. The source does not state how they are related, so they are not drawn in the graph. Promote one only if you judge there is a real relationship.</p>
    ${ctx.map(n => { const other = getObject(n.other); const s = n.rel.source_id ? getSource(n.rel.source_id) : null; return other ? `<div class="list-item"><span class="item-title" style="cursor:pointer" onclick="go('object',{objectId:'${other.id}'})">${esc(other.name)}</span>${s ? ` <span class="muted small">· in ${esc(s.title)}</span>` : ''}${n.rel.evidence ? `<div class="evidence">“${esc(n.rel.evidence)}”</div>` : ''}<button class="btn small ghost" data-promote="${n.rel.id}">Promote to a relationship…</button></div>` : ''; }).join('')}</div>` : ''}
  <div class="card"><h3>Where this came from</h3>
    ${o.passages.length ? o.passages.map(p => `<div class="evidence">“${esc(p)}”</div>`).join('') : ''}
    ${o.source_ids.length ? o.source_ids.map(id => { const s = getSource(id); return s ? `<div class="list-item" onclick="go('source',{sourceId:'${s.id}'})"><span class="item-title">${esc(s.title)}</span><div class="muted small">${esc(s.platform)} · ${fmtDate(s.created_at)}</div></div>` : ''; }).join('') : '<p class="muted">No sources linked yet.</p>'}
    ${exps.length ? `<h4>Explorations anchored here</h4>` + exps.map(e => `<div class="list-item" onclick="go('exploration',{explorationId:'${e.id}'})"><span class="item-title">${esc(e.title)}</span></div>`).join('') : ''}
  </div>
  <div class="card"><h3>Recommended reading</h3>
    ${readings.length ? readings.map(r => `<div class="list-item"><span class="item-title">${esc(r.title)}</span> <span class="chip">${esc(r.purpose)}</span><div class="muted small">${esc(r.author)} · ${esc(r.publisher)} · ${esc(r.date)} · ${esc(r.source_type)}</div><div class="small">Helps answer: ${esc(r.question)}</div>${r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener">Open source</a>` : ''}</div>`).join('') : '<p class="muted">None yet.</p>'}
    <div class="row"><input id="rdTitle" placeholder="Title"><input id="rdAuthor" placeholder="Author"></div>
    <div class="row"><input id="rdPublisher" placeholder="Publisher / journal"><input id="rdDate" placeholder="Year / date"><input id="rdUrl" placeholder="URL"></div>
    <div class="row"><select id="rdType"><option>Peer-reviewed</option><option>Primary source</option><option>Institutional report</option><option>Book</option><option>Article</option><option>Commentary</option></select>
    <select id="rdPurpose"><option>contextualises</option><option>supports</option><option>challenges</option></select></div>
    <input id="rdQuestion" placeholder="What question does it help answer?">
    <button class="btn small" id="addReading">Add reading</button>
  </div>
  <div class="card"><button class="btn danger small" id="deleteObj">Delete this object</button></div>`;
  document.querySelectorAll('[data-claim-status]').forEach(b => b.addEventListener('click', () => { o.verification_status = b.dataset.claimStatus; touch(o); save(); render(); toast('Claim marked ' + b.dataset.claimStatus); }));
  document.getElementById('editObj').addEventListener('click', () => objectDialog({ heading: 'Edit name / type', name: o.name, type: o.type,
    note: 'The old name is kept as an alias, so links, searches and future suggestions still match it.',
    onSave: (name, type) => { const err = editObject(o, name, type); if (err) { toast(err); return false; } save(); render(); toast('Updated'); } }));
  document.getElementById('saveSynth').addEventListener('click', () => {
    const t = document.getElementById('synthText').value.trim(); if (!t) return;
    if (o.synthesis.current && o.synthesis.current !== t) o.synthesis.versions.push({ text:o.synthesis.current, at:now() });
    o.synthesis.current = t; o.status = 'developed'; o.as_of = now().slice(0,10); touch(o); save(); render(); toast('Synthesis saved');
  });
  document.getElementById('saveStance').addEventListener('click', () => { o.stance = document.getElementById('stanceText').value; touch(o); save(); toast('Stance saved'); });
  app.querySelectorAll('.conn-remove[data-unlink]').forEach(bt => bt.addEventListener('click', ev => { ev.stopPropagation(); removeRelationship(bt.dataset.unlink); }));
  document.getElementById('addRel').addEventListener('click', () => {
    const to = document.getElementById('relTo').value; if (!to) { toast('No other object to link to yet'); return; }
    createRelationship(o.id, to, document.getElementById('relType').value, document.getElementById('relEvidence').value.trim(), { relation_class:'user', basis:'user' });
    save(); render(); toast('Connection added');
  });
  document.getElementById('branchBtn').addEventListener('click', () => startExploration({ object_id:o.id, source_id:null, quote:o.name }, 'Explore: ' + o.name));
  document.querySelectorAll('[data-promote]').forEach(b => b.addEventListener('click', () => {
    const r = state.relationships.find(x => x.id === b.dataset.promote); if (!r) return;
    const A = getObject(r.from_id), B = getObject(r.to_id); if (!A || !B) return;
    const modal = document.getElementById('modal'), card = document.getElementById('modalCard');
    card.innerHTML = `<h3>Promote to a graph relationship</h3>
      <p class="muted small">${esc(A.name)} and ${esc(B.name)} share a source passage, but the source does not state a relationship. Promoting records <b>your</b> judgement as a typed relationship (labelled “added by you”); the original passage is kept as evidence.</p>
      ${r.evidence ? `<p class="evidence">“${esc(r.evidence)}”</p>` : ''}
      <label>${esc(A.name)} …</label><select id="promType">${REL_TYPES.filter(t => t !== 'associated-with').concat(['associated-with']).map(t => `<option>${t}</option>`).join('')}</select><label>… ${esc(B.name)}</label>
      <input id="promNote" placeholder="Why? (optional)">
      <div class="row"><button class="btn" id="promDo">Promote</button><button class="btn ghost" id="promCancel">Cancel</button></div>`;
    modal.hidden = false;
    document.getElementById('promCancel').addEventListener('click', () => modal.hidden = true);
    document.getElementById('promDo').addEventListener('click', () => {
      promoteContextual(r.id, document.getElementById('promType').value, document.getElementById('promNote').value.trim());
      modal.hidden = true; save(); render(); toast('Promoted to a relationship');
    });
  }));
  document.getElementById('addReading').addEventListener('click', () => {
    const title = document.getElementById('rdTitle').value.trim(); if (!title) return;
    state.readings.push(Object.assign(base(), { id:uid('read'), object_id:o.id, title,
      author:document.getElementById('rdAuthor').value, publisher:document.getElementById('rdPublisher').value,
      date:document.getElementById('rdDate').value, url:document.getElementById('rdUrl').value,
      source_type:document.getElementById('rdType').value, purpose:document.getElementById('rdPurpose').value,
      question:document.getElementById('rdQuestion').value }));
    save(); render(); toast('Reading added');
  });
  document.getElementById('deleteObj').addEventListener('click', () => {
    if (!confirm('Delete this object and its connections? Sources are kept.')) return;
    state.objects = state.objects.filter(x => x.id !== o.id);
    state.relationships = state.relationships.filter(r => r.from_id !== o.id && r.to_id !== o.id);
    state.readings = state.readings.filter(r => r.object_id !== o.id);
    save(); go('library');
  });
}

let suggestBusy = null, suggestError = {}; // sourceId -> message
function suggestAreaHTML(s){
  const runs = s.suggestion_runs || [];
  const last = runs[runs.length - 1];
  const err = suggestError[s.id];
  return `<button class="btn small" id="suggestBtn"${suggestBusy ? ' disabled' : ''}>${suggestBusy === s.id ? 'Suggesting…' : runs.length ? 'Suggest objects again' : 'Suggest objects'}</button>
    ${err ? `<div class="evidence" style="margin-top:8px">${esc(err)}<br><button class="btn small ghost" id="offlineBtn" style="margin-top:6px">Use offline suggestions instead (rule-based, lower quality)</button></div>` : ''}
    ${last ? `<div class="muted small" style="margin-top:6px">Last suggested ${esc(fmtDate(last.at))} by ${last.by === 'ai' ? esc((last.provider_label || last.provider) + ' · ' + last.model) + (last.cost_usd !== undefined ? ' · cost $' + Number(last.cost_usd).toFixed(4) : '') : 'offline rules'} · ${last.proposals} suggestion(s)${(last.dropped || []).length ? ` · ${last.dropped.length} discarded` : ''}${runs.length > 1 ? ' · ' + runs.length + ' runs in total' : ''}</div>
      ${(last.dropped || []).length && last.by === 'ai' ? `<details class="small"><summary class="muted">What was discarded and why</summary>${last.dropped.map(d => `<div>${esc(d.kind)}: ${esc(d.name)} — ${esc(d.reason)}</div>`).join('')}</details>` : ''}` : '<div class="muted small" style="margin-top:6px">Nothing suggested for this source yet. Suggestions run only when you ask.</div>'}`;
}
function wireSuggestArea(s){
  const b = document.getElementById('suggestBtn'); if (b) b.addEventListener('click', () => runSuggest(s));
  const off = document.getElementById('offlineBtn');
  if (off) off.addEventListener('click', () => { const n = suggestOffline(s); delete suggestError[s.id]; toast(n + ' offline suggestion(s) in the Review Queue'); go('review'); });
}
async function runSuggest(s){
  if (suggestBusy) return;
  suggestBusy = s.id; delete suggestError[s.id]; refreshSuggestArea(s);
  try {
    const r = await suggestFor(s);
    suggestBusy = null;
    toast(r.proposals + ' suggestion(s) in the Review Queue' + (r.dropped ? ' · ' + r.dropped + ' discarded (quote not in source)' : ''));
    go('review');
  } catch (e) {
    suggestBusy = null;
    // Demo: when AI isn't available (not switched on, declined, daily limit, budget used up),
    // fall back to the free rules at once, and say why.
    if (DEMO && e.fallback) { const n = suggestOffline(s); toast(e.message + ' ' + n + ' rule-based suggestion(s) in the Review Queue.'); go('review'); return; }
    suggestError[s.id] = e.message; refreshSuggestArea(s);
  }
}
function refreshSuggestArea(s){
  const el = document.getElementById('suggestArea');
  if (el && view === 'source' && currentSourceId === s.id) { el.innerHTML = suggestAreaHTML(s); wireSuggestArea(s); }
}
function renderSourcePage(){
  const s = getSource(currentSourceId);
  if (!s) { app.innerHTML = '<div class="card"><p class="muted">Source not found.</p></div>'; return; }
  const linked = state.objects.filter(o => o.source_ids.includes(s.id));
  app.innerHTML = `<div class="card"><h2>${esc(s.title)}</h2>
    <div class="muted small">${esc(s.platform)} · original date ${esc(s.original_date || '—')} · captured ${fmtDate(s.created_at)}</div>
    ${s.file_type === 'pdf' ? `<div class="muted small">Imported from PDF: ${esc(s.file_name || '')} · ${s.pages || '?'} page${s.pages === 1 ? '' : 's'}. The text was extracted on this device; line breaks were rejoined into paragraphs and “[Page N]” markers added — the wording itself is unchanged.</div>` : ''}
    <p class="muted small">Tip: select any word, phrase or paragraph in the original below to branch from it.</p>
    ${linked.length ? `<h3>Linked objects</h3>` + linked.map(o => `<span class="chip" style="cursor:pointer" onclick="go('object',{objectId:'${o.id}'})">${esc(o.name)}</span>`).join('') + `<p style="margin:8px 0 0"><button class="btn small ghost" onclick="showDocumentOnMap('${s.id}')">Show this source on the map</button></p>` : ''}
    <h3>Original — preserved verbatim</h3>
    <div class="source-text" id="sourceText">${esc(s.raw_text)}</div>
    <div id="suggestArea" style="margin-top:12px">${suggestAreaHTML(s)}</div>
    <p style="margin-top:12px"><button class="btn danger small" id="deleteSrc">Delete source</button></p></div>`;
  const el = document.getElementById('sourceText');
  el.addEventListener('mouseup', () => showSelectionBar(s));
  el.addEventListener('touchend', () => setTimeout(() => showSelectionBar(s), 60));
  wireSuggestArea(s);
  document.getElementById('deleteSrc').addEventListener('click', () => {
    if (!confirm('Delete this source? Objects created from it are kept.')) return;
    state.sources = state.sources.filter(x => x.id !== s.id);
    state.objects.forEach(o => { o.source_ids = o.source_ids.filter(id => id !== s.id); });
    save(); go('library');
  });
}

/* ---------- Selection branching ---------- */
let pendingSelection = null; // {text, source}
function showSelectionBar(source){
  const sel = window.getSelection();
  const text = sel ? sel.toString().trim() : '';
  const bar = document.getElementById('selectionBar');
  if (!text || text.length < 2) { bar.hidden = true; pendingSelection = null; return; }
  pendingSelection = { text: text.slice(0, 500), source };
  document.getElementById('selText').textContent = '“' + (text.length > 60 ? text.slice(0,60) + '…' : text) + '”';
  bar.hidden = false;
}
document.getElementById('selectionBar').addEventListener('click', e => {
  const b = e.target.closest('button[data-act]'); if (!b || !pendingSelection) return;
  const { text, source } = pendingSelection;
  const act = b.dataset.act;
  document.getElementById('selectionBar').hidden = true;
  if (act === 'close') { pendingSelection = null; return; }
  if (act === 'save') {
    const short = text.replace(/\s+/g, ' ').trim();
    objectDialog({ heading: 'Save as a knowledge object', passage: text, name: short.length > 80 ? short.slice(0, 80) : short, type: defaultTypeFor(short), saveLabel: 'Save object',
      note: 'The selected passage and this source are kept as its provenance. You can rename or retype it later on its page.',
      onSave: (name, type) => { const had = findObjectByName(name); const o = createObject(name, type, source.id, text); save(); toast(had ? 'Added this passage to the existing object “' + o.name + '”' : 'Saved as a knowledge object'); go('object', { objectId:o.id }); } });
  }
  if (act === 'explore') startExploration({ object_id:null, source_id:source.id, quote:text }, 'Explore: ' + text.slice(0,60));
  if (act === 'ask') { const exp = startExploration({ object_id:null, source_id:source.id, quote:text }, 'Question: ' + text.slice(0,60), true); }
  if (act === 'link') {
    const modal = document.getElementById('modal'), card = document.getElementById('modalCard');
    if (!state.objects.length) { toast('No objects yet — save it as an object first'); return; }
    card.innerHTML = `<h3>Link selection to an existing object</h3><p class="evidence">“${esc(text)}”</p>
      <select id="linkTarget">${state.objects.map(o => `<option value="${o.id}">${esc(o.name)}</option>`).join('')}</select>
      <div class="row"><button class="btn" id="linkDo">Link</button><button class="btn ghost" id="linkCancel">Cancel</button></div>`;
    modal.hidden = false;
    document.getElementById('linkCancel').addEventListener('click', () => modal.hidden = true);
    document.getElementById('linkDo').addEventListener('click', () => {
      const o = getObject(document.getElementById('linkTarget').value);
      if (o) { if (!o.source_ids.includes(source.id)) o.source_ids.push(source.id); if (!o.passages.includes(text)) o.passages.push(text); touch(o); save(); }
      modal.hidden = true; toast('Linked'); if (o) go('object', { objectId:o.id });
    });
  }
  pendingSelection = null;
});

function startExploration(anchor, title, silent){
  const e = Object.assign(base(), { id:uid('exp'), title: title || 'New exploration', anchor: anchor || {}, entries: [] });
  state.explorations.push(e); save();
  go('exploration', { explorationId: e.id });
  return e;
}
function renderExplorations(){
  const list = [...state.explorations].sort((a,b) => b.updated_at.localeCompare(a.updated_at));
  app.innerHTML = `<div class="card"><h2>Explorations</h2>
    <p class="muted small">An exploration is an investigation anchored to an object or a passage — not a parent chat. It can produce new objects and links.</p>
    <button class="btn" id="newExp">New exploration</button></div>
    <div class="card">${list.length ? list.map(e => `<div class="list-item" onclick="go('exploration',{explorationId:'${e.id}'})"><span class="item-title">${esc(e.title)}</span><div class="muted small">${e.entries.length} entr(ies) · ${fmtDate(e.updated_at)}${e.anchor && e.anchor.quote ? ' · anchored to: “' + esc(e.anchor.quote.slice(0,60)) + '”' : ''}</div></div>`).join('') : '<p class="muted">None yet. Branch from an object or from any selected passage in a source.</p>'}</div>`;
  document.getElementById('newExp').addEventListener('click', () => startExploration({}, 'New exploration'));
}
function renderExplorationPage(){
  const e = state.explorations.find(x => x.id === currentExplorationId);
  if (!e) { app.innerHTML = '<div class="card"><p class="muted">Exploration not found.</p></div>'; return; }
  const anchorObj = e.anchor && e.anchor.object_id ? getObject(e.anchor.object_id) : null;
  const anchorSrc = e.anchor && e.anchor.source_id ? getSource(e.anchor.source_id) : null;
  app.innerHTML = `<div class="card"><h2>${esc(e.title)}</h2>
    ${e.anchor && e.anchor.quote ? `<div class="evidence">Anchor: “${esc(e.anchor.quote)}”</div>` : ''}
    ${anchorObj ? `<p><span class="chip" style="cursor:pointer" onclick="go('object',{objectId:'${anchorObj.id}'})">${esc(anchorObj.name)}</span></p>` : ''}
    ${anchorSrc ? `<p class="small muted">From source: <a href="#" onclick="go('source',{sourceId:'${anchorSrc.id}'});return false;">${esc(anchorSrc.title)}</a></p>` : ''}
    <div id="entries">${e.entries.map(en => `<div class="entry"><div class="kind">${esc(en.kind)} · ${fmtDate(en.created_at)}</div><div style="white-space:pre-wrap">${esc(en.text)}</div></div>`).join('') || '<p class="muted">No entries yet. Add the question you are investigating, then paste or write responses and your notes as you go.</p>'}</div>
    <div class="row"><select id="entryKind"><option>question</option><option>response</option><option>note</option><option>conclusion</option></select></div>
    <textarea id="entryText" placeholder="Add an entry…"></textarea>
    <div class="row"><button class="btn" id="addEntry">Add entry</button>
    <button class="btn ghost" id="promoteBtn">Save as object…</button></div>
    <p class="muted small">Tip: to turn something from this exploration into knowledge, use “Save as object” on a selection in the source, or create an object from Capture and link it here via the object page.</p>
  </div>`;
  document.getElementById('addEntry').addEventListener('click', () => {
    const t = document.getElementById('entryText').value.trim(); if (!t) return;
    e.entries.push({ kind: document.getElementById('entryKind').value, text: t, created_at: now(), created_by:'owner' });
    touch(e); save(); render();
  });
  document.getElementById('promoteBtn').addEventListener('click', () => {
    const quote = e.anchor && e.anchor.quote ? e.anchor.quote.replace(/\s+/g, ' ').trim() : '';
    objectDialog({ heading: 'Save as a knowledge object', passage: quote, name: quote.length <= 80 ? quote : '', type: quote ? defaultTypeFor(quote) : 'concept', saveLabel: 'Save object',
      onSave: (name, type) => {
        const o = createObject(name, type, e.anchor ? e.anchor.source_id : null, e.anchor ? e.anchor.quote : '');
        if (!e.anchor.object_id) e.anchor.object_id = o.id;
        save(); go('object', { objectId: o.id });
      } });
  });
}

/* ---------- Knowledge map (v1.8) ----------
   The whole workspace on one interactive canvas: what you know (objects),
   where each piece came from (sources), how pieces connect and on what basis
   (stated / inferred / added by you), where you have branched off to dig
   deeper (explorations), and where you have written your own understanding.
   Colour = object type. Line style = basis of the link. Gold ring = you have
   written your understanding or stance. Dashed outline = unverified claim.
   Layout is a deterministic force layout, so the same workspace always draws
   the same map. Large workspaces show the most-connected 400 objects; search
   and filters reach the rest, and Focus view keeps the local, expand-outward
   view for any one object. */
const TYPE_COLOUR = { concept:'#A78BFA', entity:'#4FD1C5', group:'#5FD49B', place:'#A9C46C', claim:'#F0857A', argument:'#7D9CC0',
  question:'#9AB0C8', event:'#F2A65A', document:'#D8CCAE', work:'#E08BC4', method:'#6CB6F0', custom:'#A7A29A' };
/* Observatory: relationship meaning — stroke colour + mid-line marker name.
   Provenance (how a link is known) stays in the dash pattern, never colour. */
const REL_COLOUR = { 'supports':'#7CC6A4', 'challenges':'#E9A15C', 'contradicts':'#F0776A', 'explains':'#B49CFA', 'example-of':'#D2BEFF',
  'part-of':'#8E7CF0', 'derived-from':'#A7B3C2', 'influences':'#6CB6F0', 'contributes-to':'#59C9DA', 'resulted-from':'#4F92D6',
  'depends-on':'#8DB4E6', 'party-to':'#DDBF8B', 'operates-in':'#C9A46C', 'owned-by':'#E7CFA0', 'joint-venture-partner':'#BFA57A',
  'mining-operations-in':'#A98C5F', 'associated-with':'#7A8899' };
/* Observatory glyph system (component sheet): one shape per object type in a
   24x24 box, centre 12,12 — translucent shell (fill-opacity .18) + 1.5px colour
   stroke + a solid colour core (the same shape at 46% scale), so the map, the
   focus view, filters, panels and lists can never drift apart. */
function glyphPaths(type){
  const c = TYPE_COLOUR[type] || TYPE_COLOUR.custom;
  const core = inner => `<g transform="translate(12 12) scale(0.46) translate(-12 -12)">${inner.replace('%%C%%', c)}</g>`;
  switch (type) {
    case 'concept': { const d = 'M12 3 L21 12 L12 21 L3 12 Z'; return `<path d="${d}" fill="${c}" fill-opacity="0.18" stroke="${c}" stroke-width="1.5" stroke-linejoin="round"/>` + core(`<path d="${d}" fill="%%C%%"/>`); }
    case 'entity': return `<rect x="5" y="5" width="14" height="14" rx="3" fill="${c}" fill-opacity="0.18" stroke="${c}" stroke-width="1.5"/>` + core(`<rect x="5" y="5" width="14" height="14" rx="3" fill="%%C%%"/>`);
    case 'group': return `<rect x="3" y="7" width="18" height="10" rx="5" fill="${c}" fill-opacity="0.18" stroke="${c}" stroke-width="1.5"/><circle cx="8" cy="12" r="1.8" fill="#10151A"/><circle cx="12" cy="12" r="1.8" fill="#10151A"/><circle cx="16" cy="12" r="1.8" fill="#10151A"/>`;
    case 'place': { const d = 'M12 4 L20 19 L4 19 Z'; return `<path d="${d}" fill="${c}" fill-opacity="0.18" stroke="${c}" stroke-width="1.5" stroke-linejoin="round"/>` + core(`<path d="${d}" fill="%%C%%"/>`); }
    case 'claim': return `<circle cx="12" cy="12" r="8" fill="${c}" fill-opacity="0.18" stroke="${c}" stroke-width="1.5"/><circle cx="12" cy="12" r="3.7" fill="${c}"/>`;
    case 'argument': { const d = 'M12 3 L19 5.5 V11 C19 16 16 19.5 12 21 C8 19.5 5 16 5 11 V5.5 Z'; return `<path d="${d}" fill="${c}" fill-opacity="0.18" stroke="${c}" stroke-width="1.5" stroke-linejoin="round"/>` + core(`<path d="${d}" fill="%%C%%"/>`); }
    case 'question': return `<path d="M13.94 4.76 A7.5 7.5 0 1 0 19.24 10.06" fill="none" stroke="${c}" stroke-width="1.5" stroke-linecap="round"/><circle cx="12" cy="12" r="2.2" fill="${c}"/>`;
    case 'event': { let pts = ''; for (let i = 0; i < 24; i++) { const a = (i * 15 - 90) * Math.PI / 180, rr = i % 2 === 0 ? 9.5 : 6.4; pts += (12 + rr * Math.cos(a)).toFixed(2) + ',' + (12 + rr * Math.sin(a)).toFixed(2) + ' '; } return `<polygon points="${pts.trim()}" fill="${c}" fill-opacity="0.18" stroke="${c}" stroke-width="1.5" stroke-linejoin="round"/><circle cx="12" cy="12" r="2.4" fill="${c}"/>`; }
    case 'document': return `<path d="M7 3 H16 L19 6 V21 H7 Z" fill="${c}" stroke="${c}" stroke-width="1.5" stroke-linejoin="round"/><path d="M16 3 V6 H19" fill="none" stroke="#10151A" stroke-width="1.2" stroke-linejoin="round"/><path d="M9.5 11 H16.5 M9.5 14.5 H16.5 M9.5 18 H14" fill="none" stroke="#10151A" stroke-width="1.3" stroke-linecap="round"/>`;
    case 'work': return `<rect x="6" y="4" width="13" height="16" rx="1.5" fill="${c}" fill-opacity="0.18" stroke="${c}" stroke-width="1.5"/><path d="M6 5.5 Q6 4 7.5 4 H9.5 V20 H7.5 Q6 20 6 18.5 Z" fill="${c}"/>`;
    case 'method': { const d = 'M21 12 L16.5 4.5 L7.5 4.5 L3 12 L7.5 19.5 L16.5 19.5 Z'; return `<path d="${d}" fill="${c}" fill-opacity="0.18" stroke="${c}" stroke-width="1.5" stroke-linejoin="round"/>` + core(`<path d="${d}" fill="%%C%%"/>`); }
    default: return `<path d="M9 3.5 L15 3.5 L20.5 9 L20.5 15 L15 20.5 L9 20.5 L3.5 15 L3.5 9 Z" fill="${c}" fill-opacity="0.18" stroke="${c}" stroke-width="1.5" stroke-linejoin="round"/><circle cx="12" cy="12" r="2.2" fill="${c}"/>`;
  }
}
function glyphSVG(type, px){
  return `<svg class="glyph-ic" width="${px}" height="${px}" viewBox="0 0 24 24" aria-hidden="true">${glyphPaths(type)}</svg>`;
}
/* Layer glyphs: sources and explorations never take a type colour or gold ring. */
function layerPaths(kind){
  if (kind === 'source') return `<rect x="6" y="4" width="13" height="17" rx="1.5" fill="none" stroke="#8A97A5" stroke-width="1.6"/><path d="M6 8.5 H19" fill="none" stroke="#8A97A5" stroke-width="1.6"/><path d="M9 12.5 H16 M9 16 H14" fill="none" stroke="#8A97A5" stroke-width="1.4" stroke-linecap="round"/>`;
  return `<path d="M12 3 C13 8 16 11 21 12 C16 13 13 16 12 21 C11 16 8 13 3 12 C8 11 11 8 12 3 Z" fill="#C9B8F0" fill-opacity="0.10" stroke="#C9B8F0" stroke-width="1.5" stroke-linejoin="round"/>`;
}
function layerGlyphSVG(kind, px){
  return `<svg class="glyph-ic" width="${px}" height="${px}" viewBox="0 0 24 24" aria-hidden="true">${layerPaths(kind)}</svg>`;
}
/* Mid-line edge markers, drawn pointing +x, ~9px long, centred on 0,0. */
function markerPath(type, colour){
  const c = colour || REL_COLOUR[type] || '#7A8899';
  const ln = inner => `<path d="${inner}" fill="none" stroke="${c}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`;
  switch (type) {
    case 'supports': return `<path d="M-4 -3.5 L4 0 L-4 3.5 Z" fill="${c}"/>`;
    case 'challenges': return ln('M-4 -4 V4 M-4 0 H3 M3 -2.5 V2.5');
    case 'contradicts': return ln('M-3 -3 L3 3 M3 -3 L-3 3');
    case 'explains': return ln('M-4 -4 L1 0 L-4 4');
    case 'example-of': return `<circle r="2.6" fill="none" stroke="${c}" stroke-width="1.6"/>`;
    case 'part-of': return `<path d="M0 -3.2 L3.2 0 L0 3.2 L-3.2 0 Z" fill="${c}"/>`;
    case 'derived-from': return `<path d="M-3.5 -3.5 L4 0 L-3.5 3.5 Z" fill="none" stroke="${c}" stroke-width="1.6" stroke-linejoin="round"/>`;
    case 'influences': return ln('M-5 -4 L-1 0 L-5 4 M0 -4 L4 0 L0 4');
    case 'contributes-to': return `<path d="M-3.5 -3.5 L4 0 L-3.5 3.5 Z" fill="none" stroke="${c}" stroke-width="1.6" stroke-linejoin="round"/><circle r="1" fill="${c}"/>`;
    case 'resulted-from': return `<circle r="2" fill="${c}"/>`;
    case 'depends-on': return `<path d="M0 -3.2 L3.2 0 L0 3.2 L-3.2 0 Z" fill="none" stroke="${c}" stroke-width="1.6" stroke-linejoin="round"/>`;
    case 'party-to': return `<rect x="-2.5" y="-2.5" width="5" height="5" fill="${c}"/>`;
    case 'operates-in': return ln('M-4 -4 V4') + `<path d="M-1 -3.5 L4 0 L-1 3.5 Z" fill="${c}"/>`;
    case 'owned-by': return `<rect x="-2.75" y="-2.75" width="5.5" height="5.5" fill="none" stroke="${c}" stroke-width="1.6"/>`;
    case 'joint-venture-partner': return `<circle cx="-2.5" r="1.6" fill="${c}"/><circle cx="2.5" r="1.6" fill="${c}"/>`;
    case 'mining-operations-in': return ln('M-4 -3.5 L0 0 L-4 3.5 M4 -3.5 L0 0 L4 3.5');
    default: return '';
  }
}
const MAP_MAX = 400;
const mapView = { mode:'map', layers:{ sources:false, explorations:true, contextual:false }, hidden:{}, sourceFilter:'', docFocus:'', sel:null, t:{ x:0, y:0, k:1 }, fitted:false };
/* Document view (v1.10): one source's objects, the objects already on the map that
   they link to, and the source itself in the middle — so a new document's objects
   are easy to find and never look scattered, even before they have any links. */
function showDocumentOnMap(sourceId, note){
  const s = getSource(sourceId); if (!s) return;
  mapView.docFocus = sourceId; mapView.sourceFilter = ''; mapView.mode = 'map'; mapView.sel = null; mapView.hidden = {}; mapView.fitted = false;
  go('graph');
  // Phones: the map sits below the toolbar, so bring it into view.
  setTimeout(() => { const c = document.getElementById('mapCanvas'); if (c && window.innerWidth < 760) c.scrollIntoView({ block: 'start' }); }, 60);
  const n = state.objects.filter(o => (o.source_ids || []).includes(sourceId)).length;
  toast((note ? note + ' — ' : '') + n + ' object' + (n === 1 ? '' : 's') + ' from “' + (s.title.length > 40 ? s.title.slice(0, 39) + '…' : s.title) + '” on the map');
}
function docFocusSets(){
  const fid = mapView.docFocus;
  const mine = new Set(state.objects.filter(o => (o.source_ids || []).includes(fid)).map(o => o.id));
  const near = new Set();
  semanticRelationships().forEach(r => { if (mine.has(r.from_id) && !mine.has(r.to_id)) near.add(r.to_id); if (mine.has(r.to_id) && !mine.has(r.from_id)) near.add(r.from_id); });
  const shared = state.objects.filter(o => mine.has(o.id) && (o.source_ids || []).some(id => id !== fid));
  const others = new Set(shared.flatMap(o => o.source_ids.filter(id => id !== fid && getSource(id))));
  return { mine, near, shared: shared.length, others: others.size };
}
/* Mobile inspector sheet (Task 3): three states — 'collapsed' (52px header
   strip only), 'mid' (~44%, summary + principal actions, map still usable
   above), 'open' (~88%, body scrolls independently). Desktop ignores this
   state entirely (the sheet bar is hidden and the panel is the side rail).
   Choice on deselect: mapSelect(null) collapses the sheet (header strip
   stays, so the panel remains discoverable) rather than hiding it; the next
   selection restores 'mid'. A user-collapsed sheet stays collapsed when the
   selection changes to another item. sheetCollapsedByDeselect distinguishes
   the two. The panel element is re-created on every render, and its sheet
   listeners are attached to that fresh element in mapSelect, so no listener
   or state leaks between views. */
let sheetState = 'mid';
let sheetCollapsedByDeselect = false;
function sheetApply(){
  const p = (typeof document !== 'undefined') ? document.getElementById('mapPanel') : null;
  if (!p) return;
  p.dataset.sheet = sheetState;
  p.classList.toggle('sheet-collapsed', sheetState === 'collapsed');
  p.classList.toggle('sheet-mid', sheetState === 'mid');
  p.classList.toggle('sheet-open', sheetState === 'open');
  const btn = p.querySelector ? p.querySelector('.sheet-toggle') : null;
  if (btn) {
    btn.setAttribute('aria-expanded', sheetState === 'collapsed' ? 'false' : 'true');
    btn.textContent = sheetState === 'open' ? '⌄' : '⌃';
  }
  /* Mirror the state onto .map-wrap so the mobile CSS can position the zoom
     dock (.map-zoom, inside .map-canvas) relative to the sheet: the panel
     is the dock's uncle, not an ancestor, so CSS cannot key off
     p.dataset.sheet alone. Desktop ignores data-sheet entirely. */
  const wrap = p.closest ? p.closest('.map-wrap') : null;
  if (wrap) wrap.dataset.sheet = sheetState;
  dockSync();
}
/* Mobile zoom-dock tuck: when the sheet is open, or the graph area left
   exposed above the sheet is too short to hold the dock comfortably, the
   dock is hidden (CSS: the [data-sheet="open"] rule / .dock-tucked) and
   marked aria-hidden with its buttons removed from the tab order; it
   restores automatically when the sheet returns to mid/collapsed over a
   tall-enough canvas. Threshold: exposed height < dock height + 2×12px
   margins. Sheet heights mirror the CSS — collapsed 52px, mid 44%, open
   88% — as fractions of the canvas height (.map-wrap wraps the canvas
   exactly on mobile). Desktop (>820px) never tucks. */
function dockSync(){
  if (typeof document === 'undefined') return;
  const dock = document.querySelector ? document.querySelector('.map-zoom') : null;
  if (!dock) return;
  const mobile = (typeof window !== 'undefined' && window.matchMedia) ? window.matchMedia('(max-width:820px)').matches : false;
  let tucked = false;
  if (mobile) {
    const canvas = document.getElementById('mapCanvas');
    if (canvas && canvas.clientHeight) {
      const sheetH = sheetState === 'collapsed' ? 52 : canvas.clientHeight * (sheetState === 'open' ? 0.88 : 0.44);
      const exposed = canvas.clientHeight - sheetH;
      tucked = exposed < (dock.offsetHeight || 56) + 24;
    }
  }
  dock.classList.toggle('dock-tucked', tucked);
  const hidden = mobile && (tucked || sheetState === 'open');
  dock.setAttribute('aria-hidden', hidden ? 'true' : 'false');
  dock.querySelectorAll('button').forEach(b => { b.tabIndex = hidden ? -1 : 0; });
}
function sheetSet(s){
  if (s !== 'collapsed' && s !== 'mid' && s !== 'open') return;
  sheetState = s;
  if (s !== 'collapsed') sheetCollapsedByDeselect = false;
  sheetApply();
}
/* Chevron cycle: collapsed → mid → open → mid → … */
function sheetCycle(){
  sheetSet(sheetState === 'collapsed' ? 'mid' : sheetState === 'mid' ? 'open' : 'mid');
}
/* One drag step: dir > 0 expands, dir < 0 collapses. */
function sheetStep(dir){
  const order = ['collapsed', 'mid', 'open'];
  const i = Math.min(2, Math.max(0, order.indexOf(sheetState) + (dir > 0 ? 1 : -1)));
  sheetSet(order[i]);
}
function sheetTitleHTML(id, byId, edges){
  if (!id) return `<span class="sheet-name">Nothing selected</span>`;
  if (id.startsWith('edge:')) {
    const e = (edges || []).find(x => x.id === id.slice(5));
    const r = e && e.r;
    const A = r ? getObject(r.from_id) : null, B = r ? getObject(r.to_id) : null;
    return `<span class="sheet-name">${A ? esc(A.name) : 'Link'} ${r ? '· ' + esc(r.type) + ' · ' : ''}${B ? esc(B.name) : ''}</span><span class="chip">link</span>`;
  }
  const nd = byId ? byId.get(id) : null;
  if (nd && nd.kind === 'source') return `<span class="sheet-name">${esc(nd.s.title)}</span><span class="chip">source</span>`;
  if (nd && nd.kind === 'exploration') return `<span class="sheet-name">${esc(nd.e.title.replace(/^Explore:\s*/, ''))}</span><span class="chip">exploration</span>`;
  const o = getObject(id);
  if (!o) return `<span class="sheet-name">Nothing selected</span>`;
  return `<span class="sheet-name">${esc(o.name)}</span><span class="chip">${esc(o.type)}</span>`;
}
let mapLayout = { key:'', pos:new Map() };
function mapHash(str){ let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967296; }
function hasUnderstanding(o){ return !!((o.synthesis && o.synthesis.current && o.synthesis.current.trim()) || (o.stance && o.stance.trim())); }

function mapModel(){
  const rels = state.relationships.filter(r => mapView.layers.contextual || !isContextual(r));
  const deg = new Map();
  rels.forEach(r => { deg.set(r.from_id, (deg.get(r.from_id) || 0) + 1); deg.set(r.to_id, (deg.get(r.to_id) || 0) + 1); });
  let objs = state.objects.filter(o => !mapView.hidden[o.type]);
  if (mapView.docFocus && !getSource(mapView.docFocus)) mapView.docFocus = '';
  const focus = mapView.docFocus ? docFocusSets() : null;
  if (focus) objs = objs.filter(o => focus.mine.has(o.id) || focus.near.has(o.id));
  else if (mapView.sourceFilter) objs = objs.filter(o => (o.source_ids || []).includes(mapView.sourceFilter));
  let capped = 0;
  if (objs.length > MAP_MAX) { capped = objs.length; objs = [...objs].sort((a, b) => (deg.get(b.id) || 0) - (deg.get(a.id) || 0)).slice(0, MAP_MAX); }
  const ids = new Set(objs.map(o => o.id));
  const nodes = objs.map(o => ({ id:o.id, kind:'object', o, deg:deg.get(o.id) || 0, other: !!(focus && !focus.mine.has(o.id)) }));
  const edges = rels.filter(r => ids.has(r.from_id) && ids.has(r.to_id) && r.from_id !== r.to_id).map(r => ({ id:r.id, kind:'rel', a:r.from_id, b:r.to_id, r }));
  if (focus && !mapView.layers.sources) {
    const s = getSource(mapView.docFocus), linked = objs.filter(o => focus.mine.has(o.id));
    if (linked.length) { nodes.push({ id:s.id, kind:'source', s, deg:linked.length, labelled:true }); linked.forEach(o => edges.push({ id:'prov_' + s.id + '_' + o.id, kind:'prov', a:s.id, b:o.id })); }
    // Other documents that share objects with this one are drawn too, joined to the shared
    // objects only — that is how a new document connects to what was already on the map.
    state.sources.forEach(o2 => {
      if (o2.id === s.id) return;
      const shared = linked.filter(o => (o.source_ids || []).includes(o2.id));
      if (!shared.length) return;
      nodes.push({ id:o2.id, kind:'source', s:o2, deg:shared.length, other:true, labelled:true });
      shared.forEach(o => edges.push({ id:'prov_' + o2.id + '_' + o.id, kind:'prov', a:o2.id, b:o.id }));
    });
  }
  // In a document view, every object of the document is labelled (there are few of them).
  if (focus && nodes.length <= 80) nodes.forEach(n => { if (n.kind === 'object' && !n.other) n.labelled = true; });
  if (mapView.layers.sources) {
    state.sources.forEach(s => {
      const linked = objs.filter(o => (o.source_ids || []).includes(s.id));
      if (!linked.length) return;
      nodes.push({ id:s.id, kind:'source', s, deg:linked.length });
      linked.forEach(o => edges.push({ id:'prov_' + s.id + '_' + o.id, kind:'prov', a:s.id, b:o.id }));
    });
  }
  if (mapView.layers.explorations) {
    state.explorations.forEach(e => {
      const anchor = e.anchor && e.anchor.object_id;
      if (!anchor || !ids.has(anchor)) return;
      nodes.push({ id:e.id, kind:'exploration', e, deg:1 });
      edges.push({ id:'exp_' + e.id, kind:'exp', a:anchor, b:e.id });
    });
  }
  return { nodes, edges, capped };
}

function mapComputeLayout(nodes, edges){
  const key = nodes.map(n => n.id).join(',') + '|' + edges.map(e => e.id).join(',');
  if (mapLayout.key === key) return mapLayout.pos;
  const n = nodes.length, idx = new Map(nodes.map((nd, i) => [nd.id, i]));
  const x = new Float64Array(n), y = new Float64Array(n), dx = new Float64Array(n), dy = new Float64Array(n);
  const R = 60 * Math.sqrt(n + 1);
  const E = edges.map(e => [idx.get(e.a), idx.get(e.b), e.kind === 'rel' ? 1 : 0.6]).filter(e => e[0] !== undefined && e[1] !== undefined);
  // Warm start (stability): reuse previous positions when available; new nodes
  // start at the centroid of already-placed neighbours + a small hash offset.
  const prevPos = (mapLayout.pos && mapLayout.pos.size) ? mapLayout.pos : null;
  const adj = nodes.map(() => []);
  E.forEach(([a, b]) => { adj[a].push(b); adj[b].push(a); });
  const placed = new Array(n).fill(false);
  nodes.forEach((nd, i) => {
    if (prevPos && prevPos.has(nd.id)) { const p = prevPos.get(nd.id); x[i] = p[0]; y[i] = p[1]; placed[i] = true; }
  });
  nodes.forEach((nd, i) => {
    if (placed[i]) return;
    const nb = adj[i].filter(j => placed[j]);
    if (nb.length) {
      let cx = 0, cy = 0; nb.forEach(j => { cx += x[j]; cy += y[j]; }); cx /= nb.length; cy /= nb.length;
      x[i] = cx + (mapHash(nd.id + '~wx') - 0.5) * 40; y[i] = cy + (mapHash(nd.id + '~wy') - 0.5) * 40;
    } else { const a = mapHash(nd.id) * 2 * Math.PI, r = R * Math.sqrt(mapHash(nd.id + '~')); x[i] = r * Math.cos(a); y[i] = r * Math.sin(a); }
    placed[i] = true;
  });
  const K = 118, iters = n > 250 ? 340 : 520;
  let temp = R / 3;
  for (let it = 0; it < iters; it++) {
    dx.fill(0); dy.fill(0);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      let ddx = x[i] - x[j], ddy = y[i] - y[j], d2 = ddx * ddx + ddy * ddy;
      if (d2 < 0.01) { ddx = 0.1 + mapHash(i + ':' + j); ddy = 0.1; d2 = ddx * ddx + ddy * ddy; }
      if (d2 > 490000) continue;                       // far apart: ignore (keeps big maps fast)
      const f = K * K / d2;
      dx[i] += ddx * f; dy[i] += ddy * f; dx[j] -= ddx * f; dy[j] -= ddy * f;
    }
    E.forEach(([a, b, w]) => {
      const ddx = x[a] - x[b], ddy = y[a] - y[b], d = Math.sqrt(ddx * ddx + ddy * ddy) || 0.01;
      const f = w * d / K;                              // attraction d²/K along the unit vector
      dx[a] -= ddx * f; dy[a] -= ddy * f; dx[b] += ddx * f; dy[b] += ddy * f;
    });
    for (let i = 0; i < n; i++) {
      dx[i] -= x[i] * 0.016; dy[i] -= y[i] * 0.016;    // gentle pull to the middle; clusters separate naturally
      const m = Math.sqrt(dx[i] * dx[i] + dy[i] * dy[i]) || 1, step = Math.min(m, temp);
      x[i] += dx[i] / m * step; y[i] += dy[i] / m * step;
    }
    temp = Math.max(1, temp * 0.985);
  }
  // Post-pass: nudge apart nodes whose labels would overlap (label ≈ 6.3 px per character, 2 lines of height).
  const lw = nodes.map(nd => Math.min(34, mapLabel(nd).length) * 6.3 / 2 + 12), lh = 30;
  const halfH = lh + 6; // include glyph radius in the vertical half-extent
  for (let pass = 0; pass < 140; pass++) {
    let movedAny = false;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const ox = lw[i] + lw[j] - Math.abs(x[i] - x[j]), oy = 2 * halfH - Math.abs(y[i] - y[j]);
      if (ox > 0 && oy > 0) {
        movedAny = true;
        if (oy < ox) { const s2 = (y[i] < y[j] ? -1 : 1) * oy / 2; y[i] += s2; y[j] -= s2; }
        else { const s2 = (x[i] < x[j] ? -1 : 1) * ox / 2; x[i] += s2; x[j] -= s2; }
      }
    }
    if (!movedAny) break;
  }
  const pos = new Map(); nodes.forEach((nd, i) => pos.set(nd.id, [x[i], y[i]]));
  mapLayout = { key, pos };
  return pos;
}

function mapNodeR(nd){ return nd.kind === 'object' ? 7 + 2.6 * Math.sqrt(nd.deg) : nd.kind === 'source' ? 7 : 6; }
function mapEdgeStyle(e){
  if (e.kind === 'prov') return { stroke:'#55606A', dash:'', w:1, cls:'prov' };
  if (e.kind === 'exp') return { stroke:'#C9B8F0', dash:'4 3', w:1.3, cls:'exp' };
  const r = e.r, t = r.type;
  const stroke = REL_COLOUR[t] || '#7A8899';
  const c = r.relation_class;
  const dash = c === 'explicit' ? '' : c === 'inferred' ? '7 5' : c === 'user' ? '12 4 2 4' : c === 'contextual' ? '1 5' : '2 4';
  return { stroke, dash, w: c === 'contextual' ? 1 : 1.8, cls:'rel' + (c === 'contextual' ? ' ctx' : '') };
}
/* Shared claim-status indicator, centred on 0,0 in the caller's local
   coordinates: dashed circle = unverified, solid circle = verified, plus a
   status pip (supported / challenged / qualified / verified, with a tick for
   verified). Used identically by the whole map (mapShape) and by the local /
   Focus graph (localGraphSVG), so the two views can never drift apart. */
function claimStatusSVG(o, r){
  if (!o || o.type !== 'claim') return '';
  const colour = TYPE_COLOUR[o.type] || TYPE_COLOUR.custom;
  const status = o.verification_status || 'unverified';
  let out = '';
  if (status === 'unverified') out += `<circle r="${(r * 0.78).toFixed(1)}" fill="none" stroke="${colour}" stroke-width="1.6" stroke-dasharray="3 2.4"/>`;
  if (status === 'verified') out += `<circle r="${(r * 0.86).toFixed(1)}" fill="none" stroke="${colour}" stroke-width="1.2"/>`;
  const pipFill = { supported:'#63B96F', challenged:'#E9A15C', qualified:'#F2EDDF', verified:'#F2EDDF' }[status];
  if (pipFill) {
    const px = (r * 0.74).toFixed(1), py = (-r * 0.74).toFixed(1);
    out += `<circle cx="${px}" cy="${py}" r="2.3" fill="${pipFill}"/>`;
    if (status === 'verified') out += `<path d="M${(r * 0.74 - 1.2).toFixed(1)} ${py} L${(r * 0.74 - 0.3).toFixed(1)} ${( -r * 0.74 + 1).toFixed(1)} L${(r * 0.74 + 1.3).toFixed(1)} ${(-r * 0.74 - 1).toFixed(1)}" fill="none" stroke="#10151A" stroke-width="0.9" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  return out;
}
function mapShape(nd, r){
  if (nd.kind === 'source') return `<g class="mn-glyph"><g transform="translate(${-r} ${-r}) scale(${(2 * r / 24).toFixed(3)})">${layerPaths('source')}</g></g>`;
  if (nd.kind === 'exploration') return `<g class="mn-glyph"><g transform="translate(${-r} ${-r}) scale(${(2 * r / 24).toFixed(3)})">${layerPaths('exploration')}</g></g>`;
  const o = nd.o;
  const ring = hasUnderstanding(o) ? `<circle r="${r + 4}" fill="none" stroke="#E8B84A" stroke-width="1.8"/>` : '';
  /* Separate groups so selection dimming (Task 2) can fade glyph+label only,
     leaving the gold ring and claim status at full opacity. */
  return `<g class="mn-ring">${ring}</g><g class="mn-glyph"><g transform="translate(${-r} ${-r}) scale(${(2 * r / 24).toFixed(3)})">${glyphPaths(o.type)}</g></g><g class="mn-status">${claimStatusSVG(o, r)}</g>`;
}
function mapLabel(nd){
  const t = nd.kind === 'object' ? nd.o.name : nd.kind === 'source' ? nd.s.title : nd.e.title.replace(/^Explore:\s*/, '');
  return t.length > 34 ? t.slice(0, 33) + '…' : t;
}

function renderGraphPage(){
  if (!state.objects.length) {
    app.innerHTML = '<div class="card"><h2>Knowledge map</h2><p class="muted">No objects yet — the map grows as you capture sources and save what matters in them.</p>'
      + (DEMO ? '<p>Add a document — paste a note, an article or an AI chat, or import a PDF — and Mind Map suggests what in it is worth knowing. You decide what goes on the map.</p><div class="row"><button class="btn" onclick="go(\'capture\')">Add a document</button>' + (demoArticles().length ? '<button class="btn ghost" onclick="demoUseArticle(0)">Try a sample article</button>' : '') + '</div>' : '') + '</div>';
    return;
  }
  const modeBar = `<div class="seg" role="tablist"><button data-mode="map" class="${mapView.mode === 'map' ? 'on' : ''}">Whole map</button><button data-mode="focus" class="${mapView.mode === 'focus' ? 'on' : ''}">Focus on one object</button></div>`;
  if (mapView.mode === 'focus') { renderFocusGraph(modeBar); }
  else renderKnowledgeMap(modeBar);
  app.querySelectorAll('.seg [data-mode]').forEach(b => b.addEventListener('click', () => { mapView.mode = b.dataset.mode; if (mapView.mode === 'focus' && mapView.sel && getObject(mapView.sel)) graphFocusId = mapView.sel; render(); }));
}
function renderFocusGraph(modeBar){
  if (!graphFocusId || !getObject(graphFocusId)) graphFocusId = state.objects[0].id;
  app.innerHTML = `<div class="card"><div class="map-head"><h2>Graph — focus view</h2>${modeBar}</div>
    <p class="muted small">Pick one object and expand outward from it.</p>
    <div class="row"><select id="graphFocus">${[...state.objects].sort((a, b) => a.name.localeCompare(b.name)).map(o => `<option value="${o.id}" ${o.id===graphFocusId?'selected':''}>${esc(o.name)}</option>`).join('')}</select>
    <select id="graphDepth"><option value="1">Depth 1</option><option value="2" selected>Depth 2</option></select></div>
    <div id="graphHolder">${localGraphSVG(graphFocusId, 2)}</div>
    <p class="muted small">Tap a node to open its page. Line pattern = how the link is known: solid: stated in a source · dashed (7 5): inferred by Mind Map · dash-dot (12 4 2 4): added by you · short-dashed (2 4): origin unrecorded (unclassified). Line colour and the mid-line marker show the relationship type, which is also written on the line. Source-context associations are not graph links and are never drawn in this view. Claim nodes carry the same status marks as the whole map: a dashed outline means unverified, a solid inner outline plus a ticked pip means verified, and a coloured pip marks supported / challenged / qualified.</p></div>`;
  const redraw = () => { graphFocusId = document.getElementById('graphFocus').value; document.getElementById('graphHolder').innerHTML = localGraphSVG(graphFocusId, parseInt(document.getElementById('graphDepth').value, 10)); };
  document.getElementById('graphFocus').addEventListener('change', redraw);
  document.getElementById('graphDepth').addEventListener('change', redraw);
}

function renderKnowledgeMap(modeBar){
  const { nodes, edges, capped } = mapModel();
  const pos = mapComputeLayout(nodes, edges);
  const byId = new Map(nodes.map(n => [n.id, n]));
  const sem = semanticRelationships();
  const cnt = c => sem.filter(r => r.relation_class === c).length;
  const typesPresent = OBJ_TYPES.filter(t => state.objects.some(o => o.type === t));
  const withUnderstanding = state.objects.filter(hasUnderstanding).length;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  pos.forEach(([x, y]) => { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); });
  if (!isFinite(minX)) { minX = minY = -100; maxX = maxY = 100; }
  const bounds = { minX, minY, maxX, maxY };
  const edgeSVG = edges.map(e => {
    const p1 = pos.get(e.a), p2 = pos.get(e.b); if (!p1 || !p2) return '';
    const st = mapEdgeStyle(e), f = n => n.toFixed(1);
    const mx = (p1[0] + p2[0]) / 2, my = (p1[1] + p2[1]) / 2, ang = Math.atan2(p2[1] - p1[1], p2[0] - p1[0]) * 180 / Math.PI;
    const ln = `x1="${f(p1[0])}" y1="${f(p1[1])}" x2="${f(p2[0])}" y2="${f(p2[1])}"`;
    return `<g class="medge ${st.cls}" data-edge="${esc(e.id)}" data-a="${esc(e.a)}" data-b="${esc(e.b)}">${e.kind === 'rel' ? `<title>${esc(e.r.type)}</title>` : ''}<line ${ln} stroke="${st.stroke}" stroke-width="${st.w}" vector-effect="non-scaling-stroke"${st.dash ? ` stroke-dasharray="${st.dash}"` : ''}/>${e.kind === 'rel' ? `<line class="hit" ${ln}/><g transform="translate(${f(mx)},${f(my)}) rotate(${f(ang)})"><g class="mk">${markerPath(e.r.type, st.stroke)}</g></g>` : ''}</g>`;
  }).join('');
  const nodeSVG = nodes.map(nd => {
    const [x, y] = pos.get(nd.id), r = mapNodeR(nd);
    // Label tiers: at a distance only hubs are labelled; zooming in reveals the rest.
    const minor = nd.labelled ? ' tier3 tier4' : nd.kind !== 'object' ? ' minor tier1' : nd.deg >= 8 ? ' tier3 tier4' : nd.deg >= 4 ? ' tier3' : nd.deg >= 2 ? ' tier2' : ' minor tier1';
    const R = r + 8;
    const reticle = `<g class="reticle mn-sel" fill="none" stroke="#F2EDDF" stroke-width="1.6"><path d="M${-R} ${-R + 6} V${-R} H${-R + 6} M${R - 6} ${-R} H${R} V${-R + 6} M${R} ${R - 6} V${R} H${R - 6} M${-R + 6} ${R} H${-R} V${R - 6}"/></g>`;
    /* Glyph (inside mapShape's .mn-glyph) and label (in the .mn-glyph group
       below) are the only parts dimmed on non-highlighted nodes; .mn-ring,
       .mn-status and .mn-sel stay at full opacity (see styles.css). */
    return `<g class="mnode ${nd.kind}${minor}${nd.other ? ' other' : ''}" data-id="${esc(nd.id)}" transform="translate(${x.toFixed(1)},${y.toFixed(1)})" tabindex="0" role="button" aria-label="${esc(mapLabel(nd))}"><g class="ns">${mapShape(nd, r)}${reticle}<g class="mn-glyph"><text class="nlabel" y="${(r * (nd.o && nd.o.type === 'claim' ? 1.2 : 1) + 14).toFixed(1)}" text-anchor="middle">${esc(mapLabel(nd))}</text></g></g></g>`;
  }).join('');
  app.innerHTML = `<div class="card map-card">
    <div class="map-head"><h2>Knowledge map</h2>${modeBar}</div>
    <p class="muted small map-stats">${state.objects.length} objects · ${sem.length} links (${cnt('explicit')} stated in a source, ${cnt('inferred')} inferred, ${cnt('user')} added by you${sem.length - cnt('explicit') - cnt('inferred') - cnt('user') ? ', ' + (sem.length - cnt('explicit') - cnt('inferred') - cnt('user')) + ' unclassified' : ''}) · ${state.sources.length} sources · ${state.explorations.length} explorations · your understanding written for ${withUnderstanding}</p>
    <div class="map-tools">
      <input id="mapSearch" class="map-search" placeholder="Find an object…" list="mapNames" autocomplete="off">
      <datalist id="mapNames">${state.objects.map(o => `<option value="${esc(o.name)}">`).join('')}</datalist>
      <select id="mapSource"><option value="">From all sources</option>${state.sources.map(s => `<option value="${s.id}" ${mapView.sourceFilter === s.id ? 'selected' : ''}>Only from: ${esc(s.title.length > 60 ? s.title.slice(0, 59) + '…' : s.title)}</option>`).join('')}</select>
      <label class="tog"><input type="checkbox" id="lySources" ${mapView.layers.sources ? 'checked' : ''}> Sources</label>
      <label class="tog"><input type="checkbox" id="lyExp" ${mapView.layers.explorations ? 'checked' : ''}> Explorations</label>
      <label class="tog"><input type="checkbox" id="lyCtx" ${mapView.layers.contextual ? 'checked' : ''}> Source-context associations</label>
    </div>
    ${mapView.docFocus && getSource(mapView.docFocus) ? (() => { const f = docFocusSets(); const t = getSource(mapView.docFocus).title;
      const parts = [];
      if (f.shared) parts.push(`${f.shared} also in ${f.others === 1 ? 'another document' : f.others + ' other documents'} on your map (shown with ${f.others === 1 ? 'it' : 'them'})`);
      if (f.near.size) parts.push(`${f.near.size} already on your map that ${f.mine.size === 1 ? 'it links' : 'they link'} to (shown fainter)`);
      return `<div class="doc-focus"><span>Showing <b>${esc(t.length > 70 ? t.slice(0, 69) + '…' : t)}</b>: ${f.mine.size} object${f.mine.size === 1 ? '' : 's'} from it${parts.length ? ' — ' + parts.join('; ') : ' — nothing else on your map connects to it yet'}.</span> <button class="btn small ghost" id="docFocusOff">Show the whole map</button></div>`; })() : ''}
    <div class="map-types">${typesPresent.map(t => `<button class="tchip${mapView.hidden[t] ? ' off' : ''}" data-type="${t}">${glyphSVG(t, 13)}${t}</button>`).join('')}</div>
    ${capped ? `<p class="muted small">Showing the ${MAP_MAX} most-connected of ${capped} objects. Use search, a source or the type buttons to narrow it, or Focus view for any one object.</p>` : ''}
    <div class="map-wrap">
      <div class="map-canvas" id="mapCanvas">
        <svg id="mapSvg" role="img" aria-label="Knowledge map">
          <g id="mapG" transform="translate(${mapView.t.x},${mapView.t.y}) scale(${mapView.t.k})">${edgeSVG}${nodeSVG}</g></svg>
        <div class="map-zoom"><button data-z="in" aria-label="Zoom in">+</button><button data-z="out" aria-label="Zoom out">−</button><button data-z="fit" aria-label="Fit to screen">⤢</button></div>
      </div>
      <aside class="map-panel" id="mapPanel"></aside>
    </div>
    <details class="map-legend"${lsGet('mindmap.observatory.legendOpen') === '1' ? ' open' : ''}><summary>How to read the map</summary>
      <div class="legend-grid">
        <div><b>Shapes — object type</b><br>${OBJ_TYPES.map(t => `${glyphSVG(t, 15)} ${t}`).join('<br>')}<br>${layerGlyphSVG('exploration', 15)} exploration — a branch where you dug deeper<br>${layerGlyphSVG('source', 15)} source (turn on “Sources”)<br><span class="muted small">A claim is someone's assertion, not established fact.</span></div>
        <div><b>Rings and outlines</b><br><svg width="18" height="18"><circle cx="9" cy="9" r="7.5" fill="none" stroke="#e8b84a" stroke-width="1.8"/><circle cx="9" cy="9" r="4" fill="#a78bfa"/></svg> gold ring: you have written your own understanding or stance<br><svg width="18" height="18"><circle cx="9" cy="9" r="6" fill="#f0857a" fill-opacity=".18" stroke="#f0857a" stroke-width="1.6" stroke-dasharray="3 2"/></svg> dashed outline: claim not yet verified (a coloured pip marks supported / challenged / qualified / verified; a verified claim also gets a solid inner outline and a tick on its pip)<br>Bigger = more connections</div>
        <div><b>Links — basis (line pattern)</b><br><svg width="40" height="8"><line x1="0" y1="4" x2="40" y2="4" stroke="#8d978f" stroke-width="2"/></svg> stated in a source<br><svg width="40" height="8"><line x1="0" y1="4" x2="40" y2="4" stroke="#8d978f" stroke-width="2" stroke-dasharray="7 5"/></svg> inferred from a passage<br><svg width="40" height="8"><line x1="0" y1="4" x2="40" y2="4" stroke="#8d978f" stroke-width="2" stroke-dasharray="12 4 2 4"/></svg> added by you<br><svg width="40" height="8"><line x1="0" y1="4" x2="40" y2="4" stroke="#8d978f" stroke-width="2" stroke-dasharray="1 5"/></svg> source context only (off by default)<br><svg width="40" height="8"><line x1="0" y1="4" x2="40" y2="4" stroke="#8d978f" stroke-width="2" stroke-dasharray="2 4"/></svg> origin unrecorded (unclassified)<br><svg width="40" height="8"><line x1="0" y1="4" x2="40" y2="4" stroke="#55606a" stroke-width="1"/></svg> source → object: provenance, not evidence<br><span class="muted small">Focus view uses the same line patterns and markers, except source-context lines never appear there — those associations are not drawn in Focus view.</span></div>
        <div><b>Links — meaning (colour + marker)</b><br><svg width="40" height="8"><line x1="0" y1="4" x2="40" y2="4" stroke="#7cc6a4" stroke-width="2"/></svg> supports<br><svg width="40" height="8"><line x1="0" y1="4" x2="40" y2="4" stroke="#e9a15c" stroke-width="2"/></svg> challenges<br><svg width="40" height="8"><line x1="0" y1="4" x2="40" y2="4" stroke="#f0776a" stroke-width="2"/></svg> contradicts<br><svg width="40" height="8"><line x1="0" y1="4" x2="40" y2="4" stroke="#b49cfa" stroke-width="2"/></svg> explains<br><span class="muted small">17 relationship types in all — each has its own colour and a mid-line marker that points from → to. Select a link to see its type, basis and passage.</span></div>
      </div>
      <p class="muted small">Drag to move around, scroll or pinch to zoom. Tap anything — an object, a link, a branch, a source — to see where it came from.</p>
    </details>
  </div>`;
  wireKnowledgeMap(nodes, edges, pos, byId, bounds);
}

function wireKnowledgeMap(nodes, edges, pos, byId, bounds){
  const svg = document.getElementById('mapSvg'), g = document.getElementById('mapG'), panel = document.getElementById('mapPanel');
  // The SVG's coordinate system is the canvas in pixels; the map sits inside one pan/zoom transform.
  // Labels keep the same on-screen size at every zoom level, so they stay readable.
  const box = svg.getBoundingClientRect ? svg.getBoundingClientRect() : { width:800, height:600 }, W = Math.max(200, box.width), H = Math.max(200, box.height);
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  /* TRUE fit: the complete displayed network, no readability clamp. This is
     what the Fit button (data-z="fit") applies. Node glyphs and labels are
     counter-scaled (.ns uses --inv), so they occupy a constant SCREEN size
     at any zoom: a node's world-space extent is its screen extent / k. The
     fit therefore expands the centre bounds by each node's own screen
     extents — glyph radius + gold-ring/status slack, plus the label's width
     and its drop below the glyph for labels the disclosure tiers will
     actually show at that scale — and solves for k iteratively. Extents
     only ever shrink k, so the label set fixed from the first-pass scale
     is a superset of what renders at the final scale. Layout positions and
     fitReadable()'s default-view behaviour are untouched. */
  const labelTier = nd => nd.kind !== 'object' ? 1 : nd.deg >= 8 ? 4 : nd.deg >= 4 ? 3 : nd.deg >= 2 ? 2 : 1;
  const labelShownAt = (nd, k) => { const t = labelTier(nd); return k >= 1.15 ? true : k >= 0.75 ? t >= 2 : k >= 0.3 ? t >= 3 : t >= 4; };
  let labelCtx = null;
  const labelHalfW = nd => {
    const txt = mapLabel(nd);
    let w = txt.length * 6.4;
    try {
      if (!labelCtx) labelCtx = document.createElement('canvas').getContext('2d');
      if (labelCtx) { labelCtx.font = (nd.kind === 'object' ? '11.5px' : '10px') + ' "IBM Plex Sans", sans-serif'; w = labelCtx.measureText(txt).width; }
    } catch(e){}
    return w / 2 + 4;   // + label halo stroke
  };
  const fit = () => {
    const PAD = 12;
    const k0 = Math.min(1.4, W / (bounds.maxX - bounds.minX + 220), H / (bounds.maxY - bounds.minY + 150));
    if (!nodes.length) return { x: 0, y: 0, k: 1 };
    // Per-node screen-space extents from the centre: [left, right, up, down].
    const exts = nodes.map(nd => {
      const [x, y] = pos.get(nd.id);
      const r = mapNodeR(nd), g = r + 6;   // glyph + gold ring (r+4, stroke 1.8) + status pip slack
      let l = g, rr = g, u = g, d = g;
      if (labelShownAt(nd, k0)) {
        const hw = labelHalfW(nd);
        l = Math.max(l, hw); rr = Math.max(rr, hw);
        d = Math.max(d, r * (nd.o && nd.o.type === 'claim' ? 1.2 : 1) + 17);
      }
      return { x, y, l, r: rr, u, d };
    });
    const expanded = k => {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      exts.forEach(e => { minX = Math.min(minX, e.x - e.l / k); maxX = Math.max(maxX, e.x + e.r / k); minY = Math.min(minY, e.y - e.u / k); maxY = Math.max(maxY, e.y + e.d / k); });
      return { minX, minY, maxX, maxY };
    };
    let k = k0;
    for (let i = 0; i < 5; i++) {
      const eb = expanded(k);
      const kN = Math.min(1.4, (W - 2 * PAD) / (eb.maxX - eb.minX), (H - 2 * PAD) / (eb.maxY - eb.minY));
      if (Math.abs(kN - k) < 0.0005) { k = kN; break; }
      k = kN;
    }
    const eb = expanded(k);
    return { x: W / 2 - k * (eb.minX + eb.maxX) / 2, y: H / 2 - k * (eb.minY + eb.maxY) / 2, k };
  };
  /* DEFAULT (first render per layout key only): a readable view — the true
     fit, but with the scale clamped up to a floor so labels stay legible,
     centred on the network centroid (mean of node positions). At the Sample C
     scale (~113 objects, ~1000x620 canvas) the true fit lands near k≈0.45;
     below the label-tier thresholds (far <0.75) almost all labels vanish, so
     the floor is 0.55: tier-3 hub labels are shown and the user can pan, zoom
     out, or press Fit for the whole network. Filter/layer changes do NOT
     re-apply this (the fitted/fitKey guard below is unchanged). */
  const READABLE_K_MIN = 0.55;
  const fitReadable = () => {
    const t = fit();
    if (t.k >= READABLE_K_MIN) return t;
    let cx = 0, cy = 0, n = 0;
    pos.forEach(([x, y]) => { cx += x; cy += y; n++; });
    if (!n) return t;
    cx /= n; cy /= n;
    const k = READABLE_K_MIN;
    return { x: W / 2 - k * cx, y: H / 2 - k * cy + 10 * Math.min(1, k), k };
  };
  if (!mapView.fitted || mapView.fitKey !== mapLayout.key) { mapView.t = fitReadable(); mapView.fitted = true; mapView.fitKey = mapLayout.key; }
  const applyT = () => { g.setAttribute('transform', `translate(${mapView.t.x},${mapView.t.y}) scale(${mapView.t.k})`); if (svg.style && svg.style.setProperty) svg.style.setProperty('--inv', (1 / mapView.t.k).toFixed(4)); svg.classList.toggle('far', mapView.t.k < 0.75); svg.classList.toggle('mid', mapView.t.k >= 0.75 && mapView.t.k < 1.15); svg.classList.toggle('vfar', mapView.t.k < 0.3); };
  applyT();
  const svgPoint = (cx, cy) => { const m = svg.getScreenCTM(); if (!m) return { x:0, y:0 }; const p = new DOMPoint(cx, cy).matrixTransform(m.inverse()); return { x:p.x, y:p.y }; };
  const zoomAt = (factor, cx, cy) => {
    const k2 = Math.min(6, Math.max(0.25, mapView.t.k * factor)), f = k2 / mapView.t.k;
    const p = (cx === undefined) ? { x: W / 2, y: H / 2 } : svgPoint(cx, cy);
    mapView.t.x = p.x - (p.x - mapView.t.x) * f; mapView.t.y = p.y - (p.y - mapView.t.y) * f; mapView.t.k = k2; applyT();
  };
  const centreOn = id => {
    const p = pos.get(id); if (!p) return;
    if (mapView.t.k < 1.2) mapView.t.k = 1.2;
    mapView.t.x = W / 2 - p[0] * mapView.t.k; mapView.t.y = H / 2 - p[1] * mapView.t.k; applyT();
  };
  // pan + pinch with pointer events
  const pts = new Map(); let pan = null, pinch = null, moved = false;
  svg.addEventListener('pointerdown', ev => {
    pts.set(ev.pointerId, { x:ev.clientX, y:ev.clientY }); moved = false;
    if (pts.size === 1) pan = { x:ev.clientX, y:ev.clientY, tx:mapView.t.x, ty:mapView.t.y };
    if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d:Math.hypot(a.x - b.x, a.y - b.y), k:mapView.t.k }; pan = null; }
  });
  svg.addEventListener('pointermove', ev => {
    if (!pts.has(ev.pointerId)) return;
    pts.set(ev.pointerId, { x:ev.clientX, y:ev.clientY });
    if (pinch && pts.size === 2) {
      const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
      zoomAt((pinch.k * d / pinch.d) / mapView.t.k, (a.x + b.x) / 2, (a.y + b.y) / 2); moved = true; return;
    }
    if (pan) {
      const dist = Math.hypot(ev.clientX - pan.x, ev.clientY - pan.y);
      if (dist > 4) { if (!moved) { try { svg.setPointerCapture(ev.pointerId); } catch(e){} } moved = true; }
      if (moved) { const m = svg.getScreenCTM(); const s = m ? m.a : 1; mapView.t.x = pan.tx + (ev.clientX - pan.x) / s; mapView.t.y = pan.ty + (ev.clientY - pan.y) / s; applyT(); }
    }
  });
  const endPt = ev => { pts.delete(ev.pointerId); if (pts.size < 2) pinch = null; if (!pts.size) pan = null; };
  svg.addEventListener('pointerup', endPt); svg.addEventListener('pointercancel', endPt);
  svg.addEventListener('wheel', ev => { ev.preventDefault(); zoomAt(ev.deltaY < 0 ? 1.15 : 1 / 1.15, ev.clientX, ev.clientY); }, { passive:false });
  svg.addEventListener('click', ev => {
    if (moved) { moved = false; return; }
    const n = ev.target.closest('.mnode'), e = ev.target.closest('.medge');
    if (n) mapSelect(n.dataset.id); else if (e) mapSelect('edge:' + e.dataset.edge); else mapSelect(null);
  });
  svg.addEventListener('keydown', ev => { const n = ev.target.closest && ev.target.closest('.mnode'); if (n && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); mapSelect(n.dataset.id); } });
  document.querySelectorAll('.map-zoom [data-z]').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.z === 'in') zoomAt(1.3); else if (b.dataset.z === 'out') zoomAt(1 / 1.3); else { mapView.t = fit(); applyT(); }
  }));
  /* Legend preference: the legend starts collapsed on first load (no 'open'
     attribute unless the stored preference says otherwise — see the markup
     in renderKnowledgeMap); toggling it persists the choice to the
     Observatory storage namespace. Collapsed, its height shrinks to the
     summary line and the desktop flex column gives the space to .map-wrap. */
  const legend = document.querySelector('.map-legend');
  if (legend) legend.addEventListener('toggle', () => { try { localStorage.setItem('mindmap.observatory.legendOpen', legend.open ? '1' : '0'); } catch(e){} });
  // toolbar
  const s = document.getElementById('mapSearch');
  const find = () => {
    const q = normName(s.value); if (!q) return;
    const o = state.objects.find(x => normName(x.name) === q) || state.objects.find(x => (x.aliases || []).some(a => normName(a) === q)) || state.objects.find(x => normName(x.name).includes(q));
    if (!o) { toast('No object called that'); return; }
    if (!byId.has(o.id)) { mapView.hidden = {}; mapView.sourceFilter = ''; mapView.docFocus = ''; mapView.sel = o.id; mapView.centreNext = true; render(); setTimeout(() => { const s2 = document.getElementById('mapSearch'); if (s2) s2.value = ''; }, 0); return; }
    mapSelect(o.id); centreOn(o.id);
  };
  s.addEventListener('keydown', ev => { if (ev.key === 'Enter') find(); });
  s.addEventListener('change', find);
  document.getElementById('mapSource').addEventListener('change', ev => { mapView.sourceFilter = ev.target.value; mapView.docFocus = ''; mapView.fitted = false; render(); });
  const dfo = document.getElementById('docFocusOff'); if (dfo) dfo.addEventListener('click', () => { mapView.docFocus = ''; mapView.fitted = false; render(); });
  document.getElementById('lySources').addEventListener('change', ev => { mapView.layers.sources = ev.target.checked; render(); });
  document.getElementById('lyExp').addEventListener('change', ev => { mapView.layers.explorations = ev.target.checked; render(); });
  document.getElementById('lyCtx').addEventListener('change', ev => { mapView.layers.contextual = ev.target.checked; render(); });
  document.querySelectorAll('.map-types .tchip').forEach(b => b.addEventListener('click', () => { const t = b.dataset.type; mapView.hidden[t] = !mapView.hidden[t]; render(); }));
  // selection highlight + panel
  function mapSelect(id){
    mapView.sel = id;
    const keep = new Set();
    if (id && id.startsWith('edge:')) { const e = edges.find(x => x.id === id.slice(5)); if (e) { keep.add(e.a); keep.add(e.b); } }
    else if (id) { keep.add(id); edges.forEach(e => { if (e.a === id) keep.add(e.b); if (e.b === id) keep.add(e.a); }); }
    svg.classList.toggle('has-sel', !!id && keep.size > 0);
    svg.querySelectorAll('.mnode').forEach(n => { n.classList.toggle('hl', keep.has(n.dataset.id)); n.classList.toggle('sel', n.dataset.id === id); });
    svg.querySelectorAll('.medge').forEach(el => {
      const on = id && (id.startsWith('edge:') ? el.dataset.edge === id.slice(5) : (el.dataset.a === id || el.dataset.b === id));
      el.classList.toggle('hl', !!on);
    });
    /* Sheet state on selection change: deselect collapses (see the sheet
       state block by mapView); a fresh selection after a deselect restores
       'mid'; otherwise the current state is kept. */
    if (!id) { sheetState = 'collapsed'; sheetCollapsedByDeselect = true; }
    else if (sheetCollapsedByDeselect) { sheetState = 'mid'; sheetCollapsedByDeselect = false; }
    panel.setAttribute('role', 'region');
    panel.setAttribute('aria-label', 'Selected item details');
    panel.innerHTML = `<div class="sheet-bar"><span class="sheet-grab" aria-hidden="true"></span><span class="sheet-title">${sheetTitleHTML(id, byId, edges)}</span><button type="button" class="sheet-toggle" aria-expanded="true" aria-controls="mapPanel" aria-label="Expand or collapse the details panel">⌃</button></div><div class="sheet-body">${mapPanelHTML(id, byId, edges)}</div>`;
    sheetApply();
    /* Sheet controls: chevron cycles collapsed → mid → open → mid; a drag on
       the bar snaps one step past a 40px threshold. Listeners live on this
       freshly rendered panel, so they are discarded with it on re-render. */
    const sheetBar = panel.querySelector('.sheet-bar');
    const sheetBtn = panel.querySelector('.sheet-toggle');
    if (sheetBtn) sheetBtn.addEventListener('click', ev => { ev.stopPropagation(); sheetCycle(); });
    if (sheetBar) {
      let dragY = null;
      sheetBar.addEventListener('pointerdown', ev => { if (ev.target.closest('.sheet-toggle')) return; dragY = ev.clientY; });
      sheetBar.addEventListener('pointerup', ev => {
        if (dragY === null) return;
        const dy = ev.clientY - dragY; dragY = null;
        if (dy <= -40) sheetStep(1); else if (dy >= 40) sheetStep(-1);
        else if (Math.abs(dy) < 8) sheetCycle(); /* a plain tap on the handle cycles like the chevron */
      });
      sheetBar.addEventListener('pointercancel', () => { dragY = null; });
    }
    panel.querySelectorAll('[data-sel]').forEach(a => a.addEventListener('click', ev => { ev.preventDefault(); const t = a.dataset.sel; mapSelect(t); if (!t.startsWith('edge:')) centreOn(t); }));
    panel.querySelectorAll('[data-go]').forEach(a => a.addEventListener('click', ev => { ev.preventDefault(); const [v, k, val] = a.dataset.go.split('|'); go(v, { [k]: val }); }));
    const fb = panel.querySelector('[data-focus]'); if (fb) fb.addEventListener('click', () => { graphFocusId = fb.dataset.focus; mapView.mode = 'focus'; render(); });
    panel.querySelectorAll('[data-unlink]').forEach(bt => bt.addEventListener('click', () => removeRelationship(bt.dataset.unlink)));
  }
  mapSelect(mapView.sel && (byId.has(mapView.sel) || mapView.sel.startsWith('edge:')) ? mapView.sel : null);
  if (mapView.centreNext && mapView.sel && byId.has(mapView.sel)) centreOn(mapView.sel);
  mapView.centreNext = false;
}

let mapResizeT = 0;
if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('resize', () => {
  clearTimeout(mapResizeT);
  mapResizeT = setTimeout(() => { if (state && view === 'graph' && mapView.mode === 'map') { mapView.fitted = false; render(); } }, 250);
});
function mapPanelHTML(id, byId, edges){
  if (!id) return `<div class="mp-empty"><b>Tap anything on the map.</b><p class="muted small">An object shows what you know about it and where each piece came from. A link shows its basis and the passage behind it. A branch shows where you dug deeper.</p>
    <p class="muted small">Gold rings mark the objects where you have written your own understanding — the map shows at a glance which ideas you have only read about and which you have worked through.</p></div>`;
  const srcLink = sid => { const s = getSource(sid); return s ? `<a href="#" data-go="source|sourceId|${s.id}">${esc(s.title)}</a> <span class="muted small">(${esc(s.platform)}${s.original_date ? ', ' + esc(s.original_date) : ''})</span>` : '<span class="muted small">source deleted</span>'; };
  const objLink = oid => { const o = getObject(oid); return o ? `<a href="#" data-sel="${o.id}">${esc(o.name)}</a>` : '—'; };
  if (id.startsWith('edge:')) {
    const e = edges.find(x => x.id === id.slice(5)); if (!e || !e.r) return '';
    const r = e.r;
    return `<div class="mp-kind">Link</div><h3>${objLink(r.from_id)} <span class="mp-rel">${esc(r.type)}</span> ${objLink(r.to_id)}</h3>
      <p>${relClassChip(r)}${r.status && r.status !== 'accepted' ? ` <span class="chip">${esc(r.status)}</span>` : ''}</p>
      ${r.evidence ? `<div class="evidence">“${esc(r.evidence)}”</div>` : '<p class="muted small">No passage recorded for this link.</p>'}
      ${r.reason ? `<p class="small"><b>Why:</b> ${esc(r.reason)}</p>` : ''}
      ${r.source_id ? `<p class="small"><b>From:</b> ${srcLink(r.source_id)}</p>` : r.relation_class === 'user' ? '<p class="small muted">You added this link yourself.</p>' : ''}
      ${r.relation_class === 'inferred' ? '<p class="muted small">Inferred: the passage supports this reading, but the source does not state the link outright.</p>' : ''}
      <p class="mp-actions"><button class="btn small ghost" data-unlink="${esc(r.id)}">Remove this link</button></p>`;
  }
  const nd = byId.get(id);
  if (nd && nd.kind === 'source') {
    const s = nd.s, objs = state.objects.filter(o => (o.source_ids || []).includes(s.id));
    return `<div class="mp-kind">Source</div><h3>${esc(s.title)}</h3><p class="muted small">${esc(s.platform)}${s.original_date ? ' · ' + esc(s.original_date) : ''}${s.file_type === 'pdf' ? ' · PDF, ' + (s.pages || '?') + ' pages' : ''}</p>
      <p class="small">${objs.length} object${objs.length === 1 ? '' : 's'} drawn from it: ${objs.slice(0, 14).map(o => objLink(o.id)).join(', ')}${objs.length > 14 ? '…' : ''}</p>
      <p><button class="btn small" data-go="source|sourceId|${s.id}">Open the source</button></p>`;
  }
  if (nd && nd.kind === 'exploration') {
    const e = nd.e, last = e.entries[e.entries.length - 1];
    const kinds = {}; e.entries.forEach(en => { kinds[en.kind] = (kinds[en.kind] || 0) + 1; });
    return `<div class="mp-kind">Exploration — a branch</div><h3>${esc(e.title.replace(/^Explore:\s*/, ''))}</h3>
      ${e.anchor && e.anchor.quote ? `<div class="evidence">Branched from: “${esc(e.anchor.quote)}”</div>` : ''}
      <p class="small">From ${objLink(e.anchor.object_id)}${e.anchor.source_id ? ' · in ' + srcLink(e.anchor.source_id) : ''}</p>
      <p class="muted small">${e.entries.length} entr${e.entries.length === 1 ? 'y' : 'ies'}: ${Object.entries(kinds).map(([k, n]) => n + ' ' + k + (n > 1 ? 's' : '')).join(', ')}</p>
      ${last ? `<div class="mp-entry"><div class="kind">${esc(last.kind)}</div>${esc(last.text.length > 320 ? last.text.slice(0, 319) + '…' : last.text)}</div>` : ''}
      <p><button class="btn small" data-go="exploration|explorationId|${e.id}">Open the exploration</button></p>`;
  }
  const o = getObject(id); if (!o) return '';
  const rels = neighbours(o.id), ctx = neighbours(o.id, { contextual:true });
  const readings = state.readings.filter(r => r.object_id === o.id), exps = state.explorations.filter(e => e.anchor && e.anchor.object_id === o.id);
  const syn = o.synthesis && o.synthesis.current, vers = (o.synthesis && o.synthesis.versions || []).length;
  const passages = (o.passages || []).slice(0, 3);
  return `<div class="mp-kind">${glyphSVG(o.type, 14)}${esc(o.type)}${o.status && o.type !== 'claim' ? ' · ' + esc(o.status) : ''}</div>
    <h3>${esc(o.name)}</h3>
    ${(o.aliases || []).length ? `<p class="muted small">Also known as: ${o.aliases.map(esc).join(', ')}</p>` : ''}
    ${o.type === 'claim' ? `<div class="mp-claim"><b>A claim, not an established fact.</b><br>Said by: ${esc(o.attributed_to || 'not recorded')} · ${esc(o.speech_act || 'assertion')}<br>Status: <b>${esc(o.verification_status || 'unverified')}</b>${o.original_wording && o.original_wording !== o.name ? `<br>Original wording: “${esc(o.original_wording)}”` : ''}</div>` : ''}
    <div class="mp-sec"><div class="mp-h">Your understanding</div>${syn ? `<p>${esc(syn)}</p>${vers ? `<p class="muted small">Revised ${vers} time${vers > 1 ? 's' : ''} — earlier versions kept.</p>` : ''}` : '<p class="muted small">Not written yet. Writing what you understand, in your own words, is the step that turns reading into knowing.</p>'}
      ${o.stance ? `<div class="mp-h">Your stance</div><p>${esc(o.stance)}</p>` : ''}</div>
    <div class="mp-sec"><div class="mp-h">Where it comes from</div>${(o.source_ids || []).length ? o.source_ids.map(sid => `<div class="small">${srcLink(sid)}</div>`).join('') : '<p class="muted small">Created by you, not from a source.</p>'}
      ${passages.map(p => `<div class="evidence">“${esc(p.length > 260 ? p.slice(0, 259) + '…' : p)}”</div>`).join('')}</div>
    ${rels.length ? `<div class="mp-sec"><div class="mp-h">Connections (${rels.length})</div>${rels.map(n => `<div class="mp-conn"><svg class="glyph-ic" width="12" height="12" viewBox="-6 -6 12 12" aria-hidden="true"><g>${markerPath(n.type, REL_COLOUR[n.type] || '#7A8899')}</g></svg> <a href="#" data-sel="edge:${n.rel.id}" class="mp-rel">${n.dir === 'out' ? esc(n.type) + ' →' : '← ' + esc(n.type)}</a> ${objLink(n.other)} ${relClassChip(n.rel)}</div>`).join('')}</div>` : ''}
    ${ctx.length ? `<p class="muted small">Also mentioned alongside ${ctx.length} other object${ctx.length > 1 ? 's' : ''} in its sources (source context — not a link).</p>` : ''}
    ${exps.length ? `<div class="mp-sec"><div class="mp-h">Branches you explored (${exps.length})</div>${exps.map(e => `<div class="small"><a href="#" data-go="exploration|explorationId|${e.id}">${esc(e.title.replace(/^Explore:\s*/, ''))}</a> <span class="muted">· ${e.entries.length} entries</span></div>`).join('')}</div>` : ''}
    ${readings.length ? `<div class="mp-sec"><div class="mp-h">Further reading (${readings.length})</div>${readings.map(r => `<div class="small">${r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.title)}</a>` : esc(r.title)}${r.author ? ' — ' + esc(r.author) : ''}${r.date ? ' (' + esc(r.date) + ')' : ''}${r.purpose ? ` <span class="chip">${esc(r.purpose)}</span>` : ''}</div>`).join('')}</div>` : ''}
    <p class="row mp-actions"><button class="btn small" data-go="object|objectId|${o.id}">Open page${syn ? '' : ' · write yours'}</button><button class="btn small ghost" data-focus="${o.id}">Focus view</button></p>`;
}

/* ---------- Cross-device sync (v1.2) ----------
   Protocol: GET/PUT /api/state?workspace=<workspace_id> with Bearer token.
   Sync is a three-way merge against the last-synced base snapshot kept in
   this browser (mindmap.syncBase):
   - GET first, always. A device with no local data PULLS, never pushes.
   - An empty local state can never overwrite a non-empty server copy.
   - Records merge per collection by id: deletions are detected against
     the base, an edit beats a deletion, and the later updated_at wins.
   - Before any merge/download replaces local state, a safety backup is
     kept in this browser (mindmap.preSyncBackup). */
const SYNC_COLLS = ['sources','objects','relationships','proposals','explorations','readings'];
function itemCount(s){ return SYNC_COLLS.reduce((n,k) => n + ((s && s[k]) ? s[k].length : 0), 0); }
function stateHash(s){ const c = {}; SYNC_COLLS.forEach(k => c[k] = (s && s[k]) || []); return JSON.stringify(c); }
function getSyncBase(){ try { const b = JSON.parse(bigGet('mindmap.syncBase') || 'null'); return (b && b.state) ? b : null; } catch(e){ return null; } }
function setSyncBase(st, remoteAt){ bigSet('mindmap.syncBase', JSON.stringify({ state: st, remote_at: remoteAt || '' })); }
function mergeRecords(baseArr, localArr, remoteArr){
  const bMap = new Map((baseArr||[]).map(r => [r.id, r]));
  const lMap = new Map((localArr||[]).map(r => [r.id, r]));
  const rMap = new Map((remoteArr||[]).map(r => [r.id, r]));
  const out = [];
  new Set([...bMap.keys(), ...lMap.keys(), ...rMap.keys()]).forEach(id => {
    const b = bMap.get(id), l = lMap.get(id), r = rMap.get(id);
    if (l && r) { out.push(JSON.stringify(l) === JSON.stringify(r) || String(l.updated_at||'') >= String(r.updated_at||'') ? l : r); return; }
    if (l && !r) { if (!b || JSON.stringify(l) !== JSON.stringify(b)) out.push(l); return; }
    if (r && !l) { if (!b || JSON.stringify(r) !== JSON.stringify(b)) out.push(r); return; }
  });
  return out;
}
function mergeStates(baseSt, localSt, remoteSt){
  const merged = { version:1, workspace: localSt.workspace, sync_meta:{ updated_at: now(), device_id: deviceId() } };
  SYNC_COLLS.forEach(k => merged[k] = mergeRecords(baseSt ? baseSt[k] : [], localSt[k], remoteSt[k]));
  return merged;
}
function adoptRemote(remoteState, remoteAt){
  bigSet('mindmap.preSyncBackup', JSON.stringify({ at: now(), state }));
  applyingRemote = true; state = remoteState; save(); applyingRemote = false;
  setSyncBase(state, remoteAt);
  render();
}
function syncConfig(){
  try { const c = JSON.parse(localStorage.getItem('mindmap.sync') || '{}');
    return { url: c.url || (location.protocol.startsWith('http') ? location.origin : ''), token: c.token || '', device: c.device || '', workspace: c.workspace || '' }; }
  catch(e){ return { url:'', token:'', device:'', workspace:'' }; }
}
function effectiveWorkspaceId(){ const c = syncConfig(); return c.workspace || state.workspace.id; }
function setSyncConfig(c){ localStorage.setItem('mindmap.sync', JSON.stringify(c)); }
function syncStatusText(){
  const c = syncConfig();
  if (!c.url || !c.token) return 'Not configured yet. Run the sync server (see README), then enter its URL and token here — and on each of your other devices.';
  return 'Configured for ' + c.url + ' as \u201c' + (c.device || 'This device') + '\u201d. Workspace ID: ' + effectiveWorkspaceId() + ' — enter this same ID on your other devices. Last change on this device: ' + fmtDate(state.sync_meta && state.sync_meta.updated_at) + '.';
}
let syncTimer = null, syncing = false;
function scheduleAutoSync(){
  if (DEMO) return;
  const c = syncConfig(); if (!c.url || !c.token) return;
  clearTimeout(syncTimer); syncTimer = setTimeout(() => syncNow(false), 2500);
}
async function syncFetch(path, opts){
  const c = syncConfig();
  // cache: 'no-store' — sync and AI answers must always come from the server, never a cache.
  const res = await fetch(c.url.replace(/\/$/,'') + path, Object.assign({ cache: 'no-store' }, opts || {}, { headers: Object.assign({ 'Authorization':'Bearer ' + c.token, 'Content-Type':'application/json' }, (opts && opts.headers) || {}) }));
  return res;
}
/* v1.7.1: every upload says which server version it was based on (if_match:
   the updated_at this device just read; '' if the server had nothing). The
   server refuses it (409) if the server has changed since, so a device can
   never overwrite data it has not seen. The next sync fetches and merges again. */
async function pushState(ifMatch){
  const c = syncConfig();
  const res = await syncFetch('/api/state?workspace=' + encodeURIComponent(effectiveWorkspaceId()), { method:'PUT', body: JSON.stringify({ state, device: c.device || 'This device', if_match: ifMatch || '' }) });
  if (res.status === 409) { const e = new Error('server changed'); e.code = 'stale'; throw e; }
  if (!res.ok) throw new Error('push failed (' + res.status + ')');
  const out = await res.json();
  setSyncBase(state, out.updated_at || '');
  return out;
}
async function syncNow(manual){
  if (DEMO) return;
  const c = syncConfig();
  if (!c.url || !c.token) { if (manual) toast('Add the sync server URL and token first'); return; }
  if (syncing) return; syncing = true;
  try {
    const res = await syncFetch('/api/state?workspace=' + encodeURIComponent(effectiveWorkspaceId()));
    if (res.status === 404) {
      if (itemCount(state) === 0 && getSyncBase()) { if (manual) toast('Nothing to upload — this device is empty'); }
      else { await pushState(''); if (manual) toast('Uploaded — this workspace is now on the server'); }
    }
    else if (!res.ok) { if (manual) toast(res.status >= 500 ? 'Server error (' + res.status + ') — sync stopped, nothing was uploaded' : 'Sync failed (' + res.status + ') — check URL and token'); }
    else {
      const remote = await res.json();
      const remoteState = remote.state, remoteAt = remote.updated_at || '';
      const base = getSyncBase(), baseState = base ? base.state : null;
      const localChanged = !baseState || stateHash(state) !== stateHash(baseState);
      const remoteChanged = !baseState || remoteAt !== (base.remote_at || '') || stateHash(remoteState) !== stateHash(baseState);
      if (!localChanged && !remoteChanged) { if (manual) toast('Already in sync'); }
      else if (!localChanged && remoteChanged) { adoptRemote(remoteState, remoteAt); if (manual) toast('Downloaded the latest version from ' + (remote.updated_by_device || 'another device')); }
      else if (localChanged && !remoteChanged) {
        if (itemCount(state) === 0 && itemCount(remoteState) > 0) { adoptRemote(remoteState, remoteAt); if (manual) toast('This device is empty — downloaded the server copy instead of overwriting it'); }
        else { await pushState(remoteAt); if (manual) toast('Uploaded your changes'); }
      }
      else {
        const merged = mergeStates(baseState, state, remoteState);
        if (itemCount(merged) === 0 && itemCount(remoteState) > 0) { adoptRemote(remoteState, remoteAt); if (manual) toast('Sync conflict — kept the server copy; your previous local state is backed up in this browser'); }
        else {
          bigSet('mindmap.preSyncBackup', JSON.stringify({ at: now(), state }));
          applyingRemote = true; state = merged; save(); applyingRemote = false;
          await pushState(remoteAt); render();
          if (manual) toast('Merged changes from both devices');
        }
      }
    }
  } catch(e){
    if (e && e.code === 'stale') { if (manual) toast('Another device synced at the same moment — syncing again'); syncing = false; scheduleAutoSync(); return; }
    if (manual) toast('Could not reach the sync server');
  }
  syncing = false;
}

/* ---------- Export / import ---------- */
function download(filename, text, type){
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: type || 'text/plain' }));
  a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function exportJSON(){ download('mindmap-backup-' + now().slice(0,10) + '.json', JSON.stringify(state, null, 2), 'application/json'); if (DEMO) publicBackupDone(); toast('Backup downloaded'); }
/* v1.10: remove a link (any link, whoever added it), with Undo. Sync carries the
   removal like any deletion: it is detected against the last synced copy. */
function removeRelationship(id){
  const r = state.relationships.find(x => x.id === id); if (!r) return;
  state.relationships = state.relationships.filter(x => x !== r);
  if (mapView.sel === 'edge:' + id) mapView.sel = null;
  save(); render();
  const a = getObject(r.from_id), b = getObject(r.to_id);
  toastAction('Link removed' + (a && b ? ': ' + a.name + ' ' + r.type + ' ' + b.name : ''), 'Undo', () => {
    if (state.relationships.some(x => x.id === r.id)) return;
    r.updated_at = now(); state.relationships.push(r); save(); render(); toast('Link restored');
  });
}
function toastAction(msg, label, fn){
  const t = document.getElementById('toast'); t.innerHTML = ''; t.append(document.createTextNode(msg + ' '));
  const b = document.createElement('button'); b.type = 'button'; b.className = 'toast-btn'; b.textContent = label;
  b.addEventListener('click', () => { t.hidden = true; fn(); });
  t.append(b); t.hidden = false; t.classList.add('has-action');
  clearTimeout(toastAction.timer); toastAction.timer = setTimeout(() => { t.hidden = true; t.classList.remove('has-action'); }, 7000);
}
function exportMarkdown(){
  let md = '# Mind Map — Knowledge Summary\n\nExported ' + fmtDate(now()) + '\n';
  state.objects.forEach(o => {
    md += `\n## ${o.name} (${o.type})\n`;
    if (o.synthesis.current) md += `\n${o.synthesis.current}\n`;
    if (o.stance) md += `\n**My stance:** ${o.stance}\n`;
    const rels = neighbours(o.id);
    if (rels.length) md += '\n**Connections:** ' + rels.map(n => { const t = getObject(n.other); return t ? `${n.type} → ${t.name} (${n.rel.relation_class ? (CLASS_LABEL[n.rel.relation_class] || n.rel.relation_class) + (n.rel.basis && n.rel.relation_class === 'inferred' ? ', ' + n.rel.basis : '') : 'unclassified'})` : ''; }).filter(Boolean).join('; ') + '\n';
    const ctxRels = neighbours(o.id, { contextual:true });
    if (ctxRels.length) md += '\n**Mentioned alongside in sources (source context, not stated relationships):** ' + ctxRels.map(n => { const t = getObject(n.other); return t ? t.name : ''; }).filter(Boolean).join('; ') + '\n';
    if (o.passages.length) md += '\n**Key passages:**\n' + o.passages.map(p => `> ${p}`).join('\n') + '\n';
  });
  md += '\n\n# Sources\n' + state.sources.map(s => `\n## ${s.title} (${s.platform}, ${s.original_date || ''})\n\n${s.raw_text}\n`).join('');
  download('mindmap-summary-' + now().slice(0,10) + '.md', md, 'text/markdown'); toast('Markdown summary downloaded');
}
function restoreBackup(file){
  if (!file) return;
  file.text().then(t => {
    try { const s = JSON.parse(t); if (!s || s.version !== 1 || !Array.isArray(s.objects)) throw new Error('bad file');
      if (!confirm('Restore this backup? It replaces everything currently in Mind Map on this device.')) return;
      state = s; save(); if (DEMO) publicBackupDone(); render(); toast('Backup restored');
    } catch(e){ toast('That file does not look like a Mind Map backup'); }
  });
}
document.getElementById('exportBtn').addEventListener('click', exportJSON);

/* ---------- PWA install ---------- */
let deferredPrompt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredPrompt = e; document.getElementById('installBtn').hidden = false; });
document.getElementById('installBtn').addEventListener('click', async () => {
  if (!deferredPrompt) return; deferredPrompt.prompt(); await deferredPrompt.userChoice; deferredPrompt = null; document.getElementById('installBtn').hidden = true;
});
if ('serviceWorker' in navigator) { window.addEventListener('load', () => navigator.serviceWorker.register('./service-worker.js').catch(() => {})); }

/* Make go() reachable from inline handlers */
window.go = go; window.decideProposal = decideProposal; window.exportJSON = exportJSON; window.exportMarkdown = exportMarkdown;

/* ---------- Guided tour (v1.8) ----------
   A short walk through the ideas behind Mind Map, using whatever is in the
   workspace (in the demo, the sample researcher's). Each step picks its own
   example — the most-connected object you have written about, a stated link,
   a claim, a branch — and skips itself if the workspace has nothing to show. */
let tourState = null;
function tourPicks(){
  const sem = semanticRelationships();
  const deg = id => sem.filter(r => r.from_id === id || r.to_id === id).length;
  const objs = [...state.objects].sort((a, b) => deg(b.id) - deg(a.id));
  const hub = objs.find(o => hasUnderstanding(o) && o.type !== 'claim' && (o.source_ids || []).length) || objs[0];
  // A stated link that says something (explains / supports / influences…), not a bare "part-of".
  const meaty = r => ['explains', 'challenges', 'contradicts'].includes(r.type) ? 3 : ['supports', 'influences', 'derived-from', 'resulted-from', 'contributes-to'].includes(r.type) ? 2 : 0;
  const stated = sem.filter(r => r.relation_class === 'explicit' && r.evidence && r.source_id)
    .map(r => [r, meaty(r) + (deg(r.from_id) + deg(r.to_id)) / 4 + Math.min(r.evidence.length, 160) / 160]).sort((a, b) => b[1] - a[1]).map(x => x[0])[0];
  // An unverified, attributed claim that is in a disagreement shows the idea best.
  const disputed = o => sem.some(r => (r.type === 'challenges' || r.type === 'contradicts') && (r.from_id === o.id || r.to_id === o.id));
  const claims = state.objects.filter(o => o.type === 'claim' && o.attributed_to);
  const claim = [...claims].sort((a, b) => ((disputed(b) ? 2 : 0) + (b.verification_status !== 'verified' && b.verification_status !== 'supported' ? 1 : 0) + deg(b.id) / 10)
    - ((disputed(a) ? 2 : 0) + (a.verification_status !== 'verified' && a.verification_status !== 'supported' ? 1 : 0) + deg(a.id) / 10))[0];
  const expScore = e => e.entries.length + (e.entries.some(en => en.kind === 'conclusion') ? 2 : 0) + deg(e.anchor.object_id) / 3;
  const exp = [...state.explorations].filter(e => e.anchor && e.anchor.object_id && getObject(e.anchor.object_id)).sort((a, b) => expScore(b) - expScore(a))[0];
  const src = (exp && exp.anchor.source_id && getSource(exp.anchor.source_id)) || state.sources[0];
  return { hub, stated, claim, exp, src, pending: state.proposals.some(p => p.status === 'pending') };
}
function tourSteps(){
  const p = tourPicks();
  const mapSel = id => () => { mapView.mode = 'map'; mapView.layers.explorations = true; mapView.sel = id; mapView.centreNext = !!id && !id.startsWith('edge:'); mapView.fitted = !id ? false : mapView.fitted; go('graph'); };
  const steps = [
    { title:'A map of what you have learned', target:'#mapCanvas', run: mapSel(null),
      text:'Each shape is something worth knowing — a concept, person, event, document, claim or open question — taken from what was read. Colour shows the type; clusters are topics. Lines that cross between clusters are where ideas from different fields meet.' },
    p.hub && { title:'Open any object', target:'#mapPanel', run: mapSel(p.hub.id),
      text:`This is “${esc(p.hub.name)}”. At the top is the reader's <b>own understanding</b>, in their words — kept apart from what any source says. Below it: every source it came from, with the exact passages. Gold rings on the map mark where the reader has written their understanding.` },
    p.stated && { title:'Every link says why it exists', target:'#mapPanel', run: mapSel('edge:' + p.stated.id),
      text:'A link is <b>stated</b> (the source says it — the passage is quoted), <b>inferred</b> (a reading of the passage, marked as such) or <b>added by you</b>. Solid, dashed and dash-dot lines on the map show which.' },
    p.claim && { title:'A claim is not a fact', target:'#mapPanel', run: mapSel(p.claim.id),
      text:'Claims keep who made them and their original wording, and stay <b>unverified</b> until the reader marks them otherwise — even when the source is an AI chat. Red lines show where one claim challenges another.' },
    p.exp && { title:'Branch off to go deeper', target:'#mapPanel', run: mapSel(p.exp.id),
      text:'Reading once gives surface knowledge. An <b>exploration</b> is a branch anchored to the exact passage that raised a question — questions, answers, notes and a conclusion. On the map, branches are the small lilac diamonds.' },
    p.hub && { title:'Write what you understand', target:'#synthText', run: () => go('object', { objectId: p.hub.id }),
      text:'On an object\'s page the reader writes their current understanding and their own stance. Each revision is kept, so you can see how your thinking changed.' },
    p.src && { title:'Branch from any passage', target:'#sourceText', run: () => go('source', { sourceId: p.src.id }),
      text:'Sources are kept word for word. Select any phrase to explore it, save it as an object, link it, or ask a question about it.' },
    { title:'Bring in what you read', target:'#capFile', run: () => go('capture'),
      text:'Paste an AI chat, a note or an article — or import a PDF, read on your own device. Knowledge buried across chats and notes ends up in one place.' },
    p.pending && { title:'Suggestions propose — you decide', target:'.proposal, #app .card', run: () => go('review'),
      text:'Asked for suggestions, Mind Map proposes objects and links, each with its passage and basis. Nothing enters the map until you accept it.' },
    DEMO ? { title:'Try it with your own document', target:'#mapCanvas', run: mapSel(null),
      text:'That\'s the tour. Now see it work on something you read: start your own map, add a note, an article, an AI chat or a PDF, and watch what it becomes. The example map stays here — switch back any time from the bar at the top.',
      action: { label:'Start my own map', fn: () => demoSwitch('own', 'capture') } }
    : { title:'That\'s the tour', target:'#mapCanvas', run: mapSel(null),
      text:'Tap anything on the map to start. You can take this tour again from Home.' },
  ];
  return steps.filter(Boolean);
}
function startTour(){ closeModal(); tourState = { steps: tourSteps(), i: 0 }; tourShow(); }
function endTour(){
  tourState = null;
  document.querySelectorAll('.tour-hl').forEach(el => el.classList.remove('tour-hl'));
  const t = document.getElementById('tourCard'); if (t) t.remove();
}
function tourShow(){
  if (!tourState) return;
  const st = tourState.steps[tourState.i], n = tourState.steps.length;
  document.querySelectorAll('.tour-hl').forEach(el => el.classList.remove('tour-hl'));
  st.run();
  let card = document.getElementById('tourCard');
  if (!card) { card = document.createElement('div'); card.id = 'tourCard'; card.className = 'tour-card'; card.setAttribute('role', 'dialog'); card.setAttribute('aria-live', 'polite'); document.body.appendChild(card); }
  card.innerHTML = `<div class="tour-count">${tourState.i + 1} of ${n}</div><h3>${st.title}</h3><p>${st.text}</p>
    <div class="tour-btns"><button class="btn small ghost" id="tourClose">Close</button><span>${tourState.i ? '<button class="btn small ghost" id="tourBack">Back</button>' : ''}${st.action ? `<button class="btn small ghost" id="tourNext">${tourState.i === n - 1 ? 'Done' : 'Next'}</button><button class="btn small" id="tourAction">${esc(st.action.label)}</button>` : `<button class="btn small" id="tourNext">${tourState.i === n - 1 ? 'Done' : 'Next'}</button>`}</span></div>`;
  document.getElementById('tourClose').addEventListener('click', endTour);
  const back = document.getElementById('tourBack'); if (back) back.addEventListener('click', () => { tourState.i--; tourShow(); });
  document.getElementById('tourNext').addEventListener('click', () => { if (tourState.i === n - 1) endTour(); else { tourState.i++; tourShow(); } });
  const act = document.getElementById('tourAction'); if (act) act.addEventListener('click', () => { endTour(); st.action.fn(); });
  setTimeout(() => tourPlace(st), 30);
}
function tourPlace(st){
  const card = document.getElementById('tourCard'); if (!card || !tourState) return;
  const target = st.target.split(',').map(sel => document.querySelector(sel.trim())).find(Boolean);
  card.classList.remove('sheet', 'sheet-top'); card.style.left = card.style.top = '';
  const vw = window.innerWidth, vh = window.innerHeight;
  if (!target || vw < 760) {
    // Phones: the map's inspector is a bottom sheet, so when the step is about the inspector the
    // tour card moves to the top of the screen and the inspector is scrolled into view below it.
    const aboutPanel = target && target.id === 'mapPanel';
    if (target) { target.classList.add('tour-hl'); target.scrollIntoView({ block: aboutPanel ? 'end' : 'center', behavior: 'smooth' }); }
    card.classList.add('sheet'); if (aboutPanel) card.classList.add('sheet-top'); return;
  }
  target.classList.add('tour-hl');
  let r = target.getBoundingClientRect();
  if (r.top < 70 || r.bottom > vh) { target.scrollIntoView({ block: 'center' }); r = target.getBoundingClientRect(); }
  const cw = card.offsetWidth || 360, ch = card.offsetHeight || 200, gap = 14;
  if (r.width > vw * 0.45) {                     // a big target (the map): sit inside its lower-left corner
    card.style.left = Math.max(12, r.left + 16) + 'px'; card.style.top = Math.max(70, Math.min(vh - ch - 12, r.bottom - ch - 16)) + 'px'; return;
  }
  const spots = [
    [r.left - cw - gap, Math.min(Math.max(r.top, 80), vh - ch - 12)],
    [r.right + gap, Math.min(Math.max(r.top, 80), vh - ch - 12)],
    [Math.min(Math.max(r.left, 12), vw - cw - 12), r.bottom + gap],
    [Math.min(Math.max(r.left, 12), vw - cw - 12), r.top - ch - gap],
  ];
  const fit = spots.find(([x, y]) => x >= 8 && y >= 60 && x + cw <= vw - 8 && y + ch <= vh - 8);
  if (!fit) { card.classList.add('sheet'); return; }
  card.style.left = fit[0] + 'px'; card.style.top = fit[1] + 'px';
}

/* Boot: with IndexedDB the data loads asynchronously, so nothing renders until it is in. */
function boot(){
  if (DEMO) LS_KEY = demoWs() === 'own' ? DEMO_OWN_KEY : DEMO_SAMPLE_KEY;
  state = load();
  if (DEMO) { demoBanner(); view = state.objects.length || demoWs() === 'sample' ? 'graph' : 'capture'; mapView.mode = 'map'; syncTabs(); }
  save(); render();
  if (store.migrated) toast('Your data has moved to this browser\'s larger storage');
  if (store.seedReplaced) toast('The example map has been updated since your last visit');
  if (DEMO) demoWelcome();
}

/* ---------- Demo: two workspaces, welcome, banner ---------- */
function demoSwitch(ws, then){
  if (!DEMO) return;
  if (tourState) endTour();
  closeModal();
  if (state) bigSet(LS_KEY, JSON.stringify(state));        // keep the map being left
  try { localStorage.setItem('mindmap.observatory.ws', ws); } catch(e){}
  LS_KEY = ws === 'own' ? DEMO_OWN_KEY : DEMO_SAMPLE_KEY;
  state = load();
  Object.assign(mapView, { sourceFilter:'', docFocus:'', sel:null, hidden:{}, fitted:false, mode:'map' });
  save(); demoBannerState();
  go(then || (state.objects.length || ws === 'sample' ? 'graph' : 'capture'));
}
function demoStartTour(){ if (demoWs() !== 'sample') demoSwitch('sample', 'graph'); startTour(); }
function demoBanner(){
  if (document.getElementById('demoBanner')) return;
  const b = document.createElement('div'); b.id = 'demoBanner'; b.className = 'demo-banner';
  b.innerHTML = `<span>Mind Map runs in your browser. ${DEMO_AI ? 'Nothing is sent anywhere unless you ask for AI suggestions.' : 'Nothing is sent to a server.'}</span>
    <span class="demo-actions"><span class="seg ws-seg" role="tablist" aria-label="Which map"><button type="button" data-ws="own">My map</button><button type="button" data-ws="sample">Example map</button></span><button class="btn small ghost" id="demoTourBtn" type="button">Tour</button><button class="btn small" id="resetDemoBtn" type="button">Reset</button></span>`;
  const tabs = document.getElementById('tabs'); tabs.parentNode.insertBefore(b, tabs);
  b.querySelectorAll('[data-ws]').forEach(x => x.addEventListener('click', () => { if (x.dataset.ws !== demoWs()) demoSwitch(x.dataset.ws); }));
  document.getElementById('demoTourBtn').addEventListener('click', demoStartTour);
  // An in-page dialog rather than confirm(): some embedded viewers block browser dialogs.
  document.getElementById('resetDemoBtn').addEventListener('click', () => {
    const own = demoWs() === 'own';
    modalHTML(own ? `<h3 style="margin-top:0">Clear your map?</h3><p>This removes everything you added to <b>My map</b> in this browser, and it cannot be undone. The example map is not affected.</p>
      ${state.objects.length || state.sources.length ? '<p class="small">To keep a copy, download a backup first — you can restore it later from Home.</p>' : ''}
      <div class="row"><button class="btn" id="resetYes">Clear my map</button>${state.objects.length || state.sources.length ? '<button class="btn ghost" id="resetBackup">Download a backup first</button>' : ''}<button class="btn ghost" id="resetNo">Cancel</button></div>`
      : `<h3 style="margin-top:0">Reset the example map?</h3><p>This restores the original example map. Changes you made to it will be lost. Your own map is not affected.</p>
      <div class="row"><button class="btn" id="resetYes">Reset the example map</button><button class="btn ghost" id="resetNo">Cancel</button></div>`);
    document.getElementById('resetNo').addEventListener('click', closeModal);
    const rb = document.getElementById('resetBackup'); if (rb) rb.addEventListener('click', () => { exportJSON(); rb.disabled = true; rb.textContent = 'Backup downloaded'; });
    document.getElementById('resetYes').addEventListener('click', async () => {
      await storageClearKey(own ? DEMO_OWN_KEY : DEMO_SAMPLE_KEY);
      state = null; demoSwitch(own ? 'own' : 'sample');
      toast(own ? 'Your map is empty again' : 'The example map has been reset');
    });
  });
  demoBannerState();
}
function demoBannerState(){ document.querySelectorAll('#demoBanner [data-ws]').forEach(x => x.classList.toggle('on', x.dataset.ws === demoWs())); }
function demoWelcome(){
  let seen = false; try { seen = !!localStorage.getItem('mindmap.observatory.welcomed'); } catch(e){}
  if (seen) return;
  modalHTML(`<h2 style="margin-top:0">Mind Map</h2>
    <p>Reading something once leaves you with surface-level knowledge — and what you do learn ends up scattered across chats, notes and documents.</p>
    <p>Mind Map turns what you read into a map you can work on: each idea becomes an object you can open, branch from and connect, with every piece traced to its source — and a place to write <b>your own understanding</b>, kept separate from what the sources say.</p>
    <div class="welcome-choices">
      <div><button class="btn" id="wOwn">Start your own map</button><p class="muted small">Add a note, an article, an AI chat or a PDF — or a sample article — and see what it becomes.</p></div>
      <div><button class="btn ghost" id="wSample">Explore an example map</button><p class="muted small">A researcher's finished map of science, medicine, law and sustainability policy, with a 2-minute tour.</p></div>
    </div>
    ${demoVideoUrl() ? '<p class="small"><a href="#" id="wVideo">Or watch a 90-second video of how it works</a></p>' : ''}`);
  const done = () => { try { localStorage.setItem('mindmap.observatory.welcomed', '1'); } catch(e){} closeModal(); };
  document.getElementById('wOwn').addEventListener('click', () => { done(); demoSwitch('own', 'capture'); });
  document.getElementById('wSample').addEventListener('click', () => { done(); demoSwitch('sample', 'graph'); startTour(); });
  const v = document.getElementById('wVideo'); if (v) v.addEventListener('click', e => { e.preventDefault(); done(); demoPlayVideo(); });
}
function demoVideoUrl(){ return DEMO && typeof window !== 'undefined' && window.DEMO_VIDEO ? String(window.DEMO_VIDEO) : ''; }
function demoPlayVideo(){
  const u = demoVideoUrl(); if (!u) return;
  modalHTML(`<h3 style="margin-top:0">How Mind Map works</h3><video src="${esc(u)}" controls autoplay playsinline style="width:100%;border-radius:8px;background:#000"></video>
    <div class="row" style="margin-top:10px"><button class="btn small" id="vOwn">Start my own map</button><button class="btn small ghost" id="vClose">Close</button></div>`);
  document.getElementById('vClose').addEventListener('click', closeModal);
  document.getElementById('vOwn').addEventListener('click', () => demoSwitch('own', 'capture'));
}

/* ---------- Demo: sample articles ---------- */
function demoArticles(){ return DEMO && typeof window !== 'undefined' && Array.isArray(window.DEMO_ARTICLES) ? window.DEMO_ARTICLES : []; }
function demoFillArticle(i){
  const a = demoArticles()[i]; if (!a) return;
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  set('capTitle', a.title); set('capText', a.text); set('capPlatform', a.platform || 'Article / book'); if (a.date) set('capDate', a.date);
  const fs = document.getElementById('capFileStatus'); if (fs) { fs.hidden = false; fs.textContent = 'Sample article filled in. Press “Save source”.'; }
  const btn = document.getElementById('capSave'); if (btn) btn.scrollIntoView({ block: 'center', behavior: 'smooth' });
}
function demoUseArticle(i){ go('capture'); setTimeout(() => demoFillArticle(i), 0); }

/* ---------- Demo: AI suggestions through the relay ----------
   Only with window.DEMO_AI_URL set and the visitor's agreement. The relay adds the
   key and the daily limits; every answer is checked here, in the browser, with the
   same rules the owner's server uses (window.MMValidate, from server/extract.js). */
const DEMO_AI = DEMO && typeof window !== 'undefined' && window.DEMO_AI_URL ? String(window.DEMO_AI_URL).replace(/\/+$/, '') : '';
function demoAiChoice(){ return lsGet('mindmap.observatory.ai'); }        // 'ai' | 'rules' | null
function demoAiAsk(){
  return new Promise(resolve => {
    modalHTML(`<h3 style="margin-top:0">Suggestions for this document</h3>
      <p>Mind Map can ask an AI (Anthropic's Claude) to read your document and suggest objects, claims and links — or use free rule-based suggestions that run in your browser.</p>
      <p class="small"><b>With AI, your document is sent to Anthropic</b> through Mind Map's relay. Anthropic does not use it to train its models. Please don't send anything private or confidential. Every suggestion is checked against your document here, and nothing goes on your map until you accept it.</p>
      <p class="muted small">To keep Mind Map free and fair, everyone has a few AI runs a day. A one-way code made from your network address is used to count them and deleted within two days.</p>
      <label class="small" style="display:block;margin:10px 0"><input type="checkbox" id="aiOk" style="width:auto"> I understand my document will be sent to Anthropic</label>
      <div class="row"><button class="btn" id="aiYes" disabled>Use AI</button><button class="btn ghost" id="aiNo">Use free rules instead</button></div>`);
    const ok = document.getElementById('aiOk'), yes = document.getElementById('aiYes');
    ok.addEventListener('change', () => { yes.disabled = !ok.checked; });
    yes.addEventListener('click', () => { try { localStorage.setItem('mindmap.observatory.ai', 'ai'); } catch(e){} closeModal(); resolve(true); });
    document.getElementById('aiNo').addEventListener('click', () => { closeModal(); resolve(false); });
  });
}
const fallbackErr = msg => Object.assign(new Error(msg), { fallback: true });
async function demoSuggestFor(source){
  const V = typeof window !== 'undefined' && window.MMValidate;
  if (!DEMO_AI || !V) throw fallbackErr('AI suggestions are not switched on here yet.');
  if (demoAiChoice() !== 'ai' && !(await demoAiAsk())) throw fallbackErr('Using the free rules.');
  const existing = [];
  state.objects.forEach(o => { if (!['claim','question'].includes(o.type)) existing.push(o.name, ...(o.aliases || [])); });
  const parts = V.chunks(source.raw_text);
  const run = uid('run');
  const merged = { objects: [], claims: [], questions: [], relationships: [], dropped: [] };
  let tokensIn = 0, tokensOut = 0, usd = 0, model = '';
  for (let i = 0; i < parts.length; i++) {
    const known = existing.concat(merged.objects.map(o => o.name));
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 240000);
    let res, out = null;
    try {
      res = await fetch(DEMO_AI + '/suggest', { method:'POST', headers:{ 'content-type':'application/json' }, signal: ctl.signal,
        body: JSON.stringify({ run, part: i + 1, parts: parts.length, title: (source.title || '') + (parts.length > 1 ? ' (part ' + (i + 1) + ' of ' + parts.length + ')' : ''), platform: source.platform || '', raw_text: parts[i], existing: known.slice(0, 2000) }) });
      try { out = await res.json(); } catch (e) { out = null; }
    } catch (e) { throw fallbackErr(e.name === 'AbortError' ? 'The AI took too long to answer.' : 'The AI relay could not be reached.'); }
    finally { clearTimeout(timer); }
    if (!res.ok || !out || !out.result) {
      const code = out && out.code;
      throw fallbackErr(code === 'limit' ? 'You have used today\'s AI runs.'
        : code === 'limit_all' ? 'Today\'s AI runs for everyone are used up.'
        : code === 'budget' ? 'This month\'s AI budget is used up.'
        : 'AI suggestions are not available right now.');
    }
    model = out.model || model;
    tokensIn += out.tokens_in || 0; tokensOut += out.tokens_out || 0;
    usd += ((out.tokens_in || 0) * (out.price_in || 0) + (out.tokens_out || 0) * (out.price_out || 0)) / 1e6;
    const v = V.validate(out.result, source.raw_text, known);
    const have = new Set(merged.objects.map(o => V.norm(o.name)));
    v.objects.forEach(o => { if (!have.has(V.norm(o.name))) { merged.objects.push(o); have.add(V.norm(o.name)); } });
    merged.claims.push(...v.claims); merged.questions.push(...v.questions); merged.relationships.push(...v.relationships); merged.dropped.push(...v.dropped);
  }
  const props = suggestionsToProposals(source, Object.assign({}, merged, { provider:'anthropic', model }));
  supersedePending(source.id);
  state.proposals.push(...props);
  source.suggestion_runs = (source.suggestion_runs || []).concat([{ at: now(), by:'ai', provider:'anthropic', provider_label:'Anthropic', model,
    tokens_in: tokensIn, tokens_out: tokensOut, cost_usd: Math.round(usd * 1e6) / 1e6, proposals: props.length, dropped: merged.dropped }]);
  touch(source); save();
  return { proposals: props.length, dropped: merged.dropped.length, cost: usd, label: 'Anthropic · ' + model };
}
if (idbAvailable()) storageInitIdb().then(boot); else { storageInitLocal(); boot(); }
