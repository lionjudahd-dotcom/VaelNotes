// ================= NOTES =================
// Notes live in the page's shared database (collection "notes"), one document per note:
// { title, folder, body (Markdown with [[wiki links]]), createdAt, updatedAt, trashed? }.
// Older versions of a note are kept under notes/<id>/history.
const GROUPS = [
  { id: 'canon', name: 'Canon', desc: 'The source of truth, the index and the decisions log.', folders: ['Current Canon', 'Start Here'] },
  { id: 'design', name: 'Game design', desc: 'Progression, memories, death, co-op, races and rest.', folders: ['Game Design'] },
  { id: 'combat', name: 'Combat', desc: 'Movement, wallrun, melee, blocking and parrying.', folders: ['Combat & Movement'] },
  { id: 'magic', name: 'Magic', desc: 'Magic in the world, the six schools, the spell loadout, fusion and status effects.', folders: ['Magic System'] },
  { id: 'world', name: 'World', desc: 'The island, rifts, Rift Roads, NPCs and factions, enemies and lore.', folders: ['World', 'Enemies', 'Story & Lore'] },
  { id: 'items', name: 'Items', desc: 'Inventory, crafting, durability and repair.', folders: ['Items Gear Inventory'] },
  { id: 'other', name: 'Plans & archive', desc: 'What is being built first, devlog scripts and archived ideas. Not canon.', folders: ['Vertical Slice', 'Judev (Youtube) Scripts', 'Archive'] }
];
const PIN = ['Current Canon', 'Canon Review', 'Vael Awakening - Master Index', 'Magic in the World', 'Magic Schools Overview'];
const NEW_BODY = 'Status: Draft\n\n';
let rawNotes = [], NOTES = [], byId = new Map(), byTitle = new Map();
let group = store.get('vael.noteGroup') || 'canon', stack = [], current = null, shownSig = '';
let notesCol = null, notesLoaded = false, notesReadOnly = false;
let pendingOpen = /^#n-/.test(location.hash) ? location.hash.slice(3) : null;

const slugify = t => String(t).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const fmtDate = iso => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); };
const fmtDateTime = iso => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
const liveNotes = () => NOTES.filter(n => !n.trashed);
const whoEdited = n => { const w = n.by && window.vaelName ? window.vaelName(n.by) : ''; return w ? ' by ' + w : ''; };
const sigOf = n => n.title + '\u0000' + n.folder + '\u0000' + n.body + '\u0000' + n.trashed;
function setHash(h){ try { if (location.hash !== '#' + h) history.replaceState(null, '', '#' + h); } catch {} }

function statusOf(body){
  const m = /^Status:\s*(.+)$/m.exec(body); const s = m ? m[1].trim() : '';
  if (/archiv/i.test(s)) return { cls: 'archived', label: 'Archived', full: s };
  if (/future/i.test(s)) return { cls: 'future', label: 'Future scope', full: s };
  if (/draft/i.test(s)) return { cls: 'future', label: 'Draft', full: s };
  if (/canon/i.test(s)) return { cls: 'canon', label: 'Canon', full: s };
  return { cls: '', label: s ? 'Note' : '', full: s };
}
const groupOfFolder = f => GROUPS.find(g => g.folders.some(x => f === x || String(f).startsWith(x + '/'))) || GROUPS[GROUPS.length - 1];
const groupOf = n => groupOfFolder(n.folder);
function plain(md){ return String(md).replace(/^#.*$/gm, '').replace(/^Status:.*$/m, '').replace(/\[\[([^\]|]+)\|?([^\]]*)\]\]/g, (_, a, b) => b || a).replace(/[*_`>#|-]+/g, ' ').replace(/\s+/g, ' ').trim(); }
// Every [[target]] in a note, without alias or #heading.
function linksIn(body){
  const out = [], re = /\[\[([^\]\n]+)\]\]/g; let m;
  while ((m = re.exec(body))){ const t = m[1].split(/\\?\|/)[0].split('#')[0].trim(); if (t) out.push(t); }
  return out;
}
function setNotes(raw){
  rawNotes = raw;
  NOTES = raw.filter(n => n && typeof n.title === 'string' && n.title.trim()).map(n => {
    const body = String(n.body || ''), p = plain(body);
    return { id: n.id, title: n.title.trim(), folder: String(n.folder || ''), body, createdAt: String(n.createdAt || ''), updatedAt: String(n.updatedAt || ''), by: String(n.updatedBy || ''), trashed: !!n.trashed, visibleTo: Array.isArray(n.visibleTo) ? n.visibleTo : null,
      status: statusOf(body), plain: p, lower: (p + ' ' + n.title).toLowerCase(), summary: p.slice(0, 160), out: [...new Set(linksIn(body).map(s => s.toLowerCase()))] };
  });
  byId = new Map(NOTES.map(n => [n.id, n]));
  byTitle = new Map(liveNotes().map(n => [n.title.toLowerCase(), n]));
}
// Show our own write straight away, without waiting for the store to echo it.
function applyLocal(doc){ const i = rawNotes.findIndex(n => n.id === doc.id); const next = rawNotes.slice(); if (i >= 0) next[i] = { ...rawNotes[i], ...doc }; else next.push(doc); setNotes(next); }
function refreshLists(){
  noteTabs(); drawNoteList(); drawNoteStrip();
  const n = liveNotes().length;
  $('notesStamp').textContent = !notesLoaded ? '' : notesReadOnly ? `${n} notes. You can read these notes but not change them.` : `${n} notes. Changes save for everyone who can open this page.`;
  $('newNoteBtn').hidden = !notesLoaded || notesReadOnly || !notesCol;
  graphChanged(); chatLinksChanged();
}

// ---------- links to NPCs ----------
// [[Name]] links an NPC by name. An NPC without a name is linked by its job, [[Innkeeper]], and when several NPCs
// share a name or a job the place goes in brackets: [[Guard (Port Town)]]. A note with the same title always wins.
// The roster code keeps this index up to date (setNpcIndex).
const NPCX = { list: [], byKey: new Map(), byId: new Map(), label: new Map(), out: new Map() };
const npcName = r => String(r.name || '').trim(), npcRole = r => String(r.role || '').trim(), npcPlace = r => String(r.place || '').trim();
const NPC_LINK_SKIP = new Set(['name', 'role', 'place', 'home', 'job', 'faction', 'race', 'age', 'gender', 'tier', 'status', 'src', 'createdAt', 'updatedAt']);
// All the free text on an NPC sheet, where [[links]] can be written.
const npcText = r => Object.entries(r).filter(([k, v]) => typeof v === 'string' && !NPC_LINK_SKIP.has(k)).map(([, v]) => v).join('\n');
function npcIndex(list){
  const names = new Map(), roles = new Map(), bump = (m, k) => { if (k) m.set(k.toLowerCase(), (m.get(k.toLowerCase()) || 0) + 1); };
  for (const r of list){ bump(names, npcName(r)); bump(roles, npcRole(r)); }
  const byKey = new Map(), label = new Map(), put = (k, r) => { k = k.toLowerCase(); if (k && !byKey.has(k)) byKey.set(k, r); };
  for (const r of list){
    const nm = npcName(r), ro = npcRole(r), pl = npcPlace(r);
    if (nm && names.get(nm.toLowerCase()) === 1 && !roles.has(nm.toLowerCase())){ put(nm, r); label.set(r.id, nm); }
    if (ro && roles.get(ro.toLowerCase()) === 1 && !names.has(ro.toLowerCase())){ put(ro, r); if (!label.has(r.id)) label.set(r.id, ro); }
    if (pl){ if (nm){ put(`${nm} (${pl})`, r); if (!label.has(r.id)) label.set(r.id, `${nm} (${pl})`); } if (ro){ put(`${ro} (${pl})`, r); if (!label.has(r.id)) label.set(r.id, `${ro} (${pl})`); } }
    if (!label.has(r.id)) label.set(r.id, nm || ro);
  }
  return { byKey, label };
}
function setNpcIndex(list){
  const { byKey, label } = npcIndex(list);
  NPCX.list = list; NPCX.byKey = byKey; NPCX.label = label; NPCX.byId = new Map(list.map(r => [r.id, r]));
  NPCX.out = new Map(list.map(r => [r.id, [...new Set(linksIn(npcText(r)).map(s => s.toLowerCase()))]]));
}
const npcLinkName = r => NPCX.label.get(r.id) || npcName(r) || npcRole(r) || 'Unnamed NPC';
// Shown on chips, tabs and the graph: the name, or for an unnamed NPC the link name ("Guard (Port Town)" when there are several).
const npcShown = r => npcName(r) || npcLinkName(r);
// What a [[link]] points at: { note } or { npc }, or null when nothing has that name yet.
function resolveLink(t){
  const k = String(t).trim().toLowerCase(), n = byTitle.get(k);
  if (n) return { note: n };
  const r = NPCX.byKey.get(k);
  return r ? { npc: r } : null;
}
// The link names that point at an NPC (its name, its job, "job (place)").
const npcKeysOf = id => [...NPCX.byKey.entries()].filter(([, r]) => r.id === id).map(([k]) => k);

// ---------- list ----------
function noteTabs(){
  const live = liveNotes(), trash = NOTES.length - live.length;
  if ((group === 'trash' && !trash) || group === 'graph') group = 'canon';
  const btn = (id, name, n) => `<button type="button" role="tab" data-g="${id}" aria-selected="${id === group}">${name}${n === '' ? '' : `<span class="n">${n}</span>`}</button>`;
  $('noteTabs').innerHTML = btn('recent', 'Recent', '') + GROUPS.map(g => btn(g.id, g.name, live.filter(n => groupOf(n) === g).length)).join('') + (trash ? btn('trash', 'Trash', trash) : '');
}
$('noteTabs').addEventListener('click', e => { const b = e.target.closest('button[data-g]'); if (!b) return; group = b.dataset.g; store.set('vael.noteGroup', group); $('noteSearch').value = ''; noteTabs(); drawNoteList(); markCurrentRow(); $('notesPane').scrollTop = 0; });

function rowFor(n, snippet){
  const st = n.status;
  return `<button type="button" class="row" data-nid="${esc(n.id)}"><span class="t">${n.visibleTo ? LOCK : ''}${esc(n.title)}</span><span class="r">${st.label ? `<span class="pill ${st.cls}">${esc(st.label)}</span>` : ''}<span class="chev" aria-hidden="true">›</span></span><span class="s">${snippet ?? esc(n.summary)}</span></button>`;
}
function drawNoteList(){
  const empty = t => `<div class="row"><span class="t muted">${t}</span></div>`;
  if (!notesLoaded){ $('noteList').innerHTML = empty('Loading notes…'); return; }
  const q = $('noteSearch').value.trim().toLowerCase(), live = liveNotes();
  if (q){
    const hits = live.map(n => ({ n, i: n.lower.indexOf(q), t: n.title.toLowerCase().includes(q) })).filter(h => h.t || h.i >= 0).sort((a, b) => (b.t - a.t) || a.n.title.localeCompare(b.n.title));
    $('groupDesc').textContent = `${hits.length} note${hits.length === 1 ? '' : 's'} mention “${$('noteSearch').value.trim()}”.`;
    $('noteList').innerHTML = hits.map(({ n, i }) => {
      let snip = esc(n.summary);
      if (i >= 0 && i < n.plain.length){ const a = Math.max(0, i - 50), raw = n.plain.slice(a, i + q.length + 80), j = raw.toLowerCase().indexOf(q); if (j >= 0) snip = (a ? '…' : '') + esc(raw.slice(0, j)) + '<mark>' + esc(raw.slice(j, j + q.length)) + '</mark>' + esc(raw.slice(j + q.length)) + '…'; }
      return rowFor(n, snip);
    }).join('') || empty('No notes match.');
    return;
  }
  if (group === 'recent'){
    $('groupDesc').textContent = 'The 15 most recently changed notes.';
    $('noteList').innerHTML = live.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 15).map(n => rowFor(n, esc(fmtDate(n.updatedAt) + whoEdited(n)) + ' · ' + esc(n.summary))).join('') || empty('No notes yet.');
    return;
  }
  if (group === 'trash'){
    $('groupDesc').textContent = 'Notes moved to the trash. Open one to restore it or delete it for good.';
    $('noteList').innerHTML = NOTES.filter(n => n.trashed).map(n => rowFor(n)).join('');
    return;
  }
  const g = GROUPS.find(x => x.id === group) || GROUPS[0];
  $('groupDesc').textContent = g.desc;
  const list = live.filter(n => groupOf(n) === g).sort((a, b) => {
    const pa = PIN.indexOf(a.title), pb = PIN.indexOf(b.title);
    return (pa < 0 ? 99 : pa) - (pb < 0 ? 99 : pb) || g.folders.indexOf(a.folder.split('/')[0]) - g.folders.indexOf(b.folder.split('/')[0]) || a.title.localeCompare(b.title);
  });
  $('noteList').innerHTML = list.map(n => rowFor(n)).join('') || empty(notesReadOnly ? 'No notes here yet.' : 'No notes here yet. Tap New note to write the first one.');
}
$('noteSearch').addEventListener('input', () => { drawNoteList(); markCurrentRow(); });
$('noteList').addEventListener('click', e => { const b = e.target.closest('[data-nid]'); if (!b) return; if (nEdit && nEdit.id === b.dataset.nid) return; parkNoteEdit(); stack = []; openNote(b.dataset.nid, true); });

// ---------- reading ----------
// Wiki links become ordinary Markdown links with a private #wl: target, so the Markdown
// renderer can treat everything else in a note as untrusted text.
function wikiToMd(md){
  return md.replace(/\[\[([^\]\n]+)\]\]/g, (_, inner) => {
    const parts = inner.split(/\\?\|/), target = parts[0].trim(), name = target.split('#')[0].trim();
    if (!name) return _;
    const label = (parts[1] || target).trim().replace(/([\[\]\\])/g, '\\$1');
    return `[${label}](#wl:${encodeURIComponent(name).replace(/\(/g, '%28').replace(/\)/g, '%29')})`;
  });
}
if (window.marked) window.marked.use({ renderer: {
  html(h){ return esc(h); },
  image(href, title, text){ return esc(text || ''); },
  // A ```zurivel block in a note becomes a live Zurivel translator (mounted by mountZurivel).
  code(code, lang){ return String(lang || '').trim().toLowerCase() === 'zurivel' ? '<div class="zc" data-zc></div>' : false; },
  link(href, title, text){
    href = String(href || '');
    if (href.startsWith('#wl:')){
      let name = ''; try { name = decodeURIComponent(href.slice(4)); } catch {}
      const o = resolveLink(name);
      return o && o.note ? `<a class="wl" data-wl="${esc(name)}" href="#notes">${text}</a>`
        : o && o.npc ? `<a class="wl npc" data-npc="${esc(o.npc.id)}" href="#npcs" title="NPC: ${esc(npcShown(o.npc))}">${text}</a>`
        : `<a class="wl wl-missing" data-wl="${esc(name)}" href="#notes" title="No note or NPC with this name yet">${text}</a>`;
    }
    return /^(https?:|mailto:)/i.test(href) ? `<a href="${esc(href)}" target="_blank" rel="noopener">${text}</a>` : text;
  }
} });
function renderMd(md){ return window.marked ? window.marked.parse(wikiToMd(md), { gfm: true, breaks: false }) : `<pre style="white-space:pre-wrap">${esc(md)}</pre>`; }

