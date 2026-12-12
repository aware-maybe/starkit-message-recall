import { attach, promptText, role, snapshot } from './recall.js';

const ctx = () => SillyTavern.getContext();
const LIMIT = 300;
const compact = matchMedia('(max-width: 600px), (max-height: 560px)');
const fileName = x => String(x ?? '').replace(/\.jsonl$/i, '');
const currentFile = c => fileName(c.getCurrentChatId?.() ?? c.chatId);
const identity = c => JSON.stringify([c.groupId ? 'group' : 'character', c.groupId || c.characters?.[c.characterId]?.avatar, currentFile(c)]);
const hasChat = c => Boolean((c.groupId || c.characters?.[c.characterId]) && currentFile(c));
const state = { owner: '', selected: new Map(), results: [], token: 0, cache: new Map(), timer: null, sent: null };
let panel, menu, bar, settingsDrawer;
const $ = id => panel.querySelector('#mr-' + id);

function options() {
    const settings = ctx().extensionSettings;
    return settings.stMessageRecall ??= {};
}

function theme() {
    const shared = ctx().extensionSettings.starkit;
    const searchLook = shared?.ships?.stps;
    const outside = searchLook?.style ?? shared?.style;
    const inside = searchLook?.panelStyle ?? shared?.panelStyle ?? outside;
    const look = options().theme;
    for (const el of [panel, bar, settingsDrawer]) {
        if (!el) continue;
        const inherited = el === settingsDrawer ? inside : outside;
        const value = !look || look === 'auto' ? inherited : look;
        el.dataset.theme = ['arcade', 'classic'].includes(value) ? value : 'space';
    }
}

function elt(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
}

function syncOwner() {
    const owner = identity(ctx());
    if (state.owner === owner) return false;
    state.owner = owner;
    state.sent = null;
    state.selected.clear();
    state.cache.clear();
    state.results = [];
    state.token++;
    $('results').replaceChildren();
    $('query').value = '';
    $('system').checked = false;
    $('review').checked = false;
    renderSelection();
    return true;
}

// Never silently replace a selected quote with another swipe or a shifted message.
function pruneSelection() {
    const { chat } = ctx();
    for (const row of state.selected.values()) {
        if (!row.live) continue;
        const current = chat[row.index];
        if (current?.mes !== row.text || role(current) !== row.role ||
            String(current.name || role(current)) !== row.name || String(current.send_date ?? '') !== row.date) {
            state.selected.delete(row.key);
        }
    }
}

// SillyTavern skips generation interceptors on dry runs. A real user send must
// precede this call. A swipe, retry or background task cannot claim the selection.
globalThis.starkitMessageRecall = (chat, _maxContext, _abort, type) => {
    if (!panel || syncOwner() || !state.sent || (type && type !== 'normal')) return;
    const c = ctx();
    const sent = state.sent;
    state.sent = null;
    if (chat === c.chat || c.chat.at(-1) !== sent || !sent.is_user || sent.is_system) return;
    pruneSelection();
    const text = promptText(state.selected.values());
    if (attach(chat, text, $('depth').value, c.name1) && !$('keep').checked) state.selected.clear();
    renderSelection();
};

async function post(url, data, c) {
    const res = await fetch(url, { method: 'POST', headers: c.getRequestHeaders(), body: JSON.stringify(data) });
    if (!res.ok) throw Error('HTTP ' + res.status + ' (' + url + ')');
    return res.json();
}

async function listFiles(c) {
    if (c.groupId) {
        const group = c.groups?.find(g => String(g.id) === String(c.groupId));
        return (group?.chats || []).map(id => ({ file: fileName(id), group: true }));
    }
    const character = c.characters?.[c.characterId];
    if (!character) return [];
    const data = await post('/api/characters/chats', { avatar_url: character.avatar, simple: true }, c);
    if (!Array.isArray(data)) throw Error('Unexpected chat list response');
    return data.map(x => ({ file: fileName(x?.file_name), avatar: character.avatar, name: character.name })).filter(x => x.file);
}

async function loadFile(entry, c) {
    if (state.cache.has(entry.file)) return state.cache.get(entry.file);
    const data = entry.group
        ? await post('/api/chats/group/get', { id: entry.file }, c)
        : await post('/api/chats/get', { ch_name: entry.name, file_name: entry.file, avatar_url: entry.avatar }, c);
    if (!Array.isArray(data)) throw Error('Unexpected chat file response');
    return data[0] && !('mes' in data[0]) ? data.slice(1) : data;
}

