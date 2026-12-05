/*
 * ChimeraFX Studio — tool library (UI.library).
 *
 * Every registered tool (ChimeraFX.listTools()), grouped by def.group, searchable by
 * name / group / description / stage. Click (or Enter) adds the tool to its
 * default stage — or to the selected tool's stage, right after it, when allowed
 * (ChimeraFX.stageAllows: a selected Top tool makes clicks add into Top) — in the
 * active pass, and selects it. Items are draggable onto chain zones. The stage badges
 * show a tool's five home stages; every tool may also go in Top.
 *
 * After Film, a "LUTs" group (folded by default) lists the built-in LUTs
 * (ChimeraFX.lutLibrary) by category, each with a thumbnail on the current image (UI.luts).
 * Click, Enter or a drag adds a LUT tool holding that built-in: camera log conversions at
 * the start of Subject, creative LUTs at the end of Post (a drag goes where it is dropped).
 * The search matches LUT names too.
 */
(function (UI, LS) {
  'use strict';

  var D = UI.dom, S = UI.state, h = D.h;
  var L = UI.library = {};
  var GROUP_ORDER = ['Light & Tone', 'Color', 'Film', 'Optics', 'Lens', 'Texture', 'Finishing'];
  var LUT_GROUP = 'LUTs', LUT_AFTER = 'Film';

  var root, searchEl, listEl, countEl;
  var collapsed = Object.create(null);
  collapsed[LUT_GROUP] = true; // the built-in LUTs start folded away
  var query = '';

  function groupRank(g) {
    var i = GROUP_ORDER.indexOf(g);
    return i < 0 ? GROUP_ORDER.length : i;
  }

  function groupedTools() {
    var groups = Object.create(null), names = [];
    LS.listTools().forEach(function (def) {
      var g = def.group || 'Other';
      if (!groups[g]) { groups[g] = []; names.push(g); }
      groups[g].push(def);
    });
    names.sort(function (a, b) { return (groupRank(a) - groupRank(b)) || (a < b ? -1 : (a > b ? 1 : 0)); });
    return names.map(function (n) { return { name: n, tools: groups[n] }; });
  }

  function matches(def, q) {
    if (!q) return true;
    var hay = [def.name, def.type, def.group, def.description].concat(def.stages.map(S.stageLabel)).join(' ').toLowerCase();
    return q.split(/\s+/).every(function (w) { return hay.indexOf(w) >= 0; });
  }

  /** Where a click on a library tool should insert it. */
  function target(def) {
    var sel = S.selectedTool();
    if (sel && LS.stageAllows(def, sel.stage)) return { stage: sel.stage, index: S.indexInStage(sel) + 1 };
    return { stage: def.defaultStage, index: undefined };
  }

  L.addTool = function (type) {
    var def = LS.getTool(type);
    if (!def) return null;
    var t = target(def);
    var tool = S.addTool(type, t.stage, t.index);
    if (tool) S.emit('showControls');
    return tool;
  };

  // Badges show the home stages only: an 'any' stage (Top) takes every tool.
  function stagesBadge(def) {
    return h('span', { class: 'lib-stages', 'aria-hidden': 'true' }, LS.STAGES.filter(function (st) { return !st.any; }).map(function (st) {
      var on = def.stages.indexOf(st.id) >= 0;
      return h('span', { class: ['lib-stage', on && 'is-on', def.defaultStage === st.id && 'is-default'], title: st.label + (on ? '' : ' (not allowed)') }, st.label.charAt(0));
    }));
  }

  /** 'Stages: Subject, Camera, Post, or Top' */
  function stagesText(def) {
    var any = LS.allowedStages(def).filter(function (s) { return def.stages.indexOf(s) < 0; });
    return 'Stages: ' + def.stages.map(S.stageLabel).join(', ') + (any.length ? ', or ' + any.map(S.stageLabel).join(', ') : '');
  }

  function item(def) {
    var el = h('div', {
      class: 'lib-item', role: 'button', tabindex: '0', draggable: 'true', 'data-type': def.type,
      title: (def.description || def.name) + '\n' + stagesText(def)
    },
    h('span', { class: 'lib-icon' }, D.toolIcon(def.icon, 16)),
    h('span', { class: 'lib-text' },
      h('span', { class: 'lib-name' }, def.name),
      def.description ? h('span', { class: 'lib-desc' }, def.description) : null),
    stagesBadge(def),
    h('span', { class: 'lib-kind', title: def.kind === 'spatial' ? 'Spatial tool (not included in .cube exports)' : 'Color tool' }, def.kind === 'spatial' ? 'S' : ''));
    el.addEventListener('click', function () { L.addTool(def.type); });
    el.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); L.addTool(def.type); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); moveFocus(el, e.key === 'ArrowDown' ? 1 : -1); }
    });
    el.addEventListener('dragstart', function (e) {
      try {
        e.dataTransfer.effectAllowed = 'copy';
        e.dataTransfer.setData('text/plain', 'chimerafx-new:' + def.type);
        e.dataTransfer.setData('application/x-chimerafx-new', def.type);
      } catch (err) { /* ignore */ }
      // After the browser has captured the drag image, so the ghost isn't drawn faded.
      setTimeout(function () { if (S.drag && S.drag.kind === 'new') el.classList.add('is-drag-source'); }, 0);
      S.setDrag({ kind: 'new', type: def.type, stages: LS.allowedStages(def), name: def.name });
    });
    el.addEventListener('dragend', function () {
      el.classList.remove('is-drag-source');
      S.setDrag(null);
    });
    return el;
  }

  // ---------------------------------------------------------------------------
  // Built-in LUTs
  // ---------------------------------------------------------------------------
  function lutLib() { return LS.lutLibrary || null; }
  function lutMatches(e, q) {
    if (UI.luts && typeof UI.luts.matches === 'function') return UI.luts.matches(e, q);
    return !q || (e.name + ' ' + e.category).toLowerCase().indexOf(q) >= 0;
  }

  /** The built-in LUTs matching search `q`, by category: [{ category, entries }]. */
  L.lutGroups = function (q) {
    var lib = lutLib();
    if (!lib || !LS.getTool('lut')) return [];
    q = String(q || '').trim().toLowerCase();
    return lib.categories().map(function (c) {
      return { category: c, entries: lib.list({ category: c }).filter(function (e) { return lutMatches(e, q); }) };
    }).filter(function (g) { return g.entries.length > 0; });
  };

  /** Where a library LUT goes: camera log conversions first in Subject, creative LUTs at the end of Post. */
  L.lutTarget = function (entry) {
    return entry && entry.kind === 'camera' ? { stage: 'subject', index: 0 } : { stage: 'post', index: undefined };
  };

  /** Adds a LUT tool holding built-in `id` (see lutTarget) to the active pass and selects it. */
  L.addLut = function (id) {
    var lib = lutLib(), entry = lib && lib.latest(id);
    if (!entry || !LS.getTool('lut')) return null;
    var t = L.lutTarget(entry);
    var tool = S.addTool('lut', t.stage, t.index, { lut: lib.ref(entry) });
    if (tool) S.emit('showControls');
    return tool;
  };

  function lutItem(e) {
    var lib = lutLib(), def = LS.getTool('lut');
    var camera = e.kind === 'camera';
    var canvas = h('canvas', { width: 16, height: 9 });
    var el = h('div', {
      class: 'lib-item lib-lut', role: 'button', tabindex: '0', draggable: 'true', 'data-lut': e.id,
      title: e.name + '\n' + e.description + '\n' + (camera ? 'Adds a LUT tool at the start of Subject.' : 'Adds a LUT tool to Post.')
    },
    h('span', { class: 'lib-lut-thumb' }, canvas),
    h('span', { class: 'lib-text' }, h('span', { class: 'lib-name' }, e.name)));
    el.addEventListener('click', function () { L.addLut(e.id); });
    el.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); L.addLut(e.id); }
      else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); moveFocus(el, ev.key === 'ArrowDown' ? 1 : -1); }
    });
    el.addEventListener('dragstart', function (ev) {
      try {
        ev.dataTransfer.effectAllowed = 'copy';
        ev.dataTransfer.setData('text/plain', 'chimerafx-lut:' + e.id);
        ev.dataTransfer.setData('application/x-chimerafx-new', 'lut');
        ev.dataTransfer.setData('application/x-chimerafx-lut', e.id);
      } catch (err) { /* ignore */ }
      setTimeout(function () { if (S.drag && S.drag.kind === 'new') el.classList.add('is-drag-source'); }, 0);
      // The chain adds S.drag.params to the new tool.
      S.setDrag({ kind: 'new', type: 'lut', stages: LS.allowedStages(def), name: e.name, params: { lut: lib.ref(e) } });
    });
    el.addEventListener('dragend', function () {
      el.classList.remove('is-drag-source');
      S.setDrag(null);
    });
    if (UI.luts && typeof UI.luts.thumbInto === 'function') UI.luts.thumbInto(canvas, e);
    return el;
  }

  /** The "LUTs" group for search `q` (null when nothing matches). Rows are built when it opens. */
  function lutSection(q) {
    var groups = L.lutGroups(q);
    var count = groups.reduce(function (n, g) { return n + g.entries.length; }, 0);
    if (!count) return null;
    var isCollapsed = !q && collapsed[LUT_GROUP];
    var head = h('button', { type: 'button', class: 'lib-group-head', 'aria-expanded': isCollapsed ? 'false' : 'true', title: 'Built-in LUTs: click one to add a LUT tool, or drag it onto a stage' },
      h('span', { class: 'lib-chev' }, D.icon('chevronDown', 12)),
      h('span', { class: 'lib-group-name' }, LUT_GROUP),
      h('span', { class: 'lib-group-count' }, String(count)));
    var body = h('div', { class: 'lib-group-body lib-luts' });
    var sec = h('section', { class: ['lib-group', 'lib-group-luts', isCollapsed && 'is-collapsed'] }, head, body);
    function fill() {
      if (body.firstChild) return;
      groups.forEach(function (g) {
        body.appendChild(h('div', { class: 'lib-subhead' }, g.category));
        g.entries.forEach(function (e) { body.appendChild(lutItem(e)); });
      });
    }
    if (!isCollapsed) fill();
    head.addEventListener('click', function () {
      if (q) return;
      collapsed[LUT_GROUP] = !collapsed[LUT_GROUP];
      if (!collapsed[LUT_GROUP]) fill();
      sec.classList.toggle('is-collapsed', !!collapsed[LUT_GROUP]);
      head.setAttribute('aria-expanded', collapsed[LUT_GROUP] ? 'false' : 'true');
    });
    return { el: sec, count: count };
  }

  /** Enter in the search or on an item: a tool row adds its tool, a LUT row its LUT. */
  function activate(item) {
    var lut = item.getAttribute('data-lut');
    if (lut) L.addLut(lut); else L.addTool(item.getAttribute('data-type'));
  }

  function visibleItems() { return D.$$('.lib-item', listEl).filter(function (x) { return x.offsetParent !== null; }); }
  function moveFocus(from, dir) {
    var list = visibleItems(), i = list.indexOf(from) + dir;
    if (i < 0) { searchEl.focus(); return; }
    if (i < list.length) list[i].focus();
  }

  function render() {
    D.empty(listEl);
    var q = query.trim().toLowerCase();
    var total = 0;
    var luts = lutSection(q), lutsPlaced = !luts;
    function placeLuts() { if (!lutsPlaced) { listEl.appendChild(luts.el); lutsPlaced = true; } }
    groupedTools().forEach(function (g) {
      var tools = g.tools.filter(function (d) { return matches(d, q); });
      if (!tools.length) return;
      if (groupRank(g.name) > groupRank(LUT_AFTER)) placeLuts(); // right after Film
      total += tools.length;
      var isCollapsed = !q && collapsed[g.name];
      var head = h('button', { type: 'button', class: 'lib-group-head', 'aria-expanded': isCollapsed ? 'false' : 'true' },
        h('span', { class: 'lib-chev' }, D.icon('chevronDown', 12)),
        h('span', { class: 'lib-group-name' }, g.name),
        h('span', { class: 'lib-group-count' }, String(tools.length)));
      var body = h('div', { class: 'lib-group-body' }, tools.map(item));
      var sec = h('section', { class: ['lib-group', isCollapsed && 'is-collapsed'] }, head, body);
      head.addEventListener('click', function () {
        if (q) return;
        collapsed[g.name] = !collapsed[g.name];
        sec.classList.toggle('is-collapsed', !!collapsed[g.name]);
        head.setAttribute('aria-expanded', collapsed[g.name] ? 'false' : 'true');
      });
      listEl.appendChild(sec);
    });
    placeLuts();
    if (!total && !luts) {
      listEl.appendChild(h('div', { class: 'panel-empty' },
        LS.listTools().length ? 'No tools match “' + query.trim() + '”.' : 'No tools are registered in the engine yet.'));
    }
    countEl.textContent = total + (total === 1 ? ' tool' : ' tools') + (q && luts ? ' · ' + luts.count + (luts.count === 1 ? ' LUT' : ' LUTs') : '');
  }
  L.render = render;

  L.focusSearch = function () { if (searchEl) { searchEl.focus(); searchEl.select(); } };

  L.init = function (container) {
    root = container;
    searchEl = h('input', { type: 'search', class: 'field search-field', placeholder: 'Search tools', 'aria-label': 'Search tools', spellcheck: 'false', autocomplete: 'off' });
    countEl = h('span', { class: 'lib-count' });
    listEl = h('div', { class: 'lib-list' });
    var clear = h('button', { type: 'button', class: 'search-clear', title: 'Clear search', 'aria-label': 'Clear search' }, D.icon('close', 12));
    root.appendChild(h('div', { class: 'lib-top' },
      h('label', { class: 'search' }, h('span', { class: 'search-icon' }, D.icon('search', 14)), searchEl, clear),
      countEl));
    root.appendChild(listEl);
    var update = D.debounce(function () { query = searchEl.value; render(); root.classList.toggle('has-query', !!query); }, 80);
    searchEl.addEventListener('input', update);
    clear.addEventListener('click', function () { searchEl.value = ''; query = ''; render(); root.classList.remove('has-query'); searchEl.focus(); });
    searchEl.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); update.flush(); var f = visibleItems()[0]; if (f) f.focus(); }
      else if (e.key === 'Enter') { e.preventDefault(); update.flush(); var first = visibleItems()[0]; if (first) activate(first); }
      else if (e.key === 'Escape' && searchEl.value) { e.preventDefault(); e.stopPropagation(); clear.click(); }
    });
    render();
  };
})(window.ChimeraFXUI, window.ChimeraFX);