// ---------- Zurivel translator ----------
// A ```zurivel block becomes an English <-> Zurivel translator. Its words come from the "Zurivel Dictionary" note
// (every table with Zurivel and English columns), so a row added there is known at once. The grammar below follows
// the "Zurivel Grammar" note: subject-verb-object, describing words after the noun, numbers and belonging words
// before it, endings for plural (-ar/-r), "the" (-en), belonging (-s), past (-ak), future (-ul), command (-a), more (-ir).
const Z_VOW = 'aæeioøuy';
const Z_DI = { ae: 'æ', ch: 'č', dh: 'ð', ng: 'ŋ', oe: 'ø', sh: 'š', th: 'þ', zh: 'ž' };
const Z_KEYS = [['æ', 'ae', 'a in cat'], ['č', 'ch', 'ch in chat'], ['ð', 'dh', 'th in this'], ['ŋ', 'ng', 'ng in sing'], ['ø', 'oe', 'ur in fur'], ['š', 'sh', 'sh in ship'], ['þ', 'th', 'th in thin'], ['ž', 'zh', 's in measure']];
const Z_ONSET = new Set(['br', 'dr', 'gr', 'kr', 'pr', 'tr', 'fr', 'bl', 'gl', 'kl', 'pl', 'fl']);
const Z_END = { ar: 'plural', r: 'plural', en: 'the', s: 'belonging', ak: 'past', ul: 'future', a: 'command', ir: 'more' };
const zUpper = c => c !== c.toLowerCase();
const zCap = s => s ? s[0].toUpperCase() + s.slice(1) : s;
// Keyboard -> Zurivel letters (krong -> kroŋ). An apostrophe keeps a pair apart (n'g).
function zType(src){
  let out = '';
  for (let i = 0; i < src.length;){
    const c = src[i];
    if ((c === "'" || c === '’') && i > 0 && i < src.length - 1 && Z_DI[(src[i - 1] + src[i + 1]).toLowerCase()]){ i++; continue; }
    const two = src.substr(i, 2).toLowerCase();
    if (two.length === 2 && Z_DI[two]){ out += zUpper(c) ? Z_DI[two].toUpperCase() : Z_DI[two]; i += 2; continue; }
    out += c; i++;
  }
  return out;
}
// Syllables, for "say it": a doubled vowel is one long vowel; two different vowels are two syllables; one consonant
// between vowels starts the next syllable; two do too if they are a legal start (br, kl...), otherwise they split.
function zSyl(w){
  const s = [...w], low = w.toLowerCase(), nuc = [];
  for (let i = 0; i < low.length; i++) if (Z_VOW.includes(low[i])){ const j = low[i + 1] === low[i] ? i + 1 : i; nuc.push([i, j]); i = j; }
  if (nuc.length < 2) return [w];
  const cuts = [];
  for (let k = 0; k + 1 < nuc.length; k++){
    const a = nuc[k][1] + 1, b = nuc[k + 1][0], run = low.slice(a, b);
    cuts.push(run.length <= 1 ? a : run.length === 2 ? (Z_ONSET.has(run) ? a : a + 1) : b - (Z_ONSET.has(run.slice(-2)) ? 2 : 1));
  }
  const out = []; let p = 0; for (const c of cuts){ out.push(s.slice(p, c).join('')); p = c; } out.push(s.slice(p).join(''));
  return out;
}
const zSay = w => zSyl(w).map((x, i) => i ? x.toLowerCase() : x.toUpperCase()).join('-');
// Say it in English spelling, following the sounds in the Zurivel Alphabet note: the stressed first syllable in
// capitals (KROHNG-hahth). A doubled vowel is held long (šaar: SHAAHR).
const Z_SAYV = { a: 'ah', æ: 'a', e: 'eh', i: 'ee', o: 'oh', ø: 'ur', u: 'oo', y: 'uh' };
const Z_SAYL = { a: 'aah', æ: 'aa', e: 'ehh', i: 'eee', o: 'ohh', ø: 'urr', u: 'ooo', y: 'uhh' };
const Z_SAYC = { č: 'ch', ð: 'dh', ŋ: 'ng', š: 'sh', þ: 'th', ž: 'zh' };
function zPron(w){
  if (!/[aæeioøuy]/i.test(w)) return w;
  return zSyl(w).map((syl, n) => {
    const s = syl.toLowerCase(); let o = '';
    for (let i = 0; i < s.length; i++){
      const c = s[i];
      if (Z_SAYV[c]){ if (s[i + 1] === c){ o += Z_SAYL[c]; i++; } else o += Z_SAYV[c]; }
      else o += Z_SAYC[c] || c;
    }
    return n ? o : o.toUpperCase();
  }).join('-');
}
const zPronLine = text => (text.match(/[A-Za-zÀ-ɏ']+|[.,!?;:]/g) || []).reduce((s, t) => /^[.,!?;:]$/.test(t) ? s + t : s + (s ? ' ' : '') + zPron(t), '');
function zAdd(root, end){
  if (end === 'ar' && Z_VOW.includes(root.slice(-1).toLowerCase())) return root + 'r';
  return root + end;
}

// The dictionary, read from the note and kept until the note changes.
let zDictCache = { sig: null, d: null };
function zDict(){
  const n = byTitle.get('zurivel dictionary'), sig = n ? n.updatedAt + '|' + n.body.length : '';
  if (zDictCache.sig === sig) return zDictCache.d;
  const d = { n: 0, en: new Map(), z: new Map(), note: !!n };
  if (n){
    let cols = null;
    for (const line of n.body.split('\n')){
      const t = line.trim();
      if (!t.startsWith('|')){ cols = null; continue; }
      const cells = t.replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
      if (!cols){ const h = cells.map(c => c.toLowerCase()); if (h.includes('zurivel') && h.includes('english')) cols = { z: h.indexOf('zurivel'), en: h.indexOf('english'), type: h.indexOf('type'), built: h.indexOf('built from') }; continue; }
      if (cells.every(c => /^:?-+:?$/.test(c))) continue;
      const z = cells[cols.z] || '', en = cells[cols.en] || '';
      if (!z || !en) continue;
      const type = cols.type >= 0 ? String(cells[cols.type] || '').toLowerCase() : '';
      const senses = en.replace(/\([^)]*\)/g, '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
      const e = { z, zl: z.toLowerCase(), senses, gloss: senses[0] || en, type, built: cols.built >= 0 ? cells[cols.built] || '' : '' };
      d.n++;
      if (!['name', 'prefix', 'suffix'].includes(type)) for (const s of senses){ if (!d.en.has(s)) d.en.set(s, []); d.en.get(s).push(e); }
      if (!['prefix', 'suffix', 'phrase'].includes(type)){ if (!d.z.has(e.zl)) d.z.set(e.zl, []); d.z.get(e.zl).push(e); }
    }
  }
  zDictCache = { sig, d };
  return d;
}

// ---------- Numbers ----------
// The dictionary only lists 1 to 10, 100 and 1000 (rows of type num with the digits in English). Every other number
// is built from them by the Counting rules in the Zurivel Grammar note, with no upper limit: big numbers count in
// thousands, and a þus after a count multiplies it (dæþus = 2000, dædek þus = 20,000, þus þus = a million). A row for any other number
// (say 12) is used instead of the built form, and a row for a power of 1000 (say 1000000) becomes a new counting word.
const EN_N1 = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const EN_N10 = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const EN_SCALE = [[1e15, 'quadrillion'], [1e12, 'trillion'], [1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']];
const EN_SCALEW = new Map(EN_SCALE.map(([v, w]) => [w, v]));
function enNumName(n){
  if (n > Number.MAX_SAFE_INTEGER) return n.toLocaleString('en-US');
  const p = [];
  for (const [v, w] of EN_SCALE) if (n >= v){ p.push(enNumName(Math.floor(n / v)) + ' ' + w); n %= v; }
  const h = Math.floor(n / 100), r = n % 100;
  if (h) p.push(EN_N1[h] + ' hundred');
  if (r) p.push(r < 20 ? EN_N1[r] : EN_N10[Math.floor(r / 10)] + (r % 10 ? '-' + EN_N1[r % 10] : ''));
  return p.join(' ');
}
// Two parts joined with a linking -a- when the join would repeat a consonant or break the consonant rules
// (dek + kuna = dekakuna, pelt + dek = peltadek, but dek + tir = dektir).
const zCons = c => !Z_VOW.includes(c);
function zJoin(a, b){
  const la = a.toLowerCase(), lb = b.toLowerCase();
  let i = la.length; while (i > 0 && zCons(la[i - 1])) i--;
  let j = 0; while (j < lb.length && zCons(lb[j])) j++;
  const run = la.slice(i) + lb.slice(0, j);
  const bad = (j > 0 && la.slice(-1) === lb[0]) || run.length > 3 || (run.length === 3 && !Z_ONSET.has(run.slice(-2)));
  return bad ? a + 'a' + b : a + b;
}
function zNumBase(d){
  if ('nums' in d) return d.nums;
  const v = new Map();
  for (const es of d.en.values()) for (const e of es) if (e.type === 'num') for (const s of e.senses) if (/^\d+$/.test(s) && !v.has(+s)) v.set(+s, e);
  d.nums = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 100].every(n => v.has(n)) ? v : null;
  d.scales = [];        // counting words for powers of 1000 (þus), biggest first
  d.numZ = new Map();   // Zurivel number word -> its value and place (S thousands and up, H hundreds, T tens, X 10-19, U 1-9)
  if (d.nums){
    for (let s = 1000; s <= Number.MAX_SAFE_INTEGER; s *= 1000) if (v.has(s)) d.scales.unshift(s);
    const add = (n, kind, more) => { for (const p of zNumWords(n, d)) if (p.n === n && !d.numZ.has(p.z.toLowerCase())) d.numZ.set(p.z.toLowerCase(), Object.assign({ kind }, more, p)); };
    for (const s of d.scales){ add(s, 'S'); for (let u = 2; u <= 9; u++) add(u * s, 'Q', { q: u, s }); }   // Q: dæþus = 2 × þus
    for (let n = 1; n <= 9; n++){ add(n, 'U'); add(n * 100, 'H'); if (n > 1) add(n * 10, 'T'); }
    for (let n = 10; n <= 19; n++) add(n, 'X');
  }
  return d.nums;
}
// Any whole number as Zurivel words, each with its parts: 123 -> rak · dædek · tir; 2500 -> dæþus · peltrak.
function zNumWords(n, d){
  const v = zNumBase(d); if (!v || !(n >= 1 && n <= Number.MAX_SAFE_INTEGER) || n % 1) return null;
  const w = k => v.get(k).z, g = k => v.get(k).gloss;
  const one = k => ({ z: w(k), n: k, parts: [{ z: w(k), g: g(k) }] });
  const two = (a, b, k) => { const z = zJoin(w(a), w(b)); return { z, n: k, parts: [{ z: w(a), g: g(a) }].concat(z.length > w(a).length + w(b).length ? [{ z: 'a', g: 'link' }] : [], [{ z: w(b), g: g(b) }]) }; };
  if (n >= 1000){
    if (d.scales.includes(n)) return [one(n)];
    const s = d.scales.find(x => x <= n); if (!s) return null;
    const q = Math.floor(n / s), r = n % s;
    // One thousand is just þus, 2-9 thousand is one word like the hundreds (dæþus), and a bigger count goes in
    // front as its own words (dædek tir þus = 23,000). The þus multiplies everything before it.
    const head = q === 1 ? [one(s)] : q <= 9 ? [v.has(q * s) ? one(q * s) : two(q, s, q * s)] : zNumWords(q, d).concat([one(s)]);
    return head.concat(r ? zNumWords(r, d) : []);
  }
  const out = [], h = Math.floor(n / 100), r = n % 100, t = Math.floor(r / 10), u = r % 10;
  if (h) out.push(v.has(h * 100) ? one(h * 100) : two(h, 100, h * 100));
  if (r > 10 && r < 20) out.push(v.has(r) ? one(r) : two(10, u, r));
  else { if (t) out.push(v.has(t * 10) ? one(t * 10) : two(t, 10, t * 10)); if (u) out.push(one(u)); }
  return out;
}
function zNumEntry(d, n){
  const ws = zNumWords(n, d); if (!ws) return null;
  const z = ws.map(x => x.z).join(' '), name = enNumName(n);
  return { z, zl: z.toLowerCase(), senses: [name], gloss: name, type: 'num', built: '', numWords: ws };
}
// Adds up a number read as counts and counting words. A counting word multiplies everything before it that is
// not already bigger, so "dæ þus tir" is 2003 and "þus þus" is a million (English big numbers read the same way).
function numStack(){
  const st = []; let cur = 0;
  return {
    add(x){ cur += x; },
    scale(s){ let gp = cur; cur = 0; while (st.length && st[st.length - 1][1] <= s) gp += st.pop()[0]; st.push([(gp || 1) * s, s]); },
    total(){ return st.reduce((a, x) => a + x[0], 0) + cur; },
  };
}
// 1-999 in English words starting at toks[i]: "twenty-three", "a hundred and five".
function enSmallAt(toks, i){
  const w = j => toks[j] && !toks[j].p && !toks[j].multi ? toks[j].w : '';
  let k = i, n = 0, any = false;
  const h = EN_N1.indexOf(w(k));
  if ((w(k) === 'a' || (h >= 1 && h <= 9)) && w(k + 1) === 'hundred'){ n = Math.max(h, 1) * 100; k += 2; any = true; }
  else if (w(k) === 'hundred'){ n = 100; k++; any = true; }
  if (any && w(k) === 'and' && (EN_N1.indexOf(w(k + 1)) > 0 || EN_N10.indexOf(w(k + 1)) > 1)) k++;
  const t = EN_N10.indexOf(w(k));
  if (t > 1){ n += t * 10; k++; any = true; const u = EN_N1.indexOf(w(k)); if (u >= 1 && u <= 9){ n += u; k++; } }
  else { const u = EN_N1.indexOf(w(k)); if (u >= 1){ n += u; k++; any = true; } }
  return any ? { n, len: k - i } : null;
}
// An English number starting at toks[i]: "23", "2,500", "two thousand and five", "a million". Returns {n, len} or null.
function enNumAt(toks, i){
  const w = j => toks[j] && !toks[j].p && !toks[j].multi ? toks[j].w : '';
  if (/^\d+$/.test(w(i))) return { n: +w(i), len: 1 };
  const acc = numStack(); let k = i, any = false, last = '';
  for (;;){
    if (last === 'S' && w(k) === 'and' && enSmallAt(toks, k + 1)) k++;
    if (last !== 'G'){
      if ((w(k) === 'a' || w(k) === 'one') && EN_SCALEW.has(w(k + 1))){ acc.add(1); k++; last = 'G'; any = true; continue; }
      const m = enSmallAt(toks, k);
      if (m){ acc.add(m.n); k += m.len; last = 'G'; any = true; continue; }
    }
    if (any && EN_SCALEW.has(w(k))){ acc.scale(EN_SCALEW.get(w(k))); k++; last = 'S'; continue; }
    break;
  }
  return any ? { n: acc.total(), len: k - i } : null;
}
// A Zurivel number starting at toks[i]: counts of 1-999 (hundreds, then tens and a unit, or a 10-19 word, or a unit)
// with counting words (þus) after them.
function zNumRun(d, toks, i){
  if (!zNumBase(d)) return null;
  const get = j => toks[j] ? d.numZ.get(toks[j].toLowerCase()) : null;
  const acc = numStack(); let k = i, last = ''; const pieces = [];
  for (;;){
    const x = get(k); if (!x) break;
    if (x.kind === 'S'){ acc.scale(x.n); pieces.push(x); k++; last = 'S'; continue; }
    if (last === 'G') break;
    if (x.kind === 'Q'){ acc.add(x.q); acc.scale(x.s); pieces.push(x); k++; last = 'S'; continue; }
    let n = 0, took = false;
    const take = kinds => { const y = get(k); if (y && kinds.includes(y.kind)){ n += y.n; pieces.push(y); k++; took = true; return true; } return false; };
    take('H');
    if (take('T')) take('U'); else take('XU');
    if (!took) break;
    acc.add(n); last = 'G';
  }
  return pieces.length ? { n: acc.total(), len: k - i, pieces } : null;
}

// ---------- English -> Zurivel ----------
const EN_IRR = { went: 'go', gone: 'go', saw: 'see', seen: 'see', took: 'take', taken: 'take', came: 'come', ate: 'eat', eaten: 'eat', drank: 'drink', drunk: 'drink', said: 'say', knew: 'know', known: 'know', gave: 'give', given: 'give', fought: 'fight', heard: 'hear', made: 'make', did: 'do', done: 'do', had: 'have', found: 'find', lost: 'lose', bought: 'buy', sold: 'sell', thought: 'think', told: 'tell', left: 'leave', held: 'hold', ran: 'run', fell: 'fall', fallen: 'fall', stood: 'stand', sat: 'sit', slept: 'sleep', flew: 'fly', flown: 'fly', swam: 'swim', sang: 'sing', sung: 'sing', wrote: 'write', written: 'write', broke: 'break', broken: 'break', built: 'build', brought: 'bring', taught: 'teach', hid: 'hide', hidden: 'hide', led: 'lead', felt: 'feel', kept: 'keep', paid: 'pay', spoke: 'speak', spoken: 'speak', woke: 'wake', grew: 'grow', stole: 'steal', stolen: 'steal', wept: 'weep', sought: 'seek', learnt: 'learn', burnt: 'burn', fled: 'flee', struck: 'hit', bore: 'bear', meant: 'mean', became: 'become', began: 'begin', got: 'get' };
const EN_PAST = {}; for (const [p, b] of Object.entries(EN_IRR)) if (!EN_PAST[b]) EN_PAST[b] = p;
const EN_PL = { men: 'man', women: 'woman', children: 'child', people: 'person', feet: 'foot', teeth: 'tooth', mice: 'mouse', geese: 'goose', wolves: 'wolf', knives: 'knife', lives: 'life', elves: 'elf', dwarves: 'dwarf', leaves: 'leaf', thieves: 'thief', wives: 'wife', halves: 'half', loaves: 'loaf' };
const EN_PLR = {}; for (const [p, s] of Object.entries(EN_PL)) EN_PLR[s] = p;
const EN_CMP = { better: 'good', best: 'good', worse: 'bad', worst: 'bad' };
const EN_BE = new Set(['am', 'is', 'are', 'was', 'were', 'be', 'been', 'being']);
const EN_DO = new Set(['do', 'does', 'did']);
const EN_WILL = new Set(['will', 'shall', 'would']);
const EN_MODAL = new Set(['can', 'could', 'must', 'should', 'may', 'might']);
// Ways an English word can be a form of a dictionary word: [lemma, what the form adds].
function enForms(w){
  const out = [[w, {}]], add = (s, f) => { if (s.length > 1) out.push([s, f]); };
  if (EN_IRR[w]) add(EN_IRR[w], { past: true });
  if (EN_PL[w]) add(EN_PL[w], { plural: true });
  if (EN_CMP[w]) add(EN_CMP[w], { comp: true });
  if (/ies$/.test(w)) add(w.slice(0, -3) + 'y', { plural: true, s3: true });
  if (/(ses|xes|ches|shes|oes|zes)$/.test(w)) add(w.slice(0, -2), { plural: true, s3: true });
  if (/[^s]s$/.test(w)) add(w.slice(0, -1), { plural: true, s3: true });
  if (/ing$/.test(w)){ const b = w.slice(0, -3); add(b, { ing: true }); add(b + 'e', { ing: true }); if (/(.)\1$/.test(b)) add(b.slice(0, -1), { ing: true }); if (/y$/.test(b)) add(b.slice(0, -1) + 'ie', { ing: true }); }
  if (/ed$/.test(w)){ const b = w.slice(0, -2); add(b, { past: true }); add(w.slice(0, -1), { past: true }); if (/(.)\1$/.test(b)) add(b.slice(0, -1), { past: true }); if (/ied$/.test(w)) add(w.slice(0, -3) + 'y', { past: true }); }
  if (/er$/.test(w)){ const b = w.slice(0, -2); add(b, { comp: true }); add(w.slice(0, -1), { comp: true }); if (/(.)\1$/.test(b)) add(b.slice(0, -1), { comp: true }); if (/ier$/.test(w)) add(w.slice(0, -3) + 'y', { comp: true }); }
  return out;
}
const FEAT_OK = { plural: ['noun'], s3: ['verb'], past: ['verb'], ing: ['verb'], comp: ['adj'] };
function enReadings(d, w){
  if (w[0] === '#'){ const e = zNumEntry(d, +w.slice(1)); return e ? [{ e, f: {}, lemma: w }] : []; }   // a number read by enNumAt
  const out = [];
  for (const [lemma, f] of enForms(w)){
    const es = d.en.get(lemma); if (!es) continue;
    for (const e of es){
      const keys = Object.keys(f);
      if (keys.length && !keys.some(k => FEAT_OK[k].includes(e.type))) continue;
      const ff = {}; for (const k of keys) if (FEAT_OK[k].includes(e.type)) ff[k] = true;
      out.push({ e, f: ff, lemma });
    }
    if (out.length && !Object.keys(f).length) break;   // an exact match wins over guessed forms
  }
  return out;
}
const PREF = {
  np: ['noun', 'adj', 'num', 'question', 'poss', 'pron', 'place', 'verb', 'adv', 'prep', 'conj', 'particle', 'phrase'],
  verb: ['verb', 'adj', 'noun', 'pron', 'adv', 'prep', 'conj', 'particle', 'num', 'question', 'poss', 'place', 'phrase'],
  pred: ['adj', 'noun', 'pron', 'verb', 'num', 'adv', 'prep', 'conj', 'particle', 'question', 'poss', 'place', 'phrase'],
  start: ['pron', 'question', 'num', 'poss', 'particle', 'phrase', 'noun', 'adj', 'adv', 'conj', 'prep', 'place', 'verb'],
  any: ['pron', 'question', 'poss', 'noun', 'verb', 'adj', 'num', 'prep', 'conj', 'adv', 'particle', 'place', 'phrase']
};
const pick = (rs, order) => { for (const t of order){ const r = rs.find(x => x.e.type === t); if (r) return r; } return rs[0]; };

function enTokens(s){
  s = s.replace(/[’‘]/g, "'")
    .replace(/\bwon't\b/gi, 'will not').replace(/\bcan't\b/gi, 'can not').replace(/\bcannot\b/gi, 'can not').replace(/n't\b/gi, ' not')
    .replace(/'m\b/gi, ' am').replace(/'re\b/gi, ' are').replace(/'ll\b/gi, ' will').replace(/'ve\b/gi, ' have').replace(/'d\b/gi, ' would')
    .replace(/\b(it|he|she|that|this|what|where|who|there|here|how|when|why)'s\b/gi, '$1 is')
    .replace(/(\d),(?=\d{3}\b)/g, '$1');
  return (s.match(/[A-Za-zÀ-ɏ]+(?:'s|s')?|\d+|[.!?,;:]/g) || []).map(t => {
    const poss = /'s$|s'$/.test(t), word = t.replace(/'s$/, '').replace(/'$/, '');
    return { t: word, w: word.toLowerCase(), poss, p: /^[.!?,;:]$/.test(t) };
  });
}
function enSentences(text){
  const toks = enTokens(text), out = []; let cur = [];
  for (const t of toks){ cur.push(t); if (t.p && /[.!?]/.test(t.t)){ out.push(cur); cur = []; } }
  if (cur.length) out.push(cur);
  return out;
}

function enToZurivel(text){
  const d = zDict(), res = { sentences: [], missing: [], dropped: [], rows: [] };
  for (let toks of enSentences(text)){
    const end = toks.length && toks[toks.length - 1].p && /[.!?]/.test(toks[toks.length - 1].t) ? toks.pop().t : '';
    const words = toks.filter(t => !t.p);
    if (!words.length){ continue; }
    const q = end === '?';
    // Whole-sentence and multi-word matches first ("thank you", "Starting Town", "how many", "have to").
    const g = [];
    for (let i = 0; i < toks.length;){
      let hit = null;
      for (let n = Math.min(4, toks.length - i); n >= 2 && !hit; n--){
        const span = toks.slice(i, i + n); if (span.some(t => t.p)) continue;
        const key = span.map(t => t.w).join(' ');
        if (d.en.has(key)) hit = { t: span.map(x => x.t).join(' '), w: key, poss: span[n - 1].poss, multi: n };
      }
      if (hit){ g.push(hit); i += hit.multi; } else { g.push(toks[i]); i++; }
    }
    // Numbers: "23", "twenty-three" and "a hundred and five" become one token that is built from the number words.
    // A single word the dictionary already has (one, ten, hundred) is left alone.
    toks = [];
    for (let i = 0; i < g.length;){
      const m = enNumAt(g, i);
      if (m && zNumWords(m.n, d) && !(m.len === 1 && d.en.has(g[i].w))){
        const span = g.slice(i, i + m.len);
        toks.push({ t: span.map(x => x.t).join(' '), w: '#' + m.n, poss: span[m.len - 1].poss });
        i += m.len;
      } else { toks.push(g[i]); i++; }
    }
    // A question that starts with can/must/should (after an optional question word): put it after the subject.
    const qi = toks.length && d.en.get(toks[0].w) && d.en.get(toks[0].w).some(e => e.type === 'question') ? 1 : 0;
    if (q && toks[qi] && EN_MODAL.has(toks[qi].w) && toks[qi + 1]){
      let j = qi + 1;
      const isNoun = t => enReadings(d, t.w).some(r => r.e.type === 'noun' || r.e.type === 'pron');
      while (j < toks.length - 1 && !isNoun(toks[j])) j++;
      const [m] = toks.splice(qi, 1); toks.splice(j, 0, m);
    }
    const whFirst = toks.length && (d.en.get(toks[0].w) || []).some(e => e.type === 'question');
    // A command: the sentence starts with a plain verb (or "do not" + verb) and isn't a question.
    let cmd = false;
    if (!q){
      const a = toks[0], b = toks[1], c = toks[2];
      const verbBase = t => t && !t.p && enReadings(d, t.w).some(r => r.e.type === 'verb' && !Object.keys(r.f).length);
      if (a && EN_DO.has(a.w) && b && b.w === 'not' && verbBase(c)) cmd = true;
      else if (verbBase(a) && !['pron', 'noun'].includes(pick(enReadings(d, a.w), PREF.start).e.type) && !(b && (EN_BE.has(b.w) || EN_WILL.has(b.w)))) cmd = true;
      else if (verbBase(a) && (!b || b.p || ['pron', 'poss'].includes((pick(enReadings(d, b.w) || [], PREF.any) || { e: {} }).e.type) || ['the', 'a', 'an', 'to', 'not'].includes(b.w))) cmd = true;
    }

    const out = [];   // units: {k:'w', z, parts, src} | {k:'np', ...} | {k:'p', t}
    let np = null, verbDone = false, cmdDone = false, tense = null, past = false, beSeen = false, bePast = false, neg = false, more = false, ofAt = -1, prev = 'start';
    const newNP = () => ({ k: 'np', poss: [], num: null, pre: [], noun: null, adjs: [], the: false, plural: false, possS: false, src: [] });
    const flush = () => {
      if (!np) return;
      if (np.noun || np.adjs.length || np.poss.length || np.num){
        if (ofAt >= 0 && np.noun){ np.possS = true; const first = out[ofAt]; if (first && first.k === 'np') first.the = false; out.splice(ofAt, 0, np); ofAt = -1; }
        else out.push(np);
      }
      np = null;
    };
    const unit = (r, src, ends) => ({ k: 'w', z: r.e.z, e: r.e, ends: ends || [], src });
    // "going to" is the future only when a plain verb follows ("going to fight"), not a place ("going to the inn").
    const goingToVerb = k => { const t = toks[k]; return !!t && !t.p && enReadings(d, t.w).some(r => r.e.type === 'verb' && !Object.keys(r.f).length) && !['the', 'a', 'an'].includes(t.w); };
    const verbUnit = (r, src) => {
      flush();
      const ends = [];
      let vo = false;
      if (cmd && !cmdDone){ ends.push('a'); cmdDone = true; }
      else if (!verbDone){
        if (r.f.ing && beSeen) vo = true;
        if (tense === 'future') ends.push('ul');
        else if (past || r.f.past || (vo && bePast)) ends.push('ak');
      }
      if (vo) out.push({ k: 'w', z: 'vo', gloss: 'ongoing', src: '' });
      out.push(unit(r, src, ends));
      verbDone = true; tense = null; past = false;
      if (neg){ out.push({ k: 'w', z: 'nu', gloss: 'not', src: 'not' }); neg = false; }
      prev = 'verb';
    };
    for (let i = 0; i < toks.length; i++){
      const tk = toks[i], w = tk.w, nx = toks[i + 1];
      if (tk.p){ flush(); out.push({ k: 'p', t: tk.t }); if (tk.t === ',' || tk.t === ';'){ verbDone = false; prev = 'start'; } continue; }
      const rs = tk.multi ? (d.en.get(w) || []).map(e => ({ e, f: {}, lemma: w })) : enReadings(d, w);
      const known = rs.length > 0;
      const nxR = nx && !nx.p ? enReadings(d, nx.w) : [];
      const nxVerb = nxR.some(r => r.e.type === 'verb') && !nxR.some(r => ['noun', 'pron', 'adj', 'num', 'poss'].includes(r.e.type) && !Object.keys(r.f).length && r.e.type !== 'verb');
      // Grammar words that become endings or disappear.
      if (!tk.multi){
        if (w === 'a' || w === 'an'){ np = np || newNP(); res.dropped.push(w); prev = 'np'; continue; }
        if (w === 'the'){ flush(); np = newNP(); np.the = true; res.dropped.push('the → -en'); prev = 'np'; continue; }
        if (w === 'there' && i === 0 && nx && EN_BE.has(nx.w)){ i++; res.dropped.push('there ' + nx.w); continue; }
        if (EN_BE.has(w)){
          flush();
          let j = i + 1; if (toks[j] && toks[j].w === 'not'){ neg = true; j++; }
          if (toks[j] && toks[j].w === 'going' && toks[j + 1] && toks[j + 1].w === 'to' && goingToVerb(j + 2)){ tense = 'future'; res.dropped.push(w + ' going to → -ul'); i = j + 1; continue; }
          beSeen = true; bePast = w === 'was' || w === 'were';
          if (j > i + 1) i = j - 1;
          res.dropped.push(w); prev = 'pred'; continue;
        }
        if (EN_DO.has(w) && (q || (nx && nx.w === 'not') || nxVerb)){
          if (w === 'did') past = true;
          if (nx && nx.w === 'not'){ neg = true; i++; }
          res.dropped.push(w === 'did' ? 'did → -ak' : w); continue;
        }
        if (EN_WILL.has(w)){ tense = 'future'; res.dropped.push(w + ' → -ul'); if (nx && nx.w === 'not'){ neg = true; i++; } continue; }
        if (w === 'not' || (w === 'no' && words.length > 1 && verbDone)){
          const last = out[out.length - 1];
          if (last && last.k === 'w' && last.e && last.e.type === 'verb'){ out.push({ k: 'w', z: 'nu', gloss: 'not', src: w }); }
          else neg = true;
          continue;
        }
        if (w === 'to' && nxVerb){ res.dropped.push('to'); continue; }
        if (w === 'more' && nxR.some(r => r.e.type === 'adj')){ more = true; res.dropped.push('more → -ir'); continue; }
        if (w === 'of' && np && np.noun){ flush(); ofAt = out.length - 1; res.dropped.push('of → -s'); prev = 'np'; continue; }
        if (w === 'of' && out.length && out[out.length - 1].k === 'np'){ ofAt = out.length - 1; res.dropped.push('of → -s'); prev = 'np'; continue; }
        if (w === 'going' && nx && nx.w === 'to' && beSeen && goingToVerb(i + 2)){ tense = 'future'; i++; beSeen = false; continue; }
      }
      if (!known){
        const asZ = d.z.get(zType(w));
        if ((asZ && /^[A-ZÀ-ɏ]/.test(tk.t)) || (/^[A-Z]/.test(tk.t) && i > 0)){
          np = np && !np.noun ? np : (flush(), newNP());
          np.noun = { name: asZ ? asZ[0].z : tk.t }; np.possS = tk.poss; np.src.push(tk.t); prev = 'noun';
          if (!nx || !enReadings(d, nx.w).some(r => r.e.type === 'noun')) flush();
          continue;
        }
        flush(); out.push({ k: 'w', z: tk.t, bad: true, src: tk.t }); res.missing.push(tk.t); prev = 'any'; continue;
      }
      // Pick a meaning from context.
      let order = prev === 'np' ? PREF.np : prev === 'pred' ? PREF.pred : (prev === 'subj' || prev === 'noun') && !verbDone ? PREF.verb : prev === 'start' ? PREF.start : PREF.any;
      if (cmd && !cmdDone && i <= 2) order = PREF.verb;
      let r = pick(rs, order);
      // "her" before a noun is "her house" (šas), otherwise "her" the person (ša).
      if (rs.some(x => x.e.type === 'poss') && rs.some(x => x.e.type === 'pron')) r = nxR.some(x => ['noun', 'adj', 'num'].includes(x.e.type)) ? rs.find(x => x.e.type === 'poss') : rs.find(x => x.e.type === 'pron');
      const t = r.e.type;
      if (t === 'verb'){ verbUnit(r, tk.t); continue; }
      if (t === 'noun' || (t === 'question' && r.e.senses.includes('how many'))){
        if (t === 'question'){ np = np || newNP(); np.num = r; prev = 'np'; continue; }
        // Two English nouns in a row ("death rift") work like a Zurivel compound: the first describes the second,
        // stays bare and comes first, and the endings go on the last one (dø iluduren, the death rift).
        if (np && np.noun){ if (np.noun.e && np.nounAt === i - 1) np.pre.push(np.noun); else flush(); }
        np = np || newNP();
        np.noun = r; np.nounAt = i; np.plural = !!r.f.plural && !np.num; np.possS = tk.poss; np.src.push(tk.t); prev = 'noun';
        if (!(nx && !nx.p && enReadings(d, nx.w).some(x => x.e.type === 'noun') && !enReadings(d, nx.w).some(x => x.e.type === 'verb'))) flush();
        if (prev === 'noun' && !verbDone) prev = 'subj';
        continue;
      }
      if (t === 'adj'){
        np = np || newNP();
        np.adjs.push({ r, ends: (r.f.comp || more) ? ['ir'] : [], src: tk.t }); more = false;
        if (!(nx && !nx.p && nxR.some(x => ['noun', 'adj'].includes(x.e.type)))) flush();
        prev = 'np'; continue;
      }
      if (t === 'poss'){ flush(); np = newNP(); np.poss.push(r); np.src.push(tk.t); prev = 'np'; continue; }
      if (t === 'num'){ if (np && np.noun) flush(); np = np || newNP(); np.num = r; prev = 'np'; continue; }
      flush();
      out.push(unit(r, tk.t));
      prev = t === 'pron' ? (verbDone ? 'obj' : 'subj') : t === 'prep' ? 'np' : t === 'conj' ? 'start' : t === 'question' ? 'start' : 'any';
      if (t === 'conj'){ verbDone = false; }
    }
    flush();
    if (neg){
      let k = out.length - 1; while (k >= 0 && out[k].k === 'p') k--;
      out.splice(k + 1, 0, { k: 'w', z: 'nu', gloss: 'not', src: 'not' });
    }
    if (q && !whFirst) out.push({ k: 'w', z: 'ka', gloss: 'question', src: '?' });

    // Units to words.
    const zw = [];
    const push = (z, parts, src, extra) => zw.push(Object.assign({ z, parts, src }, extra || {}));
    for (const u of out){
      if (u.k === 'p'){ zw.push({ p: u.t }); continue; }
      if (u.k === 'w'){
        if (u.bad){ push(u.z, [], u.src, { bad: true }); continue; }
        let z = u.z; const parts = [{ z: u.z, g: u.e ? u.e.gloss : u.gloss }];
        for (const en of u.ends || []){ z = zAdd(z, en); parts.push({ z: '-' + (en === 'ar' && z.endsWith('r') && !z.endsWith('ar') ? 'r' : en), g: Z_END[en] }); }
        push(z, parts, u.src);
        continue;
      }
      for (const p of u.poss) push(p.e.z, [{ z: p.e.z, g: p.e.gloss }], p.e.gloss);
      if (u.num && u.num.e.numWords) for (const p of u.num.e.numWords) push(p.z, p.parts, u.num.e.gloss);
      else if (u.num) push(u.num.e.z, [{ z: u.num.e.z, g: u.num.e.gloss }], u.num.e.gloss);
      for (const p of u.pre) push(p.e.z, [{ z: p.e.z, g: p.e.gloss }], p.e.gloss);
      if (u.noun){
        let z = u.noun.name || u.noun.e.z; const parts = [{ z, g: u.noun.name ? 'name' : u.noun.e.gloss }];
        if (u.plural){ const before = z; z = zAdd(z, 'ar'); parts.push({ z: '-' + z.slice(before.length), g: 'plural' }); }
        if (u.the){ z += 'en'; parts.push({ z: '-en', g: 'the' }); }
        if (u.possS){ z += 's'; parts.push({ z: '-s', g: 'belonging' }); }
        push(z, parts, u.src.join(' '));
      }
      for (const a of u.adjs){
        let z = a.r.e.z; const parts = [{ z, g: a.r.e.gloss }];
        for (const en of a.ends){ z = zAdd(z, en); parts.push({ z: '-' + en, g: Z_END[en] }); }
        push(z, parts, a.src);
      }
    }
    let s = '';
    for (const x of zw){ if (x.p) s += x.p; else s += (s ? ' ' : '') + x.z; }
    s = zCap(s) + end;
    res.sentences.push({ text: s, words: zw });
    for (const x of zw) if (!x.p && !x.bad) res.rows.push(x);
  }
  res.text = res.sentences.map(x => x.text).join(' ');
  res.missing = [...new Set(res.missing)];
  res.dropped = [...new Set(res.dropped)];
  return res;
}

// ---------- Zurivel -> English ----------
function zAnalyze(d, w, depth = 0){
  const lw = w.toLowerCase(), hit = d.z.get(lw);
  if (hit) return { gloss: hit[0].gloss, parts: [{ z: hit[0].z, g: hit[0].gloss }], e: hit[0] };
  if (depth > 3 || lw.length < 3) return null;
  const ends = [['s', g => g + "'s"], ['en', g => 'the ' + g], ['ar', g => enPlural(g)], ['r', g => enPlural(g)], ['ak', g => enPast(g)], ['ul', g => 'will ' + g], ['ir', g => 'more ' + g], ['ek', g => 'one who ' + g + 's'], ['dar', g => 'place for ' + g], ['a', g => g + ' (command)']];
  for (const [suf, f] of ends){
    if (!lw.endsWith(suf) || lw.length - suf.length < 2) continue;
    const sub = zAnalyze(d, w.slice(0, -suf.length), depth + 1);
    if (sub && !(suf === 'a' && sub.e && sub.e.type !== 'verb') && !(suf === 'ak' && sub.e && sub.e.type !== 'verb')) return { gloss: f(sub.gloss), parts: sub.parts.concat([{ z: '-' + suf, g: suf === 'ek' ? 'one who' : suf === 'dar' ? 'place for' : Z_END[suf] }]), e: sub.e };
  }
  for (const [pre, f, g] of [['ma', x => 'many ' + x, 'many, great'], ['ðe', x => 'not ' + x, 'lacking'], ['ka', x => 'which ' + x, 'question']]){
    if (!lw.startsWith(pre) || lw.length - pre.length < 2) continue;
    const sub = zAnalyze(d, w.slice(pre.length), depth + 1);
    if (sub) return { gloss: f(sub.gloss), parts: [{ z: pre + '-', g }].concat(sub.parts), e: sub.e };
  }
  for (let i = 2; i <= lw.length - 2; i++){
    const a = zAnalyze(d, w.slice(0, i), depth + 2); if (!a) continue;
    let b = zAnalyze(d, w.slice(i), depth + 2), link = false;
    if (!b && lw[i] === 'a' && lw.length - i > 2){ b = zAnalyze(d, w.slice(i + 1), depth + 2); link = !!b; }
    if (b) return { gloss: a.gloss + '-' + b.gloss, parts: a.parts.concat(link ? [{ z: 'a', g: 'link' }] : [], b.parts), e: b.e };
  }
  return null;
}
const enPlural = g => EN_PLR[g] || (/(s|x|ch|sh)$/.test(g) ? g + 'es' : /[^aeiou]y$/.test(g) ? g.slice(0, -1) + 'ies' : g + 's');
const enPast = g => EN_PAST[g] || (/e$/.test(g) ? g + 'd' : g + 'ed');
function zurivelToEnglish(text){
  const d = zDict(), res = { rows: [], missing: [], dropped: [] };
  const toks = zType(text).match(/[^\s.,!?;:]+|[.,!?;:]/g) || [];
  // Glosses word by word; "nu" after a verb moves in front of it, the English way ("will not go").
  const seg = [];
  for (let ti = 0; ti < toks.length; ti++){
    const t = toks[ti];
    if (/^[.,!?;:]$/.test(t)){ seg.push({ p: t }); continue; }
    const lw = t.toLowerCase();
    const num = zNumRun(d, toks, ti);   // dædek tir -> twenty-three
    if (num){ seg.push({ g: enNumName(num.n) }); for (const p of num.pieces) res.rows.push({ z: p.z, parts: p.parts, src: String(p.n) }); ti += num.len - 1; continue; }
    if (lw === 'ka'){ res.rows.push({ z: t, parts: [{ z: 'ka', g: 'question' }], src: '?' }); continue; }
    if (lw === 'nu'){
      res.rows.push({ z: t, parts: [{ z: 'nu', g: 'not' }], src: 'not' });
      const prev = seg[seg.length - 1];
      if (prev && prev.verb){ prev.g = /^will /.test(prev.g) ? prev.g.replace(/^will /, 'will not ') : prev.pastBase ? 'did not ' + prev.pastBase : 'do not ' + prev.g; }
      else seg.push({ g: 'not' });
      continue;
    }
    if (lw === 'vo'){ res.rows.push({ z: t, parts: [{ z: 'vo', g: 'ongoing' }], src: 'is …ing' }); seg.push({ g: '(ongoing)' }); continue; }
    const a = zAnalyze(d, t);
    if (a){ seg.push({ g: a.gloss, verb: !!(a.e && a.e.type === 'verb'), pastBase: a.parts.some(p => p.z === '-ak') ? a.parts[0].g : '' }); res.rows.push({ z: t, parts: a.parts, src: a.gloss }); }
    else { seg.push({ g: '[' + t + ']' }); res.missing.push(t); }
  }
  let s = '', capNext = true;
  for (const x of seg){
    if (x.p){ s += x.p; if (/[.!?]/.test(x.p)) capNext = true; continue; }
    s += (s ? ' ' : '') + (capNext ? zCap(x.g) : x.g); capNext = false;
  }
  res.text = s;
  res.missing = [...new Set(res.missing)];
  return res;
}

const zcState = { text: 'My house is small and warm. Do you eat the bread?', fwd: true };
function mountZurivel(root){
  for (const el of root.querySelectorAll('[data-zc]')){
    el.removeAttribute('data-zc');
    el.innerHTML = `<div class="zc-top"><span class="label">Zurivel translator</span><div class="zc-mode" role="group" aria-label="Direction"><button type="button" data-zm="1">English → Zurivel</button><button type="button" data-zm="0">Zurivel → English</button></div></div>
      <textarea class="zc-in" rows="3" spellcheck="false" autocomplete="off" autocapitalize="sentences" aria-label="Text to translate"></textarea>
      <div class="zc-keys" aria-label="Insert a special letter">${Z_KEYS.map(([l, k, s]) => `<button type="button" data-zk="${l}" title="${esc(s)} (type ${k})">${l}</button>`).join('')}</div>
      <div class="zc-out" aria-live="polite"></div>
      <p class="zc-pron" hidden><span class="label">Say it</span><span class="zc-pron-t"></span></p>
      <p class="zc-warn" hidden></p>
      <p class="sub zc-gone" hidden></p>
      <div class="zc-acts"><button type="button" data-za="copy">Copy</button><button type="button" data-za="swap">Swap</button><span class="zc-msg" role="status"></span></div>
      <div class="zc-say"></div>
      <p class="sub zc-src"></p>
      <p class="sub zc-pkey">How to read “Say it”: capitals are the stressed syllable. <b>ah</b> as in father, <b>a</b> as in cat, <b>eh</b> as in bed, <b>ee</b> as in see, <b>oh</b> as in go (no glide), <b>ur</b> as in fur (no r), <b>oo</b> as in moon, <b>uh</b> as in about; <b>th</b> as in thin, <b>dh</b> as in this, <b>zh</b> as in measure, <b>g</b> always as in go, <b>r</b> a light tap. A doubled vowel (aah) is held long.</p>`;
    const inp = el.querySelector('.zc-in'), out = el.querySelector('.zc-out'), warn = el.querySelector('.zc-warn'), gone = el.querySelector('.zc-gone'), say = el.querySelector('.zc-say'), msg = el.querySelector('.zc-msg'), src = el.querySelector('.zc-src'), keys = el.querySelector('.zc-keys'), pron = el.querySelector('.zc-pron'), pronT = el.querySelector('.zc-pron-t');
    let last = null;
    const flash = t => { msg.textContent = t; clearTimeout(flash.h); flash.h = setTimeout(() => { msg.textContent = ''; }, 1600); };
    const draw = () => {
      zcState.text = inp.value;
      for (const b of el.querySelectorAll('[data-zm]')) b.setAttribute('aria-pressed', String((b.dataset.zm === '1') === zcState.fwd));
      keys.hidden = zcState.fwd;
      inp.placeholder = zcState.fwd ? 'Type English, e.g. We will not go to the market.' : 'Type Zurivel, e.g. Miar karul nu ta chaten (ch, sh, th… become č, š, þ)';
      const d = zDict();
      src.textContent = d.note ? `Knows ${d.n.toLocaleString('en-US')} words from the Zurivel Dictionary note. Add a row there to teach it a new word.` : 'Can\'t find the Zurivel Dictionary note, so no words are known yet.';
      if (!inp.value.trim()){ out.innerHTML = '<span class="ph">The translation appears here.</span>'; out.classList.toggle('key', !zcState.fwd); warn.hidden = gone.hidden = pron.hidden = true; say.innerHTML = ''; last = null; return; }
      const r = last = zcState.fwd ? enToZurivel(inp.value) : zurivelToEnglish(inp.value);
      out.classList.toggle('key', !zcState.fwd);
      if (zcState.fwd){
        out.innerHTML = r.sentences.map(s => {
          let h = '', first = true;
          for (const x of s.words){
            if (x.p){ h += esc(x.p); continue; }
            const word = first ? zCap(x.z) : x.z; first = false;
            h += (h ? ' ' : '') + (x.bad ? `<span class="bad">${esc(word)}</span>` : esc(word));
          }
          return h + esc(s.text.slice(-1).match(/[.!?]/) ? s.text.slice(-1) : '');
        }).join(' ');
      } else out.innerHTML = esc(r.text).replace(/\[([^\]]+)\]/g, '<span class="bad">$1</span>');
      // The whole line, said out loud: the Zurivel result, or the Zurivel that was typed. Unknown English words are left out.
      const zText = zcState.fwd ? r.sentences.map(s => s.words.filter(x => !x.bad).map(x => x.p || x.z).join(' ') + (s.text.slice(-1).match(/[.!?]/) ? s.text.slice(-1) : '')).join(' ') : zType(inp.value);
      const line = zPronLine(zText);
      pron.hidden = !line; pronT.textContent = line;
      warn.hidden = !r.missing.length;
      if (r.missing.length) warn.innerHTML = `<b>${r.missing.map(esc).join(', ')}</b> ${r.missing.length > 1 ? 'aren\'t' : 'isn\'t'} in the Zurivel Dictionary yet. Add ${r.missing.length > 1 ? 'them' : 'it'} as a row there and the translator will know ${r.missing.length > 1 ? 'them' : 'it'}.`;
      gone.hidden = !(zcState.fwd && r.dropped.length);
      if (zcState.fwd && r.dropped.length) gone.textContent = 'Handled by endings or left out (Zurivel has no "a" and no "to be"): ' + r.dropped.join(', ') + '.';
      const seen = new Set(), rows = r.rows.filter(x => { const k = x.z.toLowerCase(); return !seen.has(k) && seen.add(k); });
      say.innerHTML = rows.slice(0, 14).map(x => `<div class="zc-word"><div><b>${esc(x.z)}</b><small>say ${esc(zPron(x.z))}${x.src && zcState.fwd ? ' · from “' + esc(x.src) + '”' : ''}</small></div><div class="zc-chips">${(x.parts || []).map(p => `<span${p.z.startsWith('-') || p.z.endsWith('-') ? ' class="v"' : ''}><i>${esc(p.z)}</i>${esc(p.g || '')}</span>`).join('')}</div></div>`).join('') + (rows.length > 14 ? `<p class="sub">+ ${rows.length - 14} more words</p>` : '');
    };
    inp.value = zcState.text;
    inp.addEventListener('input', () => {
      if (!zcState.fwd){ const pos = inp.selectionStart, before = inp.value.length, v = zType(inp.value); if (v !== inp.value){ inp.value = v; const p = Math.max(0, pos - (before - v.length)); inp.setSelectionRange(p, p); } }
      draw();
    });
    el.addEventListener('click', e => {
      const m = e.target.closest('[data-zm]'), k = e.target.closest('[data-zk]'), a = e.target.closest('[data-za]');
      if (m){ zcState.fwd = m.dataset.zm === '1'; draw(); }
      else if (k){ inp.focus(); inp.setRangeText(k.dataset.zk, inp.selectionStart, inp.selectionEnd, 'end'); draw(); }
      else if (a && a.dataset.za === 'swap'){ if (last && last.text) inp.value = last.text.replace(/\[([^\]]+)\]/g, '$1'); zcState.fwd = !zcState.fwd; draw(); }
      else if (a && a.dataset.za === 'copy'){
        const text = last && last.text; if (!text) return;
        const fallback = () => { const r = document.createRange(); r.selectNodeContents(out); const s = getSelection(); s.removeAllRanges(); s.addRange(r); flash('Selected. Press Ctrl+C to copy.'); };
        try { navigator.clipboard.writeText(text).then(() => flash('Copied'), fallback); } catch { fallback(); }
      }
    });
    draw();
  }
}

function connHtml(n){
  const seen = new Set(), outs = [];
  for (const t of linksIn(n.body)){ const k = t.toLowerCase(); if (!seen.has(k) && k !== n.title.toLowerCase()){ seen.add(k); outs.push(t); } }
  const key = n.title.toLowerCase(), back = liveNotes().filter(o => o.id !== n.id && o.out.includes(key)).sort((a, b) => a.title.localeCompare(b.title));
  const npcBack = NPCX.list.filter(r => (NPCX.out.get(r.id) || []).includes(key)).sort((a, b) => npcShown(a).localeCompare(npcShown(b)));
  const chips = outs.map(linkChip).join('');
  const rows = back.map(o => { const i = o.plain.toLowerCase().indexOf(key); const snip = i >= 0 ? (i > 60 ? '…' : '') + o.plain.slice(Math.max(0, i - 60), i + key.length + 80) + '…' : o.summary; return rowFor(o, esc(snip)); }).join('');
  const npcRows = npcBack.map(npcRow).join('');
  if (!chips && !rows && !npcRows) return `<section class="conn"><p class="label">Connections</p><p class="sub">Nothing links here yet, and this note links nowhere. ${notesReadOnly || n.trashed ? '' : 'Edit it and tap Link to connect it to a note or an NPC.'}</p></section>`;
  return `<section class="conn">${chips ? `<p class="label">Links to</p><div class="chips">${chips}</div>` : ''}${rows ? `<p class="label">Linked from · ${back.length}</p><div class="list">${rows}</div>` : ''}${npcRows ? `<p class="label">Mentioned on NPC sheets · ${npcBack.length}</p><div class="list">${npcRows}</div>` : ''}</section>`;
}
// A chip for one [[link]]: a note, an NPC, or a dashed "not written yet".
function linkChip(t){
  const o = resolveLink(t);
  if (o && o.note) return `<button type="button" class="chipbtn" data-wl="${esc(o.note.title)}">${esc(o.note.title)}</button>`;
  if (o && o.npc) return `<button type="button" class="chipbtn npc" data-npc="${esc(o.npc.id)}" title="NPC sheet"><i aria-hidden="true"></i>${esc(npcShown(o.npc))}</button>`;
  return `<button type="button" class="chipbtn missing" data-wl="${esc(t)}" title="Nothing has this name yet">${esc(t)}</button>`;
}
function npcRow(r){
  return `<button type="button" class="row" data-npc="${esc(r.id)}"><span class="t">${esc(npcShown(r))}${npcName(r) && npcRole(r) ? ` <span class="muted" style="font-weight:500">· ${esc(npcRole(r))}</span>` : ''}</span><span class="r"><span class="pill ${esc(r.tier)}">NPC</span></span><span class="s">${esc([npcPlace(r), r.job, r.note].filter(Boolean).join(' · '))}</span></button>`;
}
function showNote(n, keepScroll){
  const pane = $('readerPane'), top = pane.scrollTop;
  current = n.id; shownSig = sigOf(n);
  addNoteTab(n.id);
  $('reader').hidden = false; $('editor').hidden = true; $('readerBody').hidden = false;
  $('saveNoteBtn').hidden = true; $('editBtn').hidden = notesReadOnly || n.trashed || !notesCol;
  $('backLbl').textContent = 'Back';
  if (!keepScroll) setNoteMsg('');
  const holder = document.createElement('div'); holder.className = 'prose'; holder.innerHTML = renderMd(n.body.replace(/^Status:.*\n?/m, ''));
  for (const t of holder.querySelectorAll('table')){ const w = document.createElement('div'); w.className = 'tbl'; t.replaceWith(w); w.appendChild(t); }
  mountZurivel(holder);
  // Fold each ## section into a tap-to-open block so long notes stay short.
  const h2s = [...holder.querySelectorAll(':scope > h2')], fold = h2s.length >= 3;
  for (const h of h2s){
    const d = document.createElement('details'); d.className = 'sec'; if (!fold) d.open = true;
    const s = document.createElement('summary'); s.textContent = h.textContent; d.appendChild(s);
    const inner = document.createElement('div'); inner.className = 'body'; d.appendChild(inner);
    let el = h.nextSibling; while (el && !(el.nodeType === 1 && el.tagName === 'H2')){ const next = el.nextSibling; inner.appendChild(el); el = next; }
    h.replaceWith(d);
  }
  const st = n.status;
  const trash = n.trashed ? `<div class="notice trashbar"><span>This note is in the trash.</span>${notesReadOnly ? '' : '<button type="button" class="btn ghost" id="restoreBtn">Restore</button><button type="button" class="btn danger" id="purgeBtn">Delete forever</button>'}</div>` : '';
  $('readerBody').innerHTML = `<div class="note-head">${trash}<h1>${esc(n.title)}</h1><div class="note-meta">${st.label ? `<span class="pill ${st.cls}">${esc(st.label)}</span>` : ''}<span>${esc(n.folder)}</span>${n.updatedAt ? `<span>Updated ${esc(fmtDate(n.updatedAt) + whoEdited(n))}</span>` : ''}</div>${n.visibleTo ? `<p class="private">${LOCK}${esc(visText(n.visibleTo))}</p>` : ''}${st.full && st.cls !== 'canon' ? `<p class="sub">${esc(st.full)}</p>` : ''}${fold ? '<div class="expand"><button type="button" id="openAll">Open all sections</button></div>' : ''}</div>`;
  $('readerBody').appendChild(holder);
  $('readerBody').insertAdjacentHTML('beforeend', connHtml(n) + (n.trashed ? '' : '<div class="chips"><button type="button" class="chipbtn" data-graph="' + esc(n.id) + '">Show in graph</button><button type="button" class="chipbtn" data-ask="' + esc(n.title) + '">Ask in chat</button></div>'));
  if (fold) $('openAll').addEventListener('click', e => { const all = [...holder.querySelectorAll('details.sec')], open = !all.every(d => d.open); all.forEach(d => d.open = open); e.currentTarget.textContent = open ? 'Close all sections' : 'Open all sections'; });
  const prev = stack.length > 1 ? byId.get(stack[stack.length - 2]) : null;
  // On a computer the list is already beside the note, so Back only shows when there is a note to go back to.
  $('readerCrumb').textContent = prev ? 'Back to ' + prev.title : isComputer() ? '' : 'Back to the list';
  $('readerBack').hidden = !prev && isComputer();
  pane.scrollTop = keepScroll ? top : 0;
  setHash('n-' + n.id);
  drawNoteStrip();
}
function openNote(id, push){
  const n = byId.get(id); if (!n || nEdit) return false;
  if (push && stack[stack.length - 1] !== id) stack.push(id);
  showNote(n); return true;
}
function openFromHash(id){ if (!notesLoaded){ pendingOpen = id; return; } if (nEdit || id === current || !byId.get(id)) return; stack = []; openNote(id, true); }
function closeReader(){ $('reader').hidden = true; current = null; stack = []; setNoteMsg(''); setHash('notes'); drawNoteStrip(); }
function goBack(){
  stack.pop();
  while (stack.length && !byId.get(stack[stack.length - 1])) stack.pop();
  if (stack.length) showNote(byId.get(stack[stack.length - 1])); else closeReader();
}
function followLink(title){
  const o = resolveLink(title);
  if (o && o.npc){ openNpcTab(o.npc.id); return; }
  if (o){ if (!parkNoteEdit()) return; openNote(o.note.id, true); return; }
  if (notesReadOnly || !notesCol){ setNoteMsg(`There is no note or NPC called “${title}” yet.`, ''); return; }
  if (!parkNoteEdit()) return;
  const from = byId.get(current);
  startEdit(null, { title, folder: from ? from.folder : '' });
  setNoteMsg(`“${title}” doesn't exist yet. Write it and tap Save to create it.`, '');
}
$('readerBody').addEventListener('click', e => {
  const p = e.target.closest('[data-npc]'); if (p){ e.preventDefault(); openNpcTab(p.dataset.npc); return; }
  const a = e.target.closest('[data-wl]'); if (a){ e.preventDefault(); followLink(a.dataset.wl); return; }
  const ask = e.target.closest('[data-ask]'); if (ask){ askInChat(ask.dataset.ask); return; }
  const gb = e.target.closest('[data-graph]'); if (gb){ const gn = byId.get(gb.dataset.graph); if (gn) showInGraph('n:' + gn.title.toLowerCase()); return; }
  const r = e.target.closest('[data-nid]'); if (r){ openNote(r.dataset.nid, true); return; }
  if (e.target.closest('#restoreBtn')) restoreNote();
  else if (e.target.closest('#purgeBtn')) purgeNote(e.target.closest('#purgeBtn'));
});
$('edPreview').addEventListener('click', e => { if (e.target.closest('a.wl')) e.preventDefault(); });

// ---------- open-note tabs ----------
// Every note you open gets a tab along the top, so you can flip between notes. A note you were editing keeps
// its unsaved text as a draft on this device and opens straight back into editing (the tab shows a dot).
const NEW_TAB = '__new', TAB_MAX = 12;
const readList = k => { try { const a = JSON.parse(store.get(k) || '[]'); return Array.isArray(a) ? a.filter(x => typeof x === 'string') : []; } catch { return []; } };
let oTabs = readList('vael.noteTabs'), edTabs = new Set(readList('vael.noteEdTabs')), tabCloseArmed = '';
const saveTabs = () => { store.set('vael.noteTabs', JSON.stringify(oTabs)); store.set('vael.noteEdTabs', JSON.stringify([...edTabs])); };
const activeNoteTab = () => nEdit ? (nEdit.id || NEW_TAB) : !$('reader').hidden ? current : null;
function addNoteTab(id){
  if (!oTabs.includes(id)){
    const at = oTabs.indexOf(activeNoteTab());
    oTabs.splice(at >= 0 ? at + 1 : oTabs.length, 0, id);
    while (oTabs.length > TAB_MAX){ const old = oTabs.find(x => x !== id && !edTabs.has(x)); if (!old) break; oTabs.splice(oTabs.indexOf(old), 1); }
    saveTabs();
  }
}
function dropNoteTab(id){ const i = oTabs.indexOf(id); if (i >= 0) oTabs.splice(i, 1); edTabs.delete(id); saveTabs(); return i; }
function tabTitle(id){
  if (id === NEW_TAB){ if (nEdit && !nEdit.id) return $('edTitle').value.trim() || 'New note'; try { return (JSON.parse(store.get('vael.draft.new') || '{}').t || '').trim() || 'New note'; } catch { return 'New note'; } }
  const n = byId.get(id); return n ? n.title : '';
}
function drawNoteStrip(){
  if (notesLoaded) oTabs = oTabs.filter(id => id === NEW_TAB || (byId.has(id) && !byId.get(id).trashed) || id === current);
  const act = activeNoteTab(), strip = $('noteStrip');
  strip.hidden = !oTabs.length;
  if (!oTabs.length){ strip.innerHTML = ''; return; }
  strip.innerHTML = `<button type="button" class="ot home" data-ot="" aria-current="${!act}" title="All notes"><svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"/></svg><span>All notes</span></button>`
    + oTabs.map(id => {
      const t = tabTitle(id), dot = edTabs.has(id) || (id === act && noteDirty()), armed = tabCloseArmed === id;
      return `<span class="ot${id === act ? ' on' : ''}"><button type="button" class="otl" data-ot="${esc(id)}" aria-current="${id === act}" title="${esc(t)}">${dot ? '<i class="dot" title="Unsaved changes"></i>' : ''}<span>${esc(t)}</span></button><button type="button" class="otx${armed ? ' armed' : ''}" data-otx="${esc(id)}" aria-label="Close ${esc(t)}">${armed ? 'Discard?' : '×'}</button></span>`;
    }).join('');
  const on = strip.querySelector('.ot.on'); if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  markCurrentRow();
}
// On a computer the list stays beside the open note, so the open note is highlighted in it.
function markCurrentRow(){
  const id = nEdit ? nEdit.id : !$('reader').hidden ? current : null;
  for (const b of document.querySelectorAll('#noteList [data-nid]')) b.setAttribute('aria-current', String(b.dataset.nid === id));
}

// ---------- phone / computer layout ----------
// shell.js sets html[data-mode] to "phone" or "computer" and fires vael:mode when it changes. The CSS does most of
// the work; these few pieces move: on a computer the open-note tabs sit above the reading column, and the NPC sheet
// docks inside the NPC screen instead of covering the whole window.
const isComputer = () => document.documentElement.getAttribute('data-mode') === 'computer';
function placeForMode(){
  const strip = $('noteStrip'), sheet = $('sheet');
  if (isComputer()){ if (strip.parentElement !== $('nread')) $('nread').prepend(strip); if (sheet.parentElement !== $('v-npcs')) $('v-npcs').appendChild(sheet); }
  else { if (strip.parentElement !== $('v-notes')) $('v-notes').prepend(strip); if (sheet.parentElement !== document.body) $('scrim').after(sheet); }
  graphChanged();
}
window.addEventListener('vael:mode', placeForMode);
// Keyboard on a computer: / searches the notes, Alt+1 to Alt+4 switch screens.
document.addEventListener('keydown', e => {
  const typing = e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"]');
  if (e.altKey && !e.ctrlKey && !e.metaKey && /^[1-5]$/.test(e.key)){ const v = ['notes', 'npcs', 'graph', 'chat', 'island'][Number(e.key) - 1]; e.preventDefault(); showView(v); return; }
  if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey && !$('v-notes').hidden){ e.preventDefault(); if (!isComputer() && !$('reader').hidden && !nEdit) closeReader(); $('noteSearch').focus(); $('noteSearch').select(); }
});
// Leave the note being edited without losing anything: its text stays as a draft and the tab remembers it.
function parkNoteEdit(){
  if (!nEdit) return true;
  const key = nEdit.id || NEW_TAB;
  if (noteDirty()){ store.set(draftKey(), edSnap()); edTabs.add(key); }
  else { store.set(draftKey(), ''); edTabs.delete(key); if (key === NEW_TAB) dropNoteTab(NEW_TAB); }
  saveTabs(); stopEdit(); return true;
}
function activateNoteTab(id){
  tabCloseArmed = '';
  if (id === activeNoteTab()){ drawNoteStrip(); return; }
  parkNoteEdit();
  if (!id){ closeReader(); return; }
  if (id === NEW_TAB){ if (notesReadOnly || !notesCol){ dropNoteTab(NEW_TAB); drawNoteStrip(); return; } current = null; startEdit(null, null); return; }
  const n = byId.get(id); if (!n) return;
  stack = stack.filter(x => x !== id); stack.push(id);
  if (edTabs.has(id) && !n.trashed && !notesReadOnly && notesCol){ current = id; startEdit(n); } else showNote(n);
}
function closeNoteTab(id){
  const act = activeNoteTab(), unsaved = edTabs.has(id) || (id === act && noteDirty());
  if (unsaved && tabCloseArmed !== id){ tabCloseArmed = id; drawNoteStrip(); setNoteMsg('This tab has unsaved changes. Tap Discard? to close it and drop them.', 'err'); return; }
  tabCloseArmed = '';
  if (id === act && nEdit){ store.set(draftKey(), ''); stopEdit(); }
  else if (edTabs.has(id)) store.set('vael.draft.' + (id === NEW_TAB ? 'new' : id), '');
  const i = dropNoteTab(id); stack = stack.filter(x => x !== id);
  if (id === act){ const next = oTabs[Math.min(i, oTabs.length - 1)]; if (next) activateNoteTab(next); else closeReader(); }
  else drawNoteStrip();
  setNoteMsg('');
}
$('noteStrip').addEventListener('click', e => {
  const x = e.target.closest('[data-otx]'); if (x){ closeNoteTab(x.dataset.otx); return; }
  const b = e.target.closest('[data-ot]'); if (b) activateNoteTab(b.dataset.ot);
});
// Middle-click a tab to close it, the way browsers do.
$('noteStrip').addEventListener('auxclick', e => { const b = e.target.closest('[data-ot]'); if (e.button === 1 && b && b.dataset.ot){ e.preventDefault(); closeNoteTab(b.dataset.ot); } });

// ---------- editing ----------
const ta = $('edBody');
let nEdit = null, nBase = '', nSaving = false, nBackArmed = false, nTrashArmed = false, nPreview = false, draftTimer = 0, histCache = [];
function setNoteMsg(text, kind){ const m = $('noteMsg'); m.textContent = text; m.className = 'smsg' + (kind ? ' ' + kind : ''); }
// The Status line ("Status: Draft") is picked from a box instead of typed, and put back on top when saving.
const STATUSES = ['Draft', 'Canon', 'Future scope', 'Archived'];
function splitStatus(body){ const m = /^Status:[ \t]*(.*)(\r?\n|$)/.exec(body); return m ? { st: m[1].trim(), text: body.slice(m[0].length).replace(/^(\r?\n)+/, '') } : { st: '', text: body }; }
function fillStatus(st){
  const opts = STATUSES.slice(); if (st && !opts.includes(st)) opts.unshift(st);
  $('edStatus').innerHTML = opts.map(o => `<option value="${esc(o)}">${esc(o.length > 44 ? o.slice(0, 42) + '…' : o)}</option>`).join('') + '<option value="">No status</option>';
  $('edStatus').value = st;
}
const edBody = () => { const st = $('edStatus').value; return st ? `Status: ${st}\n\n${ta.value}` : ta.value; };
function setEdBody(body){ const { st, text } = splitStatus(String(body || '')); fillStatus(st); ta.value = text; }
const edSnap = () => JSON.stringify({ t: $('edTitle').value.trim(), f: $('edFolder').value, b: edBody(), v: visValue() });
// ---------- who can see a note (owner only) ----------
// visibleTo is null for "everyone on the team", or a list of member ids. The owner always sees every note, and the
// database enforces it: people who aren't on the list never receive the note at all.
const LOCK = '<svg class="lock" viewBox="0 0 24 24" aria-label="Private"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
const isOwner = () => !!(window.vaelMe && window.vaelMe() && window.vaelMe().role === 'owner');
const memberList = () => (window.vaelMembers ? window.vaelMembers() : []);
const ROLE_NAME = { owner: 'owner', editor: 'writer', viewer: 'reader' };
function visText(v){
  const me = window.vaelMe ? window.vaelMe() : null, names = v.map(id => (memberList().find(m => m.id === id) || {}).name).filter(Boolean);
  if (!isOwner()) return 'Private: only some of the team can see this note' + (me && v.includes(me.id) ? ', and you are one of them.' : '.');
  return names.length ? `Private: only you and ${names.join(', ')} can see this note.` : 'Private: only you can see this note.';
}
let visSel = null;   // the picker's current value while editing
function visValue(){ return visSel ? visSel.slice().sort() : null; }
function fillVis(v){
  visSel = Array.isArray(v) ? v.slice() : null;
  $('edVis').hidden = !isOwner();
  if (isOwner()) drawVis();
}
function drawVis(){
  const some = !!visSel;
  for (const b of $('edVis').querySelectorAll('[data-vis]')) b.setAttribute('aria-pressed', String((b.dataset.vis === 'some') === some));
  const others = memberList().filter(m => m.role !== 'owner').sort((a, b) => (a.role === 'editor' ? 0 : 1) - (b.role === 'editor' ? 0 : 1) || a.name.localeCompare(b.name));
  $('edVisPeople').hidden = !some;
  $('edVisPeople').innerHTML = others.map(m => `<label class="check"><input type="checkbox" data-vm="${esc(m.id)}"${visSel && visSel.includes(m.id) ? ' checked' : ''}><span>${esc(m.name)} <small>${ROLE_NAME[m.role] || m.role}</small></span></label>`).join('') || '<p class="hint">Nobody else is on the team yet.</p>';
  $('edVisHint').textContent = !some ? 'Everyone on the team can find and read this note.'
    : visSel.length ? `Only you and the ${visSel.length} ${visSel.length === 1 ? 'person' : 'people'} ticked can find or open it. To everyone else it doesn't exist, and links to it show as not written yet.`
    : 'Only you can see it. Tick people to share it with them.';
}
$('edVis').addEventListener('click', e => { const b = e.target.closest('[data-vis]'); if (!b) return; visSel = b.dataset.vis === 'some' ? (visSel || []) : null; drawVis(); afterEdit(); });
$('edVisPeople').addEventListener('change', e => { const c = e.target.closest('[data-vm]'); if (!c || !visSel) return; visSel = visSel.filter(x => x !== c.dataset.vm); if (c.checked) visSel.push(c.dataset.vm); drawVis(); afterEdit(); });
const noteDirty = () => !!nEdit && edSnap() !== nBase;
const draftKey = () => 'vael.draft.' + (nEdit && nEdit.id ? nEdit.id : 'new');
function resetNoteArms(){ nBackArmed = false; nTrashArmed = false; $('backLbl').textContent = nEdit ? 'Cancel' : 'Back'; $('trashBtn').textContent = 'Move to trash'; $('trashBtn').classList.remove('armed'); }
function autoGrow(){ const pane = $('readerPane'), top = pane.scrollTop; ta.style.height = 'auto'; ta.style.height = (ta.scrollHeight + 4) + 'px'; pane.scrollTop = top; }
function fillFolders(value){
  const set = new Set(GROUPS.flatMap(g => g.folders)); for (const n of NOTES) if (n.folder) set.add(n.folder); if (value) set.add(value);
  const list = [...set].sort((a, b) => GROUPS.indexOf(groupOfFolder(a)) - GROUPS.indexOf(groupOfFolder(b)) || a.localeCompare(b));
  $('edFolder').innerHTML = list.map(f => `<option value="${esc(f)}">${esc(groupOfFolder(f).name)} · ${esc(f)}</option>`).join('');
  $('edFolder').value = value || list[0];
}
function setPreview(on){
  nPreview = on; $('prevBtn').setAttribute('aria-pressed', String(on)); $('writeBtn').setAttribute('aria-pressed', String(!on));
  $('edBodyWrap').hidden = on; $('edPreview').hidden = !on; $('sugg').hidden = true;
  for (const b of document.querySelectorAll('.edtools [data-fmt], #edStyle')) b.disabled = on;
  if (on){ $('edPreview').innerHTML = renderMd(ta.value) || '<p class="sub">Nothing to preview yet.</p>'; mountZurivel($('edPreview')); } else { autoGrow(); edState(); }
}
function startEdit(n, preset){
  const g = GROUPS.find(x => x.id === group);
  nEdit = { id: n ? n.id : null, base: n ? n.updatedAt : '', createdAt: n ? n.createdAt : '' };
  $('edTitle').value = n ? n.title : (preset && preset.title) || '';
  fillFolders(n ? n.folder : (preset && preset.folder) || (g ? g.folders[0] : 'Story & Lore'));
  setEdBody(n ? n.body : NEW_BODY); fillVis(n ? n.visibleTo : null);
  nBase = edSnap();
  setNoteMsg('');
  const saved = store.get(draftKey());
  if (saved) try { const d = JSON.parse(saved); if (d && typeof d.b === 'string' && JSON.stringify({ t: d.t, f: d.f, b: d.b, v: 'v' in d ? d.v : visValue() }) !== nBase){ $('edTitle').value = d.t || ''; if (d.f) fillFolders(d.f); setEdBody(d.b); if ('v' in d) fillVis(d.v); setNoteMsg('Your unsaved changes from this device are back. Tap Save to keep them, or Cancel to drop them.', ''); } } catch {}
  addNoteTab(n ? n.id : NEW_TAB);
  $('reader').hidden = false; $('readerBody').hidden = true; $('editor').hidden = false;
  $('editBtn').hidden = true; $('saveNoteBtn').hidden = false; $('saveNoteBtn').disabled = false;
  $('readerCrumb').textContent = n ? 'Editing' : 'New note'; $('readerBack').hidden = false;
  $('trashBtn').hidden = !n; $('histBtn').hidden = !n; $('histList').hidden = true;
  resetNoteArms(); setPreview(false);
  $('readerPane').scrollTop = 0;
  if (!n && !$('edTitle').value) $('edTitle').focus();
  drawNoteStrip();
}
function stopEdit(){ nEdit = null; clearTimeout(draftTimer); $('sugg').hidden = true; $('editor').hidden = true; $('saveNoteBtn').hidden = true; resetNoteArms(); }
let stripTimer = 0;
function afterEdit(){
  autoGrow(); noteSugg.draw(); edState();
  if (nBackArmed || nTrashArmed){ resetNoteArms(); setNoteMsg(''); }
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => { if (nEdit) store.set(draftKey(), noteDirty() ? edSnap() : ''); }, 500);
  clearTimeout(stripTimer); stripTimer = setTimeout(drawNoteStrip, 300);   // the unsaved dot and a new note's title
}
$('editBtn').addEventListener('click', () => { const n = byId.get(current); if (n) startEdit(n); });
$('newNoteBtn').addEventListener('click', () => { parkNoteEdit(); stack = []; current = null; startEdit(null, null); });
$('editor').addEventListener('submit', e => e.preventDefault());
$('edTitle').addEventListener('input', afterEdit);
$('edFolder').addEventListener('input', afterEdit);
$('edStatus').addEventListener('input', afterEdit);
ta.addEventListener('input', afterEdit);
ta.addEventListener('click', () => { noteSugg.draw(); edState(); });
ta.addEventListener('keyup', e => { if ((e.key || '').startsWith('Arrow') || e.key === 'Home' || e.key === 'End'){ noteSugg.draw(); edState(); } });
document.addEventListener('selectionchange', () => { if (document.activeElement === ta) edState(); });
$('prevBtn').addEventListener('click', () => setPreview(true));
$('writeBtn').addEventListener('click', () => setPreview(false));

// Replace part of a text box the way typing would, so Undo (Ctrl+Z, or the Undo button) can take it back.
function replaceIn(el, start, end, text, selA, selB){
  el.focus(); el.setSelectionRange(start, end);
  let ok = false; try { ok = document.execCommand('insertText', false, text); } catch {}
  if (!ok || el.value.slice(start, start + text.length) !== text) el.setRangeText(text, start, end, 'end');
  if (selA != null) el.setSelectionRange(selA, selB == null ? selA : selB);
}

// [[ suggestions: shown under the toolbar (or under an NPC sheet's text box) while the caret sits in an unfinished link.
// They offer notes and NPCs; an NPC is linked by name, or by job when it has no name.
function linkSuggestions(q, opt){
  const lq = q.trim().toLowerCase();
  const notes = liveNotes().filter(n => n.id !== opt.noteId && (!lq || n.title.toLowerCase().includes(lq)))
    .map(n => ({ t: n.title, k: groupOf(n).name, s: n.title.toLowerCase().startsWith(lq) ? 2 : 1, up: n.updatedAt, npc: false }));
  const npcs = NPCX.list.filter(r => r.id !== opt.npcId).map(r => ({ r, t: npcLinkName(r) })).filter(x => x.t)
    .filter(x => !lq || [x.t, x.r.name, x.r.role, x.r.place, x.r.job].join(' ').toLowerCase().includes(lq))
    .map(({ r, t }) => ({ t, k: 'NPC' + (npcName(r) && npcRole(r) ? ' · ' + npcRole(r) : '') + (npcPlace(r) && !t.includes('(') ? ' · ' + npcPlace(r) : ''), s: t.toLowerCase().startsWith(lq) || npcRole(r).toLowerCase().startsWith(lq) ? 2 : 1, up: String(r.updatedAt || ''), npc: true }));
  const pref = opt.prefer === 'npc' ? x => x.npc : x => !x.npc;
  const all = notes.concat(npcs).sort((a, b) => (b.s - a.s) || (lq ? 0 : (pref(b) - pref(a)) || b.up.localeCompare(a.up)) || a.t.localeCompare(b.t));
  return all.slice(0, 8);
}
function makeSugg(box, opts){
  const S = { el: null, ctx: null, first: '' };
  S.ctxOf = el => {
    const pos = el.selectionStart; if (pos !== el.selectionEnd) return null;
    const before = el.value.slice(0, pos), i = before.lastIndexOf('[['); if (i < 0) return null;
    const q = before.slice(i + 2); if (/[\]\n|#]/.test(q) || q.length > 60) return null;
    return { start: i, pos, q };
  };
  S.draw = () => {
    S.first = '';
    const c = S.el && opts.active() ? S.ctxOf(S.el) : null; S.ctx = c;
    if (!c){ box.hidden = true; return; }
    const o = opts.exclude(), list = linkSuggestions(c.q, o), q = c.q.trim();
    const exact = q && resolveLink(q);
    S.first = list[0] ? list[0].t : '';
    box.innerHTML = list.map((x, i) => `<button type="button" data-pick="${esc(x.t)}"${i ? '' : ' class="act"'}><span>${x.npc ? '<i class="npcdot" aria-hidden="true"></i>' : ''}${esc(x.t)}</span><small>${esc(x.k)}</small></button>`).join('')
      + (q && !exact ? `<button type="button" data-pick="${esc(q)}"><span>Link “${esc(q)}”</span><small>not written yet</small></button>` : '')
      + (!list.length && !q ? '<div class="sempty">Start typing a note title, an NPC name or a job.</div>' : '');
    box.hidden = !box.innerHTML;
  };
  S.pick = title => {
    const c = S.ctx, el = S.el; if (!c || !el) return;
    let end = c.pos; if (el.value.slice(end, end + 2) === ']]') end += 2;
    const text = '[[' + title + ']]';
    replaceIn(el, c.start, end, text, c.start + text.length);
    box.hidden = true; opts.changed && opts.changed();
  };
  box.addEventListener('pointerdown', e => e.preventDefault());
  box.addEventListener('click', e => { const b = e.target.closest('[data-pick]'); if (b) S.pick(b.dataset.pick); });
  return S;
}
const noteSugg = makeSugg($('sugg'), { active: () => !!nEdit && !nPreview, exclude: () => ({ noteId: nEdit && nEdit.id, prefer: 'note' }), changed: afterEdit });
noteSugg.el = ta;
ta.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$('sugg').hidden){ $('sugg').hidden = true; e.stopPropagation(); return; }
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const k = e.key.toLowerCase(), map = { b: 'b', i: 'i', k: 'link' };
  if (map[k] && !e.shiftKey){ e.preventDefault(); fmt(map[k]); }
});
$('editor').addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's'){ e.preventDefault(); saveNote(); } });