function matcher(query, sensitive, whole) {
    const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(whole ? `(?<![\\p{L}\\p{N}_])${literal}(?![\\p{L}\\p{N}_])` : literal, sensitive ? 'gu' : 'giu');
}

function collect(messages, file, regex, filters, live) {
    for (let index = messages.length - 1; index >= 0; index--) {
        const message = messages[index];
        if (typeof message?.mes !== 'string' || !filters[role(message)] || !message.mes.trim()) continue;
        regex.lastIndex = 0;
        const match = regex.exec(message.mes);
        if (!match) continue;
        state.results.push({ ...snapshot(message, file, index, live), start: match.index, end: match.index + match[0].length });
        if (state.results.length >= LIMIT) break;
    }
}

function schedule() {
    clearTimeout(state.timer);
    state.token++;
    $('results').replaceChildren();
    $('count').textContent = '…';
    $('status').textContent = 'Searching…';
    $('all').disabled = true;
    state.timer = setTimeout(search, 180);
}

async function search() {
    clearTimeout(state.timer);
    if (!panel.open) return;
    syncOwner();
    const token = ++state.token, c = ctx(), owner = state.owner;
    const valid = () => token === state.token && identity(ctx()) === owner && panel.open;
    const q = $('query').value.trim();
    state.results = [];
    if (!hasChat(c)) {
        renderResults('Open a character or group chat first.');
        return;
    }
    $('query').placeholder = $('scope').value === 'all' ? 'Search all chats…' : 'Search messages…';
    const re = matcher(q, $('case').checked, !!q && $('whole').checked);
    const filters = { user: $('user').checked, character: $('character').checked, system: $('system').checked };
    const current = currentFile(c);
    collect(c.chat, current, re, filters, true);
    let errors = 0;
    if (q && $('scope').value === 'all' && state.results.length < LIMIT) {
        renderResults('Searching saved chats…');
        try {
            const files = await listFiles(c);
            if (!valid()) return;
            const seen = new Set([current]);
            for (const entry of files) {
                if (seen.has(entry.file)) continue;
                seen.add(entry.file);
                try {
                    const rows = await loadFile(entry, c);
                    if (!valid()) return;
                    state.cache.set(entry.file, rows);
                    collect(rows, entry.file, re, filters, false);
                    if (state.results.length >= LIMIT) break;
                } catch (error) {
                    if (!valid()) return;
                    errors++;
                    console.warn('[Message Recall]', error);
                }
            }
        } catch (error) {
            if (!valid()) return;
            errors++;
            console.warn('[Message Recall]', error);
        }
    }
    if (!valid()) return;
    const count = state.results.length;
    let status = q ? (count ? 'Matching messages' : 'No matches') : 'Recent messages';
    if (count >= LIMIT) status = 'First 300 · refine search';
    if (errors) status += ' · ' + errors + ' unavailable';
    renderResults(status);
}

function excerpt(row) {
    const e = elt('div', 'mr-snippet');
    const a = Math.max(0, row.start - (compact.matches ? 24 : 65)), b = Math.min(row.text.length, row.end + 155);
    if (row.end) e.append((a ? '… ' : '') + row.text.slice(a, row.start), elt('mark', '', row.text.slice(row.start, row.end)));
    e.append(row.text.slice(row.end, b) + (b < row.text.length ? '…' : ''));
    return e;
}

function toggle(rows, checked) {
    if (syncOwner()) return;
    const next = new Map(state.selected);
    for (const row of rows) {
        if (checked) next.set(row.key, row);
        else next.delete(row.key);
    }
    const size = promptText(next.values()).length;
    if (checked && size > 24000 && !window.confirm('Attach ' + size.toLocaleString() + ' characters? This may exceed the model context limit.')) {
        renderSelection();
        return;
    }
    state.selected = next;
    renderSelection();
}

function renderResults(status) {
    const box = $('results');
    box.replaceChildren();
    $('status').textContent = status;
    $('count').textContent = String(state.results.length);
    $('all').disabled = !state.results.length;
    for (const row of state.results) {
        const card = elt('article', 'mr-result');
        const label = elt('label', 'mr-choice');
        const line = elt('span', 'mr-row');
        const check = elt('input');
        check.type = 'checkbox';
        check.dataset.key = row.key;
        check.checked = state.selected.has(row.key);
        check.setAttribute('aria-label', 'Select message ' + row.index + ' by ' + row.name);
        check.onchange = () => toggle([row], check.checked);
        line.append(check, elt('strong', 'mr-name', row.name), elt('span', 'mr-role mr-' + row.role, row.role), elt('span', 'mr-id', '#' + row.index));
        label.append(line, excerpt(row));
        const details = elt('details', 'mr-full');
        const source = row.live ? '' : ' · ' + row.file;
        const summary = elt('summary');
        summary.append(elt('span', '', 'Full message' + source), elt('i', 'fa-solid fa-chevron-down'));
        summary.setAttribute('aria-label', 'Full message' + source);
        if (!row.live) label.append(elt('small', 'mr-source', row.file));
        details.append(summary, elt('div', 'mr-fulltext', row.text));
        card.append(label, details);
        box.append(card);
    }
    box.scrollTop = 0;
}

function renderSelection() {
    const count = state.selected.size;
    const text = promptText(state.selected.values());
    $('selected').textContent = count + ' selected';
    $('tokens').textContent = '~' + Math.ceil(text.length / 4).toLocaleString() + ' tokens';
    $('preview').textContent = text;
    $('discard').disabled = !count;
    $('review').disabled = !count;
    if (!count) $('review').checked = false;
    $('done').textContent = count && !compact.matches ? 'Back to chat' : 'Done';
    bar.hidden = !count;
    bar.querySelector('.mr-summary').textContent = count + (count === 1 ? ' quote' : ' quotes') + ($('keep').checked ? ' · every send' : ' · next send');
    menu.classList.toggle('mr-armed', count > 0);
    for (const check of $('results').querySelectorAll('input')) check.checked = state.selected.has(check.dataset.key);
    const tray = $('tray');
    tray.replaceChildren();
    for (const r of state.selected.values()) {
        const line = elt('div', 'mr-tray-item mr-row');
        const label = elt('span', '', r.name + ' #' + r.index + ' · ' + r.text.slice(0, 100));
        const remove = elt('button', 'mr-icon', '×');
        remove.setAttribute('aria-label', 'Remove ' + r.name + ' message ' + r.index);
        remove.onclick = () => toggle([r], false);
        line.append(label, remove);
        tray.append(line);
    }
    updateButtons();
}

function updateButtons() {
    const c = ctx();
    const file = currentFile(c);
    for (const message of document.querySelectorAll('#chat .mes[mesid]')) {
        const index = Number(message.getAttribute('mesid'));
        const actions = message.querySelector('.extraMesButtons');
        if (!actions) continue;
        let button = actions.querySelector('.mr-recall');
        const m = c.chat[index];
        if (!hasChat(c) || typeof m?.mes !== 'string' || !m.mes.trim() || m.is_system) {
            button?.remove();
            continue;
        }
        if (!button) {
            button = elt('div', 'mes_button mr-recall fa-solid fa-quote-left interactable');
            button.setAttribute('role', 'button');
            button.tabIndex = 0;
            actions.append(button);
        }
        const active = state.selected.has(JSON.stringify([file, index]));
        button.setAttribute('aria-pressed', String(active));
        button.title = active ? 'Remove from Message Recall' : 'Recall with next message';
        button.setAttribute('aria-label', button.title);
    }
}

// Mobile browsers can resize the visual viewport without changing 100dvh.
function fitViewport() {
    if (!panel.open) return;
    const viewport = window.visualViewport;
    panel.style.setProperty('--mr-height', (viewport?.height ?? innerHeight) + 'px');
    panel.style.setProperty('--mr-offset', (viewport?.offsetTop ?? 0) + 'px');
}

function openPanel() {
    syncOwner();
    theme();
    renderSelection();
    const touch = compact.matches || matchMedia('(pointer: coarse)').matches;
    $('query').autofocus = !touch;
    if (!panel.open) panel.showModal();
    fitViewport();
    search();
    if (!touch) $('query').focus();
}

const preferenceIds = ['scope', 'depth', 'theme', 'keep'];