// ---------- toolbar ----------
// Line tools (style, lists) work on every line the selection touches. Bold and italic wrap the selection, or the
// word under the caret, and tapping them again takes the marks off.
function lineSpan(el){
  const v = el.value, s = el.selectionStart, e = el.selectionEnd, a = v.lastIndexOf('\n', s - 1) + 1;
  let b = v.indexOf('\n', e > s && v[e - 1] === '\n' ? e - 1 : e); if (b < 0) b = v.length;
  return { a, b, lines: v.slice(a, b).split('\n') };
}
function setLines(fn){
  const { a, b, lines } = lineSpan(ta), one = ta.selectionStart === ta.selectionEnd, text = fn(lines).join('\n');
  replaceIn(ta, a, b, text, one ? a + text.length : a, a + text.length);
}
const listKind = l => /^\s*[-*+] \[[ xX]\] /.test(l) ? 'task' : /^\s*[-*+] /.test(l) ? 'ul' : /^\s*\d+[.)] /.test(l) ? 'ol' : '';
const LIST_RE = /^(\s*)(?:[-*+] \[[ xX]\] |[-*+] |\d+[.)] )?/;
const lineStyle = l => /^##? /.test(l) ? 'h2' : /^#{3,6} /.test(l) ? 'h3' : /^> ?/.test(l) ? 'q' : 'p';
function edState(){
  if (!nEdit || nPreview) return;
  const { lines } = lineSpan(ta), l = lines[0] || '';
  $('edStyle').value = lineStyle(l);
  for (const k of ['ul', 'ol', 'task']){ const b = document.querySelector(`.edtools [data-fmt="${k}"]`); if (b) b.setAttribute('aria-pressed', String(listKind(l) === k)); }
}
function wrapMark(m){
  const v = ta.value; let s = ta.selectionStart, e = ta.selectionEnd;
  while (e > s && /\s/.test(v[e - 1])) e--; while (s < e && /\s/.test(v[s])) s++;
  if (s === e){
    const L = (/[\p{L}\p{N}'’_-]*$/u.exec(v.slice(0, s)) || [''])[0].length, R = (/^[\p{L}\p{N}'’_-]*/u.exec(v.slice(s)) || [''])[0].length;
    s -= L; e += R;
  }
  const sel = v.slice(s, e);
  let l = 0; while (s - l - 1 >= 0 && v[s - l - 1] === '*') l++;
  let r = 0; while (e + r < v.length && v[e + r] === '*') r++;
  const has = m === '**' ? l >= 2 && r >= 2 && l !== 4 : l % 2 === 1 && r % 2 === 1;
  if (sel && has){ replaceIn(ta, s - m.length, e + m.length, sel, s - m.length, e - m.length); return; }
  if (!sel){ replaceIn(ta, s, e, m + m, s + m.length); return; }
  replaceIn(ta, s, e, m + sel + m, s + m.length, e + m.length);
}
function fmt(kind){
  if (kind === 'b' || kind === 'i') wrapMark(kind === 'b' ? '**' : '*');
  else if (kind === 'ul' || kind === 'ol' || kind === 'task'){
    setLines(lines => {
      const filled = lines.filter(l => l.trim()), all = filled.length > 0 && filled.every(l => listKind(l) === kind);
      let i = 0;
      return lines.map(l => {
        if (!l.trim() && lines.length > 1) return l;
        const m = LIST_RE.exec(l), ind = m[1], rest = l.slice(m[0].length).replace(/^(#{1,6} |> ?)/, '');
        if (all) return ind + rest;
        i++; return ind + (kind === 'ul' ? '- ' : kind === 'task' ? '- [ ] ' : i + '. ') + rest;
      });
    });
  } else if (kind === 'table'){
    const v = ta.value, p = ta.selectionEnd, eol = v.indexOf('\n', p) < 0 ? v.length : v.indexOf('\n', p);
    const lineHas = v.slice(v.lastIndexOf('\n', p - 1) + 1, eol).trim() !== '';
    const head = (lineHas ? '\n\n' : (eol > 0 && v[eol - 1] !== '\n' && v.slice(0, eol).trim() ? '\n' : ''));
    const tbl = '| Column | Column | Column |\n|---|---|---|\n|  |  |  |\n';
    const at = lineHas ? eol : v.lastIndexOf('\n', p - 1) + 1;
    replaceIn(ta, at, at, head + tbl, at + head.length + 2, at + head.length + 8);
  } else if (kind === 'link'){
    const s = ta.selectionStart, e = ta.selectionEnd, sel = ta.value.slice(s, e).trim();
    replaceIn(ta, s, e, '[[' + sel, s + 2 + sel.length);
  } else if (kind === 'undo' || kind === 'redo'){
    ta.focus(); try { document.execCommand(kind); } catch {}
  }
  afterEdit();
}
$('edStyle').addEventListener('change', () => {
  const v = $('edStyle').value;
  setLines(lines => lines.map(l => { if (!l.trim() && lines.length > 1) return l; const rest = l.replace(/^(#{1,6} |> ?)/, ''); return (v === 'h2' ? '## ' : v === 'h3' ? '### ' : v === 'q' ? '> ' : '') + rest; }));
  afterEdit();
});
document.querySelector('.edtools').addEventListener('pointerdown', e => { if (e.target.closest('button[data-fmt]')) e.preventDefault(); });
document.querySelector('.edtools').addEventListener('click', e => {
  const h = e.target.closest('[data-help]'); if (h){ openHelp(h.dataset.help); return; }
  const b = e.target.closest('[data-fmt]'); if (b && !b.disabled) fmt(b.dataset.fmt);
});
// Return picks the top suggestion, and continues or ends a list.
ta.addEventListener('beforeinput', e => {
  if (e.inputType !== 'insertLineBreak' && e.inputType !== 'insertParagraph') return;
  if (!$('sugg').hidden && noteSugg.first && noteSugg.ctx){ e.preventDefault(); noteSugg.pick(noteSugg.first); return; }
  const s = ta.selectionStart; if (s !== ta.selectionEnd) return;
  const v = ta.value, ls = v.lastIndexOf('\n', s - 1) + 1, m = /^(\s*)(- \[[ xX]\] |[-*] |(\d+)\. )(.*)$/.exec(v.slice(ls, s));
  if (!m) return;
  e.preventDefault();
  if (!m[4].trim()) replaceIn(ta, ls, s, '', ls);
  else { const t = '\n' + m[1] + (m[3] ? (Number(m[3]) + 1) + '. ' : m[2].startsWith('- [') ? '- [ ] ' : m[2]); replaceIn(ta, s, s, t, s + t.length); }
  afterEdit();
});

// ---------- saving ----------
const linkRe = name => new RegExp('\\[\\[\\s*' + escRe(name) + '\\s*((?:#[^\\]|\\n]*)?(?:\\\\?\\|[^\\]\\n]*)?)\\]\\]', 'gi');
// After a rename, rewrite [[old]] links in other notes and on NPC sheets. Returns how many were changed.
async function relink(oldTitle, newTitle, selfId){
  const re = linkRe(oldTitle);
  let count = 0;
  if (notesCol) for (const o of NOTES.slice()){
    if (o.id === selfId) continue;
    const nb = o.body.replace(re, (_, rest) => '[[' + newTitle + rest + ']]');
    if (nb !== o.body){ await notesCol.doc(o.id).update({ body: nb }); applyLocal({ id: o.id, body: nb }); count++; }
  }
  return count + await relinkNpcs(re, newTitle, selfId);
}
async function relinkNpcs(re, newName, skipId){
  if (!col) return 0;
  let count = 0;
  for (const r of NPCX.list.slice()){
    if (r.id === skipId) continue;
    const ch = {};
    for (const [k, v] of Object.entries(r)) if (typeof v === 'string' && !NPC_LINK_SKIP.has(k)){ const nv = v.replace(re, (_, rest) => '[[' + newName + rest + ']]'); if (nv !== v) ch[k] = nv; }
    if (Object.keys(ch).length){ try { await col.doc(r.id).update(ch); count++; } catch {} }
  }
  return count;
}
async function pruneHistory(id){
  try { const snap = await notesCol.doc(id).collection('history').orderBy('replacedAt', 'desc').limit(60).get(); for (const d of snap.docs.slice(20)) await notesCol.doc(id).collection('history').doc(d.id).delete(); } catch {}
}
async function saveNote(){
  if (nSaving || !nEdit || !notesCol) return;
  const title = $('edTitle').value.trim().replace(/\s+/g, ' '), folder = $('edFolder').value, body = edBody().replace(/\r\n/g, '\n').replace(/\s+$/, '') + '\n';
  if (!title){ setNoteMsg('Give the note a title before saving.', 'err'); $('edTitle').focus(); return; }
  if (/[\[\]|#^\\]/.test(title)){ setNoteMsg('A title can\'t contain [ ] | # ^ or \\, because links use them.', 'err'); $('edTitle').focus(); return; }
  const clash = byTitle.get(title.toLowerCase());
  if (clash && clash.id !== nEdit.id){ setNoteMsg(`A note called “${clash.title}” already exists. Pick another title.`, 'err'); $('edTitle').focus(); return; }
  const old = nEdit.id ? byId.get(nEdit.id) : null, now = new Date().toISOString();
  let id = nEdit.id;
  if (!id){ id = slugify(title) || 'note'; if (byId.has(id)) id += '-' + Date.now().toString(36); }
  nSaving = true; $('saveNoteBtn').disabled = true; $('saveNoteBtn').textContent = 'Saving…';
  try {
    const ref = notesCol.doc(id);
    if (old && sigOf(old) !== sigOf({ title, folder, body, trashed: old.trashed }))
      await ref.collection('history').doc('h-' + now.replace(/[^0-9TZ]/g, '')).set({ title: old.title, folder: old.folder, body: old.body, savedAt: old.updatedAt || now, replacedAt: now });
    const doc = { title, folder, body, createdAt: (old && old.createdAt) || now, updatedAt: now };
    if (isOwner()) doc.visibleTo = visValue();
    if (old && old.trashed) doc.trashed = true;
    await ref.set(doc);
    store.set(draftKey(), '');
    applyLocal({ id, ...doc });
    const moved = old && old.title !== title ? await relink(old.title, title, id) : 0;
    const isNew = !old;
    edTabs.delete(isNew ? NEW_TAB : id);
    if (isNew){ const ti = oTabs.indexOf(NEW_TAB); if (ti >= 0) oTabs[ti] = id; }
    saveTabs();
    stopEdit(); refreshLists();
    if (isNew) stack.push(id);
    showNote(byId.get(id));
    setNoteMsg(moved ? `Saved. Updated the links in ${moved} other note${moved === 1 ? '' : 's'} and NPC sheet${moved === 1 ? '' : 's'}.` : 'Saved.', 'ok');
    if (old) pruneHistory(id);
  } catch (e) {
    const c = e && e.code;
    setNoteMsg(c === 'invalid_argument' ? 'This page is read-only for you, so the note was not saved. Your text is kept as a draft on this device. Ask Judah for Editor access.'
      : c === 'quota_exceeded' ? 'The notes database is full. Delete some old notes from the trash and try again.'
      : 'Could not save right now. Check your connection and tap Save again. Your text is kept as a draft on this device.', 'err');
    store.set(draftKey(), edSnap());
  } finally { nSaving = false; $('saveNoteBtn').disabled = false; $('saveNoteBtn').textContent = 'Save'; }
}
$('saveNoteBtn').addEventListener('click', saveNote);
$('readerBack').addEventListener('click', () => {
  if (!nEdit){ goBack(); return; }
  if (noteDirty() && !nBackArmed){ nBackArmed = true; $('backLbl').textContent = 'Discard?'; setNoteMsg('You have unsaved changes. Tap Discard? to drop them, or Save.', 'err'); return; }
  const id = nEdit.id; store.set(draftKey(), ''); stopEdit(); setNoteMsg('');
  if (id) edTabs.delete(id); else dropNoteTab(NEW_TAB);
  saveTabs();
  const n = id ? byId.get(id) : null;
  if (n) showNote(n); else if (stack.length && byId.get(stack[stack.length - 1])) showNote(byId.get(stack[stack.length - 1])); else closeReader();
});

// ---------- history, trash ----------
$('histBtn').addEventListener('click', async () => {
  const box = $('histList'); if (!box.hidden){ box.hidden = true; return; }
  if (!nEdit || !nEdit.id) return;
  box.hidden = false; box.innerHTML = '<div class="row"><span class="t muted">Loading earlier versions…</span></div>';
  try {
    const snap = await notesCol.doc(nEdit.id).collection('history').orderBy('replacedAt', 'desc').limit(20).get();
    histCache = snap.docs.map(d => d.data());
    box.innerHTML = histCache.map((h, i) => `<button type="button" class="row" data-h="${i}"><span class="t">${esc(fmtDateTime(h.savedAt))}</span><span class="r"><span class="tag">Load</span></span><span class="s">${esc(plain(h.body || '').slice(0, 140))}</span></button>`).join('')
      || '<div class="row"><span class="t muted">No earlier versions yet. One is kept every time this note is saved.</span></div>';
  } catch { box.innerHTML = '<div class="row"><span class="t muted">Earlier versions could not be loaded.</span></div>'; }
});
$('histList').addEventListener('click', e => {
  const b = e.target.closest('[data-h]'); if (!b) return; const h = histCache[Number(b.dataset.h)]; if (!h) return;
  $('edTitle').value = h.title || $('edTitle').value; if (h.folder) fillFolders(h.folder); setEdBody(h.body || '');
  setPreview(false); afterEdit(); $('histList').hidden = true; $('readerPane').scrollTop = 0;
  setNoteMsg(`Loaded the version from ${fmtDateTime(h.savedAt)}. Tap Save to bring it back, or Cancel to keep the current one.`, '');
});
$('trashBtn').addEventListener('click', async () => {
  if (!nEdit || !nEdit.id || !notesCol) return;
  const n = byId.get(nEdit.id); if (!n) return;
  if (!nTrashArmed){
    const back = liveNotes().filter(o => o.id !== n.id && o.out.includes(n.title.toLowerCase())).length;
    nTrashArmed = true; $('trashBtn').textContent = 'Yes, move to trash'; $('trashBtn').classList.add('armed');
    setNoteMsg((back ? `${back} note${back === 1 ? ' links' : 's link'} here, and those links will show as missing. ` : '') + 'Tap again to move this note to the trash. You can restore it from the Trash tab.', 'err'); return;
  }
  $('trashBtn').disabled = true;
  try {
    await notesCol.doc(n.id).update({ trashed: true, trashedAt: new Date().toISOString() });
    store.set(draftKey(), ''); applyLocal({ id: n.id, trashed: true }); stopEdit(); dropNoteTab(n.id); stack = stack.filter(x => x !== n.id); stack.push(n.id); refreshLists(); goBack();
  } catch { setNoteMsg('Could not move the note to the trash. Try again.', 'err'); resetNoteArms(); }
  finally { $('trashBtn').disabled = false; }
});
async function restoreNote(){
  const n = byId.get(current); if (!n || !notesCol) return;
  if (byTitle.has(n.title.toLowerCase())){ setNoteMsg(`Another note is now called “${n.title}”. Rename that one first, then restore this.`, 'err'); return; }
  try { await notesCol.doc(n.id).update({ trashed: false }); applyLocal({ id: n.id, trashed: false }); refreshLists(); showNote(byId.get(n.id)); setNoteMsg('Restored.', 'ok'); }
  catch { setNoteMsg('Could not restore the note. Try again.', 'err'); }
}
async function purgeNote(btn){
  const n = byId.get(current); if (!n || !notesCol) return;
  if (!btn.classList.contains('armed')){ btn.classList.add('armed'); btn.textContent = 'Really delete?'; setNoteMsg('This removes the note and its history for good. It cannot be undone.', 'err'); return; }
  btn.disabled = true;
  try {
    const ref = notesCol.doc(n.id), snap = await ref.collection('history').limit(100).get();
    for (const d of snap.docs) await ref.collection('history').doc(d.id).delete();
    await ref.delete();
    setNotes(rawNotes.filter(x => x.id !== n.id)); dropNoteTab(n.id); refreshLists(); goBack();
  } catch { setNoteMsg('Could not delete the note. Try again.', 'err'); btn.disabled = false; }
}

// ---------- help ----------
// The "?" in the top bar (and next to the editing tools) opens this guide. The "You type / You see" examples are
// rendered by the same code that shows notes, so they always match what a note really looks like.
const helpEx = rows => `<div class="tbl"><table class="hx"><thead><tr><th>You type</th><th>You see</th></tr></thead><tbody>${rows.map(([md, tip]) => `<tr><td><code>${esc(md).replace(/\n/g, '<br>')}</code>${tip ? `<small>${tip}</small>` : ''}</td><td class="prose">${renderMd(md)}</td></tr>`).join('')}</tbody></table></div>`;
// The guide is written for the layout in use: "click" and the sidebar on a computer, "tap" and the bottom bar on a
// phone. hx() gives the words for the current layout; each topic is built when it's shown, and again if the layout changes.
const hx = () => { const pc = isComputer(); return { pc, tap: pc ? 'click' : 'tap', Tap: pc ? 'Click' : 'Tap' }; };
const HELP = [
  ['start', 'Getting around', () => { const { pc, tap, Tap } = hx(); return `
<p>Vael Notes keeps the design notes, the NPC roster and the island map in one place. Everything saves for the whole team as soon as you ${tap} <b>Save</b>.</p>
<h3>${pc ? 'The sidebar' : 'The tabs at the bottom'}</h3>
<ul>
<li><b>Notes:</b> the design notes, sorted into groups (Canon, Game design, Combat, Magic and so on). <b>Recent</b> shows what changed last, and the search box looks through every note.${pc ? ' The list stays on the left and the note you open shows beside it.' : ''}</li>
<li><b>NPCs:</b> everyone on the island. Each NPC has a character sheet${pc ? ', which opens beside the roster' : ''}.</li>
<li><b>Graph:</b> a map of how notes and NPCs link to each other.</li>
<li><b>Chat:</b> a conversation for the whole team and a private one with each person, with links to notes and NPCs. A red number shows messages you haven't read.</li>
<li><b>Island:</b> the to-scale plan of Vael Island.</li>
</ul>
${pc ? '<p>Shortcuts: <kbd>/</kbd> jumps to the note search, and <kbd>Alt</kbd>+<kbd>1</kbd> to <kbd>5</kbd> switch between Notes, NPCs, Graph, Chat and Island.</p>' : ''}
<h3>Tabs for open notes and NPCs</h3>
<p>Every note you open gets a tab along the top of the ${pc ? 'reading side' : 'Notes screen'}, so you can jump between notes without searching again.${pc ? '' : ' <b>All notes</b> on the left takes you back to the list.'} NPC sheets work the same way: each NPC you open gets a tab at the top of the sheet.</p>
<ul>
<li>${Tap} <b>×</b> on a tab to close it.${pc ? ' A middle click closes it too.' : ''}</li>
<li>A <span class="dotk"></span> dot means that tab has changes you haven't saved. They're kept on this device, and the note or sheet opens straight back into editing when you return to it.</li>
<li>Closing a tab with unsaved changes asks first: ${tap} <b>Discard?</b> to drop them.</li>
</ul>
<p>Open tabs are remembered on this device, so they're still there after you reload.</p>
<h3>${pc ? 'Computer layout' : 'Phone layout'}</h3>
<p>${pc
  ? 'You\'re using the computer layout, which the app picks for a wide window with a mouse or trackpad. On a phone or tablet it switches to the phone layout, with the sections in a bar along the bottom and each note filling the screen.'
  : 'You\'re using the phone layout, which the app picks for touch screens and narrow windows. On a computer it switches to the computer layout, with a sidebar, the note list beside the open note and NPC sheets beside the roster.'}
To choose one yourself, open <b>Settings</b> (the gear) and change <b>Layout</b>.</p>`; }],
  ['writing', 'Writing notes', () => { const { pc, tap, Tap } = hx(); return `
<p>${Tap} <b>Edit</b> on a note, or <b>New note</b> ${pc ? 'under the list' : 'in the list'}. The boxes above the text set the note's <b>Section</b> (which group it's listed in) and its <b>Status</b> (Draft, Canon, Future scope or Archived), which shows as a coloured label.</p>
<h3>The toolbar</h3>
<ul>
<li><b>Text / Section / Heading / Quote:</b> the first box sets what the current line is. A <b>Section</b> becomes a heading you can ${tap} to fold open and shut; a note with three or more sections starts folded. A <b>Heading</b> is a smaller title inside a section.</li>
<li><b>B</b> and <b>I</b> make the selected text bold or italic. With nothing selected they work on the word the cursor is in. ${Tap} again to undo it.</li>
<li>The three list buttons make <b>bullets</b>, a <b>numbered list</b> or a <b>checklist</b>. They work on every line you've selected, and ${tap}ping again turns the list back into plain lines. Press ${pc ? 'Enter' : 'Return'} to start the next item; press it on an empty item to end the list.</li>
<li><b>Table</b> adds a small table to fill in.</li>
<li><b>Link</b> connects a note or an NPC (see the Links tab).</li>
<li><b>Undo</b> and <b>Redo</b> step back and forward through your changes, toolbar changes included.</li>
<li><b>Write / Preview</b> switches between the text and how it will look.</li>
</ul>
${pc ? '<p>Keyboard shortcuts: <kbd>Ctrl</kbd>+<kbd>B</kbd> bold, <kbd>Ctrl</kbd>+<kbd>I</kbd> italic, <kbd>Ctrl</kbd>+<kbd>K</kbd> link, <kbd>Ctrl</kbd>+<kbd>Z</kbd> undo, <kbd>Ctrl</kbd>+<kbd>S</kbd> save.</p>' : ''}
${isOwner() ? '<h3>Private notes</h3><p>Only you, as the owner, see the <b>Who can see this note</b> box when editing. Pick <b>Only people I pick</b> and tick the writers or readers who should have it. Everyone else never receives the note at all: it is not in their list, search or graph, and links to it show as not written yet. A lock marks private notes. You always see every note.</p>' : '<p>A lock on a note means the owner has shared it with only some of the team.</p>'}
<h3>What the marks mean</h3>
<p>The toolbar types these marks for you, but you can type them yourself too:</p>
${helpEx([
  ['## Wallrun', 'a Section'],
  ['### Timings', 'a Heading'],
  ['**bold** and *italic*', ''],
  ['- a bullet\n- another', ''],
  ['1. first\n2. second', ''],
  ['- [ ] to do\n- [x] done', 'type an x in the box to tick it'],
  ['> A quote or an aside.', ''],
  ['| Speed | Time |\n|---|---|\n| 6.6 m/s | 1.5 s |', 'a table'],
  ['---', 'a dividing line'],
])}
<h3>Saving, history and the trash</h3>
<ul>
<li>Nothing is shared until you ${tap} <b>Save</b>${pc ? ' (or press <kbd>Ctrl</kbd>+<kbd>S</kbd>)' : ''}. While you type, a draft is kept on this device, so a closed tab or a dropped connection doesn't lose your text.</li>
<li><b>History</b> lists earlier versions of the note. Load one and ${tap} Save to bring it back.</li>
<li><b>Move to trash</b> hides a note. Restore it from the <b>Trash</b> group, or delete it for good from there.</li>
<li>If someone else saves the same note while you're editing, you'll see a warning. Saving keeps their version in History.</li>
</ul>`; }],
  ['links', 'Links', () => { const { pc, tap, Tap } = hx(); return `
<p>Links connect notes and NPCs to each other. Each one shows up in the reader as a word you can ${tap}, under <b>Connections</b> at the bottom of a note or an NPC sheet, and as a line on the Graph.</p>
<ul>
<li>Type <code>[[</code>, or ${tap} <b>Link</b>${pc ? ' (<kbd>Ctrl</kbd>+<kbd>K</kbd>)' : ''}, and a list of matching notes and NPCs appears. Keep typing to narrow it down, then ${tap} one or press ${pc ? 'Enter' : 'Return'}.</li>
<li><b>Notes</b> are linked by title: <code>${esc('[[Wallrun System]]')}</code>.</li>
<li><b>NPCs</b> are linked by name. An NPC without a name is linked by its job: <code>${esc('[[Innkeeper]]')}</code>. When several NPCs share a name or a job, the place goes in brackets: <code>${esc('[[Guard captain (Port Town)]]')}</code>. The list picks the right form for you.</li>
<li>To show different words, add them after a bar: <code>${esc('[[Wallrun System|wallrunning]]')}</code> shows “wallrunning”.</li>
<li>You can link something that doesn't exist yet. It shows dashed, and ${tap}ping it lets you write that note.</li>
<li>Renaming a note or an NPC updates the links to it everywhere.</li>
</ul>
<h3>Linking NPCs to each other</h3>
<p>On an NPC sheet, type <code>[[</code> in any text box, for example <b>Relationships</b> on the More tab: <code>${esc('Owes money to [[Innkeeper]]. Fears [[Gronek]].')}</code>. You can also ${tap} <b>Link an NPC or note</b> under Connections on the Basics tab. The sheet's Connections list who this NPC links to, and which NPCs and notes mention them.</p>`; }],
  ['npcs', 'NPCs', () => { const { pc, tap, Tap } = hx(); return `
<ul>
<li><b>Overview</b> counts the NPCs by tier and place, and shows how much is written.</li>
<li><b>Write first</b> lists the key characters, one place at a time.</li>
<li><b>Roster</b> lists everyone, with filters for place, job, tier and writing status. <b>Jobs</b> groups them by job.</li>
<li>${Tap} an NPC to open their character sheet${pc ? ' on the right. The roster stays usable beside it, so you can open someone else without closing it' : ''}. Its tabs (Basics, Description, Story, Behavior, Schedule, More) hold everything about them. ${Tap} <b>Save</b>${pc ? ' (or press <kbd>Ctrl</kbd>+<kbd>S</kbd>)' : ''} to keep changes.</li>
<li><b>Close</b>${pc ? ' (or <kbd>Esc</kbd>)' : ''} hides the sheet. Unsaved changes stay with that NPC's tab, marked with a dot, until you save or discard them.</li>
<li><b>Tiers:</b> Key characters get a full backstory, Supporting ones a short bio, and Background NPCs a single line.</li>
</ul>`; }],
  ['graph', 'Graph', () => { const { pc, tap, Tap } = hx(); return `
<p>The Graph shows every note as a dot and every NPC as a square. Each line is a link between them. Dots are coloured by note group, and a dashed dot is something linked but not written yet.</p>
<ul>
<li>${Tap} a dot to see what it connects to. ${Tap} it again, or ${tap} <b>Open</b>, to open it.</li>
<li>${pc ? 'Drag the background to move around, and use the mouse wheel or a trackpad scroll to zoom.' : 'Drag the background to move around, and pinch to zoom.'} Drag a dot to move it.</li>
<li>The buttons at the top show or hide notes and NPCs. NPCs that don't link to anything are hidden at first; turn on <b>Unlinked NPCs</b> to see all of them.</li>
<li><b>Show in graph</b>, at the bottom of a note or an NPC sheet, jumps to that dot.</li>
</ul>`; }],
  ['chat', 'Chat', () => { const { pc, tap, Tap } = hx(); return `
<p>Chat has a <b>Team</b> conversation that everyone reads, readers included, and a private conversation with each person. Use it to ask about a note or an NPC, and link it so others can open it straight from your message.</p>
<h3>Messaging one person</h3>
<p>Pick a name under <b>Direct</b> ${pc ? 'in the list on the left' : 'in the row along the top'}. Only the two of you can read that conversation, and the line above the messages says so. Not even the owner can read other people's direct messages. A red number next to a name counts their messages you haven't read.</p>
<p>To ask one person about a note or an NPC, ${tap} <b>Ask in chat</b>, then pick their name before you send. The link stays in the message box when you switch conversations.</p>
<h3>Writing messages</h3>
<ul>
<li>Type <code>${esc('[[')}</code> in a message, or ${tap} the link button, and pick a note or an NPC from the list, the same way as in a note.</li>
<li>On a note, ${tap} <b>Ask in chat</b> at the bottom; on an NPC sheet, ${tap} <b>Ask in chat</b> on the Basics tab. Chat opens with that note or NPC already linked.</li>
<li>${Tap} a link in a message to open the note or the NPC sheet.</li>
<li>${pc ? 'Press <kbd>Enter</kbd> to send and <kbd>Shift</kbd>+<kbd>Enter</kbd> for a new line.' : 'Tap <b>Send</b> to send. Return starts a new line.'} A message you haven't sent yet is kept on this device.</li>
<li>${pc ? 'Hover over' : 'Under'} your own message ${pc ? 'to' : 'you can'} <b>Edit</b> or <b>Delete</b> it. The owner can delete any message in the Team conversation.</li>
<li>A red number on the Chat tab counts messages you haven't seen yet.</li>
<li>A link to a private note only works for the people it's shared with.</li>
</ul>`; }],
  ['island', 'Island & more', () => { const { pc, tap } = hx(); return `
<ul>
<li><b>Island:</b> ${pc ? 'scroll to zoom' : 'pinch to zoom'} and drag to pan. <b>Measure</b> lets you drag out a distance, and the Places list jumps to each town.</li>
<li><b>Zurivel:</b> the Zurivel Dictionary note has a translator. Any note can show one: put a line with three backticks and <code>zurivel</code>, then a line with three backticks.</li>
<li><b>Settings</b> (the gear) changes the theme, the layout and the text size, and is where the owner invites people to the team.</li>
</ul>`; }],
];
let helpTopic = store.get('vael.helpTopic') || 'start';
function drawHelp(){
  if (!HELP.some(h => h[0] === helpTopic)) helpTopic = 'start';
  $('helpTabs').innerHTML = HELP.map(([id, name]) => `<button type="button" role="tab" data-p="${id}" aria-selected="${id === helpTopic}">${name}</button>`).join('');
  $('helpBody').innerHTML = HELP.find(h => h[0] === helpTopic)[2]();
  $('helpPane').scrollTop = 0;
}
function openHelp(topic){ if (topic) helpTopic = topic; drawHelp(); $('helpScrim').hidden = false; $('helpSheet').hidden = false; $('helpClose').focus(); }
function closeHelp(){ $('helpScrim').hidden = true; $('helpSheet').hidden = true; }
$('helpBtn').addEventListener('click', () => openHelp());
$('helpClose').addEventListener('click', closeHelp);
$('helpScrim').addEventListener('click', closeHelp);
$('helpTabs').addEventListener('click', e => { const b = e.target.closest('button[data-p]'); if (b){ helpTopic = b.dataset.p; store.set('vael.helpTopic', helpTopic); drawHelp(); } });
$('helpBody').addEventListener('click', e => { if (e.target.closest('a.wl')) e.preventDefault(); });
window.addEventListener('vael:mode', () => { if (!$('helpSheet').hidden){ const top = $('helpPane').scrollTop; drawHelp(); $('helpPane').scrollTop = top; } });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('helpSheet').hidden){ closeHelp(); e.stopImmediatePropagation(); } }, true);

// ---------- chat ----------
// The team chat plus a private conversation with each person. A message can hold [[links]] to notes and NPCs (the
// same [[ list as the editor), and clicking one opens it. "Ask in chat" on a note or an NPC sheet starts a message
// that links it, in whichever conversation is open. The data lives in shell.js (window.vaelChat), which loads the
// last 500 messages you're allowed to read and keeps them live. Direct messages are only readable by their two people.
let chatMsgs = [], chatEditId = null, chatDelArmed = '', chatSending = false, chatConv = store.get('vael.chatConv') || 'team';
const chatIn = $('chatIn');
const myId = () => { const m = window.vaelMe && window.vaelMe(); return m ? m.id : ''; };
const chatOpen = () => !$('v-chat').hidden && !document.hidden;
// Which conversation a message belongs to: 'team', or the id of the other person in a direct message.
const convOf = m => !m.to ? 'team' : m.by === myId() ? m.to : m.by;
const personName = id => (window.vaelName && window.vaelName(id)) || 'Someone';
// When each conversation was last read on this device: { team: iso, <user id>: iso }.
function chatSeenMap(){ const raw = store.get('vael.chatSeen') || ''; try { const o = JSON.parse(raw); if (o && typeof o === 'object') return o; } catch {} return raw ? { team: raw } : {}; }
function unreadIn(conv, seen){
  const me = myId(), since = seen[conv];
  if (conv === 'team' && !since) return 0;   // a new device starts the team chat as read
  return chatMsgs.filter(m => convOf(m) === conv && m.by !== me && (!since || m.at > since)).length;
}
function chatTime(iso){ const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); }
function chatDay(iso){
  const d = new Date(iso); if (isNaN(d)) return '';
  const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(), diff = (day(new Date()) - day(d)) / 864e5;
  return diff === 0 ? 'Today' : diff === 1 ? 'Yesterday' : d.toLocaleDateString(undefined, { weekday: diff < 7 ? 'long' : undefined, month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}
// The conversation list: Team first, then everyone else on the team, most recent conversation first.
function drawConvs(){
  const me = myId(), seen = chatSeenMap(), last = new Map();
  for (const m of chatMsgs){ const c = convOf(m); if (!last.has(c) || m.at > last.get(c)) last.set(c, m.at); }
  const people = new Map(memberList().filter(p => p.id !== me).map(p => [p.id, p.name]));
  for (const c of last.keys()) if (c !== 'team' && !people.has(c)) people.set(c, personName(c));
  if (chatConv !== 'team' && !people.has(chatConv)) chatConv = 'team';
  const order = [...people.keys()].sort((a, b) => (last.get(b) || '').localeCompare(last.get(a) || '') || people.get(a).localeCompare(people.get(b)));
  const btn = (id, name, dm) => { const n = unreadIn(id, seen); return `<button type="button" role="tab" data-conv="${esc(id)}" aria-selected="${id === chatConv}">${dm ? '<i class="cdm" aria-hidden="true"></i>' : ''}${esc(name)}${n && id !== chatConv ? `<span class="n unread">${n}</span>` : ''}</button>`; };
  $('chatConvs').innerHTML = btn('team', 'Team', false) + (order.length ? '<span class="clabel">Direct</span>' : '') + order.map(id => btn(id, people.get(id), true)).join('');
  const name = chatConv === 'team' ? '' : people.get(chatConv) || personName(chatConv);
  $('chatWho').innerHTML = chatConv === 'team' ? 'Everyone on the team can read this conversation.' : `${LOCK}Only you and <b>${esc(name)}</b> can read this conversation.`;
  chatIn.placeholder = chatConv === 'team' ? 'Message the team. Type [[ to link a note or an NPC.' : `Message ${name} privately. Type [[ to link a note or an NPC.`;
}
function drawChat(){
  drawConvs();
  const log = $('chatLog'), nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80, me = myId(), owner = isOwner();
  let lastDay = '', lastBy = '', lastAt = 0, html = '';
  for (const m of chatMsgs){
    if (convOf(m) !== chatConv) continue;
    const day = chatDay(m.at), t = new Date(m.at).getTime();
    if (day !== lastDay){ html += `<p class="cday"><span>${esc(day)}</span></p>`; lastDay = day; lastBy = ''; }
    const grouped = m.by === lastBy && t - lastAt < 5 * 60000, mine = m.by === me;
    lastBy = m.by; lastAt = t;
    const canDel = mine || (owner && !m.to);
    const tools = canDel ? `<span class="ctools">${mine ? `<button type="button" data-cedit="${esc(m.id)}">Edit</button>` : ''}<button type="button" data-cdel="${esc(m.id)}" class="${chatDelArmed === m.id ? 'armed' : ''}">${chatDelArmed === m.id ? 'Delete?' : 'Delete'}</button></span>` : '';
    html += `<div class="cmsg${mine ? ' mine' : ''}${grouped ? ' grouped' : ''}" data-mid="${esc(m.id)}">`
      + (grouped ? '' : `<div class="chead"><b>${esc(personName(m.by))}</b><time datetime="${esc(m.at)}">${esc(chatTime(m.at))}</time></div>`)
      + `<div class="cbody prose">${renderMd(m.body)}</div>${m.edited ? '<small class="cedited">edited</small>' : ''}${tools}</div>`;
  }
  $('chatList').innerHTML = html || (chatConv === 'team'
    ? '<div class="cempty"><p><b>No messages yet.</b></p><p class="sub">Ask the team something. Type [[ to link a note or an NPC, so they can open it straight from your message.</p></div>'
    : `<div class="cempty"><p><b>No messages with ${esc(personName(chatConv))} yet.</b></p><p class="sub">Only the two of you will see what you write here.</p></div>`);
  if (nearBottom || !drawChat.done || drawChat.conv !== chatConv) log.scrollTop = log.scrollHeight;
  drawChat.done = true; drawChat.conv = chatConv;
  if (markChatSeen()) drawConvs();
  drawChatBadge();
}
// Links in messages depend on the notes and NPCs, so redraw when those change (they may load after the chat).
let chatLinkTimer = 0;
function chatLinksChanged(){ clearTimeout(chatLinkTimer); chatLinkTimer = setTimeout(() => { if (drawChat.done) drawChat(); }, 150); }
function markChatSeen(){
  if (!chatOpen()) return false;
  const mine = chatMsgs.filter(m => convOf(m) === chatConv), seen = chatSeenMap();
  const last = mine.length ? mine[mine.length - 1].at : new Date().toISOString();
  if (seen[chatConv] && last <= seen[chatConv]) return false;
  seen[chatConv] = last; store.set('vael.chatSeen', JSON.stringify(seen)); return true;
}
function drawChatBadge(){
  const seen = chatSeenMap(), convs = new Set(chatMsgs.map(convOf));
  let n = 0; for (const c of convs) if (!(chatOpen() && c === chatConv)) n += unreadIn(c, seen);
  $('chatBadge').hidden = !n || (chatOpen() && convs.size <= 1); $('chatBadge').textContent = n > 99 ? '99+' : String(n);
}
$('chatConvs').addEventListener('click', e => {
  const b = e.target.closest('[data-conv]'); if (!b || b.dataset.conv === chatConv) return;
  if (chatEditId) cancelChatEdit();
  chatConv = b.dataset.conv; store.set('vael.chatConv', chatConv); chatDelArmed = '';
  drawChat(); chatState(); if (isComputer()) chatIn.focus();
});
function chatState(){
  const can = window.vaelChat && window.vaelChat.canPost();
  chatIn.disabled = !can; $('chatSend').disabled = !can || chatSending || !chatIn.value.trim(); $('chatLinkBtn').disabled = !can;
  $('chatHint').textContent = !window.vaelChat ? 'Chat needs the app to be signed in.' : !can ? 'You can read the chat while offline. Reconnect to send messages.'
    : isComputer() ? 'Enter sends, Shift+Enter starts a new line.' : '';
  $('chatEditBar').hidden = !chatEditId;
}
function chatGrow(){ chatIn.style.height = 'auto'; chatIn.style.height = Math.min(chatIn.scrollHeight + 2, Math.round(window.innerHeight * .4)) + 'px'; chatState(); }
const chatSugg = makeSugg($('chatSugg'), { active: () => !chatIn.disabled, exclude: () => ({ prefer: 'note' }), changed: chatGrow });
chatSugg.el = chatIn;
chatIn.addEventListener('input', () => { chatGrow(); chatSugg.draw(); });
chatIn.addEventListener('click', () => chatSugg.draw());
chatIn.addEventListener('keyup', e => { if (/^(Arrow|Home|End)/.test(e.key || '')) chatSugg.draw(); });
chatIn.addEventListener('keydown', e => {
  if (e.key === 'Escape'){ if (!$('chatSugg').hidden){ $('chatSugg').hidden = true; e.preventDefault(); } else if (chatEditId) cancelChatEdit(); return; }
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  if (!$('chatSugg').hidden && chatSugg.first && chatSugg.ctx){ e.preventDefault(); chatSugg.pick(chatSugg.first); return; }
  if (isComputer() || e.ctrlKey || e.metaKey){ e.preventDefault(); sendChat(); }
});
$('chatLinkBtn').addEventListener('click', () => {
  const s = chatIn.selectionStart, e = chatIn.selectionEnd, sel = chatIn.value.slice(s, e).trim();
  replaceIn(chatIn, s, e, '[[' + sel, s + 2 + sel.length); chatGrow(); chatSugg.draw();
});
$('chatForm').addEventListener('submit', e => { e.preventDefault(); sendChat(); });
async function sendChat(){
  const body = chatIn.value.replace(/\s+$/, '').replace(/^\s*\n/, '');
  if (!body.trim() || chatSending || !window.vaelChat) return;
  chatSending = true; chatState();
  try {
    if (chatEditId) await window.vaelChat.edit(chatEditId, body); else await window.vaelChat.send(body, chatConv === 'team' ? null : chatConv);
    chatIn.value = ''; chatEditId = null; store.set('vael.chatDraft', ''); $('chatLog').scrollTop = $('chatLog').scrollHeight;
    $('chatHint').textContent = '';
  } catch (err) {
    $('chatHint').textContent = err && err.code === 'invalid_argument' ? 'That message could not be saved: you may not have permission.' : 'Could not send right now. Check your connection and try again. Your message is still in the box.';
    chatSending = false; chatGrow(); $('chatHint').classList.add('err'); return;
  }
  chatSending = false; $('chatHint').classList.remove('err'); chatGrow(); chatIn.focus();
}
function cancelChatEdit(){ chatEditId = null; chatIn.value = store.get('vael.chatDraft') || ''; chatGrow(); }
$('chatEditCancel').addEventListener('click', cancelChatEdit);
// Keep an unsent message on this device.
let chatDraftTimer = 0;
chatIn.addEventListener('input', () => { if (chatEditId) return; clearTimeout(chatDraftTimer); chatDraftTimer = setTimeout(() => store.set('vael.chatDraft', chatIn.value), 400); });
chatIn.value = store.get('vael.chatDraft') || '';
$('chatList').addEventListener('click', async e => {
  const p = e.target.closest('[data-npc]'); if (p){ e.preventDefault(); openNpcTab(p.dataset.npc); return; }
  const a = e.target.closest('[data-wl]'); if (a){ e.preventDefault(); showView('notes'); followLink(a.dataset.wl); return; }
  const ed = e.target.closest('[data-cedit]');
  if (ed){ const m = chatMsgs.find(x => x.id === ed.dataset.cedit); if (!m) return; if (!chatEditId) store.set('vael.chatDraft', chatIn.value); chatEditId = m.id; chatIn.value = m.body; chatGrow(); chatIn.focus(); chatIn.setSelectionRange(chatIn.value.length, chatIn.value.length); return; }
  const del = e.target.closest('[data-cdel]');
  if (del){
    const id = del.dataset.cdel;
    if (chatDelArmed !== id){ chatDelArmed = id; drawChat(); return; }
    chatDelArmed = '';
    try { await window.vaelChat.remove(id); } catch { $('chatHint').textContent = 'Could not delete that message. Try again.'; }
    drawChat(); return;
  }
  if (chatDelArmed && !e.target.closest('.ctools')){ chatDelArmed = ''; drawChat(); }
});
// Start a message that links a note or an NPC: "Ask in chat".
function askInChat(linkName){
  showView('chat');
  const v = chatIn.value, add = (v && !/\s$/.test(v) ? ' ' : '') + '[[' + linkName + ']] ';
  chatIn.focus(); replaceIn(chatIn, v.length, v.length, add, v.length + add.length); chatGrow();
  $('chatLog').scrollTop = $('chatLog').scrollHeight;
}
window.addEventListener('vael:view', e => { if (e.detail === 'chat'){ drawChat(); chatState(); requestAnimationFrame(() => { $('chatLog').scrollTop = $('chatLog').scrollHeight; }); } else drawChatBadge(); });
window.addEventListener('vael:mode', chatState);
document.addEventListener('visibilitychange', () => { if (chatOpen()) drawChat(); else drawChatBadge(); });
if (window.vaelChat) window.vaelChat.onChange(list => { chatMsgs = list.slice(); drawChat(); chatState(); });
chatGrow();

// ---------- data ----------
placeForMode();
refreshLists();
(async () => {
  const db = typeof claude !== 'undefined' ? await claude.use('db') : null;
  if (!db){ notesLoaded = true; notesReadOnly = true; refreshLists(); $('noteList').innerHTML = '<div class="row"><span class="t">Open this page on claude.ai while signed in to load the notes.</span></div>'; return; }
  const user = await claude.use('user');
  const [ce, cw] = user ? await Promise.all([user.canEdit(), user.can('data.write')]) : [null, null];
  // Someone the platform tells us nothing about keeps the Edit button; a refused save decides.
  notesReadOnly = ce === false && cw !== null;
  notesCol = db.collection('notes');
  const timer = setTimeout(() => { $('groupDesc').textContent = notesLoaded ? 'The notes may be out of date. Still trying to reach them…' : 'The notes can\'t be reached yet. Still trying…'; }, 10000);
  notesCol.onSnapshot(snap => {
    if (!snap.metadata.fromCache) clearTimeout(timer);
    setNotes(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    notesLoaded = true; refreshLists();
    if (pendingOpen){ const id = pendingOpen; pendingOpen = null; if (byId.get(id) && !nEdit){ stack = []; openNote(id, true); } return; }
    if (nEdit){
      const r = nEdit.id ? byId.get(nEdit.id) : null;
      if (r && r.updatedAt !== nEdit.base && !nSaving) setNoteMsg('Someone else changed this note while you were editing. If you save, their version is kept under History.', 'err');
      return;
    }
    if (current && !$('reader').hidden){ const n = byId.get(current); if (!n) goBack(); else if (sigOf(n) !== shownSig) showNote(n, true); }
  }, () => { clearTimeout(timer); notesLoaded = true; refreshLists(); $('noteList').innerHTML = '<div class="row"><span class="t">The notes could not be loaded. Reload the page to try again.</span></div>'; });
})();