function addSettingsDrawer() {
    const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!host) return;
    settingsDrawer = elt('div', 'extension_container mr-theme');
    settingsDrawer.id = 'mr-settings';
    settingsDrawer.innerHTML = `
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>Message Recall</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <div class="mr-preferences">
                    <button type="button" id="mr-launch"><i class="fa-solid fa-quote-left"></i> Choose messages</button>
                </div>
            </div>
        </div>`;
    const body = settingsDrawer.querySelector('.mr-preferences');
    body.querySelector('#mr-launch').onclick = openPanel;
    // Reuse the same labels and option lists as the main panel.
    for (const id of preferenceIds) {
        const label = $(id).closest('label').cloneNode(true);
        const control = label.querySelector('select, input');
        control.id = 'mr-setting-' + id;
        const property = id === 'keep' ? 'checked' : 'value';
        control[property] = $(id)[property];
        control.onchange = () => {
            $(id)[property] = control[property];
            $(id).dispatchEvent(new Event('change'));
        };
        $(id).addEventListener('change', () => { control[property] = $(id)[property]; });
        body.append(label);
    }
    host.append(settingsDrawer);
}

function init() {
    if (document.getElementById('mr-panel')) return;
    const c = ctx();
    panel = elt('dialog', 'mr-panel mr-theme');
    panel.id = 'mr-panel';
    panel.setAttribute('aria-labelledby', 'mr-title');
    panel.innerHTML = `
        <header class="mr-row">
            <i class="mr-emblem fa-solid fa-quote-left"></i>
            <h2 id="mr-title">Message Recall</h2>
            <button id="mr-close" class="mr-icon" aria-label="Close"><i class="fa-solid fa-xmark"></i></button>
        </header>
        <div class="mr-row">
            <input id="mr-query" type="search" placeholder="Search messages…" aria-label="Search messages">
            <button id="mr-options" class="mr-icon" aria-label="Search and send options" aria-controls="mr-filters" aria-expanded="false" title="Search and send options"><i class="fa-solid fa-sliders"></i></button>
            <button id="mr-refresh" class="mr-icon" title="Refresh saved chats" aria-label="Refresh saved chats"><i class="fa-solid fa-rotate"></i></button>
        </div>
        <div id="mr-filters" hidden>
            <label>Search in <select id="mr-scope"><option value="current">Current chat</option><option value="all">All related chats</option></select></label>
            <div class="mr-checks">
                <label><input type="checkbox" id="mr-case">Match case</label>
                <label><input type="checkbox" id="mr-whole">Whole word</label>
                <label><input type="checkbox" id="mr-user" checked>User</label>
                <label><input type="checkbox" id="mr-character" checked>Character</label>
                <label><input type="checkbox" id="mr-system">System / hidden</label>
            </div>
            <label>Placement <select id="mr-depth">
                <option value="with">With my message</option><option value="0">Separate · depth 0</option>
                <option value="1">Separate · depth 1</option><option value="2">Separate · depth 2</option>
                <option value="4">Separate · depth 4</option>
            </select></label>
            <label>Look <select id="mr-theme"><option value="auto">Follow Starkit</option><option value="space">Space Age</option><option value="arcade">Cosmic Arcade</option><option value="classic">Classic</option></select></label>
        </div>
        <div class="mr-row mr-history">
            <strong id="mr-status" role="status"></strong><span id="mr-count"></span>
            <button id="mr-all">Select results</button>
        </div>
        <div id="mr-results"></div>
        <section class="mr-selection">
            <div class="mr-row mr-totals">
                <label class="mr-review"><input type="checkbox" id="mr-review"><i class="fa-solid fa-chevron-right"></i><strong id="mr-selected"></strong></label>
                <span id="mr-tokens"></span><button id="mr-discard">Clear</button>
            </div>
            <div class="mr-details">
                <div id="mr-tray"></div>
                <details><summary>Preview outgoing context</summary><pre id="mr-preview"></pre></details>
            </div>
            <div class="mr-row mr-actions">
                <label title="Reuse the selected messages on future sends in this chat"><input type="checkbox" id="mr-keep" aria-label="Keep after sending"><span>Keep<span class="mr-keep-text"> after sending</span></span></label>
                <button id="mr-done"></button>
            </div>
        </section>`;
    document.body.append(panel);
    compact.addEventListener('change', () => {
        if (panel.open) renderSelection();
    });
    window.visualViewport?.addEventListener('resize', fitViewport);
    window.visualViewport?.addEventListener('scroll', fitViewport);
    const saved = options();
    $('theme').value = saved.theme || 'auto';
    $('scope').value = saved.scope || 'current';
    $('depth').value = saved.placement ?? (saved.depth > 0 ? String(saved.depth) : 'with');
    $('keep').checked = !!saved.keep;
    $('review').onchange = () => {
        if (compact.matches && $('review').checked && !$('filters').hidden) $('options').click();
    };
    $('options').onclick = () => {
        if (compact.matches && $('filters').hidden) $('review').checked = false;
        $('filters').hidden = !$('filters').hidden;
        $('options').setAttribute('aria-expanded', String(!$('filters').hidden));
    };
    $('close').onclick = () => panel.close();
    $('done').onclick = () => {
        panel.close();
        document.getElementById('send_textarea')?.focus();
    };
    panel.onclose = () => {
        state.token++;
        clearTimeout(state.timer);
    };
    $('query').oninput = schedule;
    for (const id of ['case', 'whole', 'user', 'character', 'system']) $(id).onchange = schedule;
    for (const id of preferenceIds) {
        $(id).onchange = () => {
            Object.assign(options(), { theme: $('theme').value, placement: $('depth').value, scope: $('scope').value, keep: $('keep').checked });
            ctx().saveSettingsDebounced();
            theme();
            renderSelection();
            if (id === 'scope' && panel.open) schedule();
        };
    }
    addSettingsDrawer();
    $('refresh').onclick = () => { state.cache.clear(); search(); };
    $('all').onclick = () => toggle(state.results, true);
    $('discard').onclick = () => { state.selected.clear(); renderSelection(); };

    menu = elt('div', 'list-group-item flex-container flexGap5 interactable mr-menu');
    menu.tabIndex = 0;
    menu.setAttribute('role', 'button');
    menu.innerHTML = '<i class="fa-solid fa-quote-left"></i><span>Message Recall</span>';
    menu.onclick = openPanel;
    const target = document.getElementById('extensionsMenu');
    if (!target) menu.classList.add('mr-fallback');
    (target || document.body).append(menu);
    bar = elt('div', 'mr-bar mr-theme');
    bar.hidden = true;
    bar.innerHTML = '<button class="mr-open"><i class="fa-solid fa-quote-left"></i> <span class="mr-summary"></span></button><button class="mr-reset" aria-label="Clear recalled messages" title="Clear recalled messages"><i class="fa-solid fa-xmark"></i></button>';
    document.getElementById('send_form')?.prepend(bar);
    bar.querySelector('.mr-open').onclick = () => {
        openPanel();
        if (!$('review').checked) $('review').click();
    };
    bar.querySelector('.mr-reset').onclick = $('discard').onclick;

    document.addEventListener('starkit:look', theme);
    document.addEventListener('keydown', e => {
        if (e.ctrlKey && e.shiftKey && e.code === 'KeyM') {
            e.preventDefault();
            panel.open ? panel.close() : openPanel();
        } else if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.mr-menu, .mr-recall')) {
            e.preventDefault();
            e.target.click();
        }
    });
    const chat = document.getElementById('chat');
    chat.addEventListener('click', event => {
        if (!event.target.closest('.mr-recall')) return;
        syncOwner();
        const index = Number(event.target.closest('.mes').getAttribute('mesid'));
        const c = ctx(), message = c.chat[index];
        if (!hasChat(c) || !message?.mes || message.is_system) return;
        const row = snapshot(message, currentFile(c), index, true);
        toggle([row], !state.selected.has(row.key));
    });
    new MutationObserver(updateButtons).observe(chat, { childList: true });
    const on = (name, fn) => {
        const event = c.eventTypes[name];
        if (event) c.eventSource.on(event, fn);
    };
    on('CHAT_CHANGED', () => {
        syncOwner();
        if (panel.open) search();
        updateButtons();
    });
    on('GENERATION_AFTER_COMMANDS', (type, options, dryRun) => {
        if (!dryRun && (!type || type === 'normal')) state.sent = null;
    });
    on('MESSAGE_SENT', index => {
        syncOwner();
        const c = ctx();
        if (state.selected.size && c.chat[index]?.is_user) state.sent = c.chat[index];
    });
    on('GENERATION_ENDED', () => { state.sent = null; });
    for (const name of ['MESSAGE_EDITED', 'MESSAGE_DELETED', 'MESSAGE_SWIPED', 'MESSAGE_UPDATED', 'MESSAGE_RECEIVED', 'MESSAGE_SENT']) {
        on(name, () => {
            syncOwner();
            pruneSelection();
            renderSelection();
            if (panel.open) schedule();
        });
    }
    state.owner = identity(c);
    theme();
    renderSelection();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
else init();
