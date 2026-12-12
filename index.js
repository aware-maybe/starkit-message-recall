/**
 * Starkit Message Recall
 *
 * Pick earlier messages, from the open chat or from other chats with the same character or
 * group, and send them to the model together with your next message. The quotes are added
 * only to the copy of the chat that goes into the prompt, through SillyTavern's generation
 * interceptor, so the saved chat keeps just what you typed.
 *
 * Messages are picked with the quote button in each message's "…" menu or in the picker
 * (wand menu, the settings panel, or Ctrl+Shift+M). A bar above the chat box shows how many
 * are waiting. The pick belongs to the open chat and is cleared when you switch chats.
 */

import { attach, estimateTokens, keyOf, quoteBlock, roleOf, snapshot, sortRows } from './recall.js';

const MODULE = 'starkit_recall';
const OLD_MODULE = 'stMessageRecall';
const LOG = '[Starkit Message Recall]';
const VERSION = '2.0.0';

/** At most this many results per search. */
const RESULT_LIMIT = 300;
/** Ask before picking more than this many characters of quotes. */
const WARN_CHARS = 24000;
/** A sent message has this long to reach the interceptor before it stops waiting for quotes. */
const SEND_WINDOW_MS = 120000;

const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    placement: 'with',  // 'with' puts the quotes in your message; '0' '1' '2' '4' is a separate message at that depth
    keep: false,        // keep the pick for every send instead of clearing it after one
    format: 'text',     // 'text' or 'json'
    scope: 'current',   // 'current' searches the open chat, 'all' every chat with this character or group
});

const PLACEMENT_OPTIONS = [
    ['with', 'In my message, before what I typed'],
    ['0', 'Separate message, after my message'],
    ['1', 'Separate message, just before my message'],
    ['2', 'Separate message, two messages back'],
    ['4', 'Separate message, four messages back'],
];

const compact = window.matchMedia('(max-width: 600px), (max-height: 560px)');

const state = {
    owner: '',              // the chat the pick belongs to
    picked: new Map(),      // key -> snapshot
    sent: null,             // { message, at } the user message waiting for its quotes
    results: [],
    expanded: new Set(),    // result keys showing their full text
    token: 0,               // bumps to cancel a search in progress
    cache: new Map(),       // other chats' messages, by file name
    timer: null,
    optionsOpen: false,
    reviewOpen: false,
};

let panel = null;       // the picker (a <dialog>)
let bar = null;         // the bar above the chat box
let wand = null;        // the wand menu entry
let settingsBox = null; // the settings drawer

/* ------------------------------------------------------------------------------------------
 * Helpers
 * ---------------------------------------------------------------------------------------- */
const ctx = () => SillyTavern.getContext();

function escapeHtml(text) {
    return String(text ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

function toast(kind, message, title) {
    if (window.toastr?.[kind]) window.toastr[kind](message, title, { timeOut: 2500 });
    else console.log(LOG, title ?? '', message);
}

async function confirmBox(title, text) {
    const c = ctx();
    try {
        if (c.Popup?.show?.confirm) return Boolean(await c.Popup.show.confirm(title, text));
        if (c.callGenericPopup && c.POPUP_TYPE) {
            return Boolean(await c.callGenericPopup(`<h3>${escapeHtml(title)}</h3><p>${escapeHtml(text)}</p>`, c.POPUP_TYPE.CONFIRM));
        }
    } catch (error) {
        console.warn(LOG, 'popup failed, falling back to confirm()', error);
    }
    return window.confirm(`${title}\n\n${text}`);
}

const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const fileName = value => String(value ?? '').replace(/\.jsonl$/i, '');

/* ------------------------------------------------------------------------------------------
 * Settings
 * ---------------------------------------------------------------------------------------- */
function settings() {
    const all = ctx().extensionSettings;
    if (!all[MODULE] || typeof all[MODULE] !== 'object') {
        all[MODULE] = structuredClone(DEFAULT_SETTINGS);
        migrateOldSettings(all);
    }
    const s = all[MODULE];
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        if (s[key] === undefined) s[key] = value;
    }
    if (!PLACEMENT_OPTIONS.some(([value]) => value === s.placement)) s.placement = DEFAULT_SETTINGS.placement;
    if (s.format !== 'json') s.format = 'text';
    if (s.scope !== 'all') s.scope = 'current';
    return s;
}

/** Carries the choices of the earlier Message Recall over to this one, once. */
function migrateOldSettings(all) {
    const old = all[OLD_MODULE];
    if (!old || typeof old !== 'object') return;
    const s = all[MODULE];
    if (old.scope === 'all') s.scope = 'all';
    if (typeof old.keep === 'boolean') s.keep = old.keep;
    const placement = old.placement ?? (old.depth > 0 ? String(old.depth) : null);
    if (PLACEMENT_OPTIONS.some(([value]) => value === placement)) s.placement = placement;
    const look = { space: 'space-age', arcade: 'arcade', classic: 'classic' }[old.theme];
    if (look) {
        all.starkit ??= {};
        all.starkit.ships ??= {};
        all.starkit.ships[STARKIT_ID] ??= {};
        all.starkit.ships[STARKIT_ID].style ??= look;
        all.starkit.ships[STARKIT_ID].panelStyle ??= look;
    }
}

function saveSettings() {
    ctx().saveSettingsDebounced();
}

/* ------------------------------------------------------------------------------------------
 * The open chat
 * ---------------------------------------------------------------------------------------- */
function currentFile() {
    const c = ctx();
    try {
        return fileName(c.getCurrentChatId?.() ?? c.chatId);
    } catch {
        return '';
    }
}

function character() {
    const c = ctx();
    return c.characters?.[c.characterId] ?? null;
}

function hasChat() {
    const c = ctx();
    return Boolean((c.groupId || character()) && currentFile());
}

/** Who the open chat belongs to and which chat it is. A change clears the pick. */
function chatIdentity() {
    const c = ctx();
    return JSON.stringify([c.groupId ? 'group' : 'character', c.groupId || character()?.avatar || '', currentFile()]);
}

function chatTitle() {
    const c = ctx();
    if (c.groupId) {
        const group = c.groups?.find(g => String(g.id) === String(c.groupId));
        return group?.name || 'Group chat';
    }
    return character()?.name || '';
}

/** A message that can be quoted: it has text. */
function quotable(message) {
    return typeof message?.mes === 'string' && message.mes.trim() !== '';
}

/** Clears everything tied to the previous chat when another chat is open. Returns true if it did. */
function syncOwner() {
    const owner = chatIdentity();
    if (state.owner === owner) return false;
    state.owner = owner;
    state.sent = null;
    state.picked.clear();
    state.cache.clear();
    state.results = [];
    state.expanded.clear();
    state.token++;
    return true;
}

/**
 * Brings the picked messages of the open chat up to date with the chat: a message that moved
 * because earlier ones were deleted keeps its pick under its new number, an edited message
 * is quoted as it reads now, and a deleted one leaves the pick.
 */
function followLiveMessages() {
    const chat = ctx().chat ?? [];
    const file = currentFile();
    let dropped = 0;
    let changed = false;
    const next = new Map();
    for (const row of state.picked.values()) {
        if (!row.ref) {
            next.set(row.key, row);
            continue;
        }
        const index = chat[row.index] === row.ref ? row.index : chat.indexOf(row.ref);
        if (index < 0 || !quotable(row.ref)) {
            dropped++;
            changed = true;
            continue;
        }
        const fresh = snapshot(row.ref, file, index, row.ref);
        if (fresh.key !== row.key || fresh.text !== row.text || fresh.name !== row.name || fresh.role !== row.role) changed = true;
        next.set(fresh.key, fresh);
    }
    state.picked = next;
    if (dropped) toast('info', `${plural(dropped, 'picked message')} left the chat, so ${dropped === 1 ? 'it was' : 'they were'} taken out of Message Recall.`);
    return changed;
}

/* ------------------------------------------------------------------------------------------
 * Picking
 * ---------------------------------------------------------------------------------------- */
function isPicked(key) {
    return state.picked.has(key);
}

/** Adds or removes messages. Asks first when the quotes would grow very long. */
async function setPicked(rows, on) {
    if (syncOwner()) {
        renderAll();
        return;
    }
    const next = new Map(state.picked);
    for (const row of rows) {
        if (on) next.set(row.key, row);
        else next.delete(row.key);
    }
    if (on) {
        const size = quoteBlock(next.values(), settings().format).length;
        if (size > WARN_CHARS && quoteBlock(state.picked.values(), settings().format).length <= WARN_CHARS) {
            const ok = await confirmBox('Send this many quotes?',
                `The picked messages add up to about ${Math.ceil(size / 4).toLocaleString()} tokens (${size.toLocaleString()} characters). That may not fit in the model's context.`);
            if (!ok) {
                renderAll();
                return;
            }
        }
    }
    state.picked = next;
    renderAll();
}

function clearPicked() {
    state.picked.clear();
    renderAll();
}

function pickFromChat(index) {
    syncOwner();
    const message = ctx().chat?.[index];
    if (!hasChat() || !quotable(message)) return;
    const row = snapshot(message, currentFile(), index, message);
    setPicked([row], !isPicked(row.key));
}

/* ------------------------------------------------------------------------------------------
 * Sending: the generation interceptor
 * ---------------------------------------------------------------------------------------- */

/**
 * Called by SillyTavern for every real generation (not for dry runs) with the working copy of
 * the chat. Quotes go in only when this generation answers a message you just sent:
 * swipes, regenerations, continues, impersonation and quiet prompts leave the pick alone.
 * In a group the first reply to your message gets the quotes.
 */
globalThis.starkitMessageRecall = function starkitMessageRecall(chat, _contextSize, _abort, type) {
    try {
        if (type && !['normal', 'group_chat'].includes(type)) return;
        const waiting = state.sent;
        if (!waiting) return;
        state.sent = null;
        if (!settings().enabled || syncOwner() || Date.now() - waiting.at > SEND_WINDOW_MS) return;
        const c = ctx();
        const sent = waiting.message;
        // Only the copy made for the prompt is changed, never the chat itself.
        if (!Array.isArray(chat) || chat === c.chat) return;
        if (c.chat?.at(-1) !== sent || !sent.is_user || sent.is_system) return;
        followLiveMessages();
        if (!state.picked.size) return;
        const s = settings();
        const text = quoteBlock(state.picked.values(), s.format);
        if (attach(chat, text, s.placement, c.name1) && !s.keep) state.picked.clear();
    } catch (error) {
        console.error(LOG, 'could not add the quotes', error);
    } finally {
        renderAll();
    }
};

/* ------------------------------------------------------------------------------------------
 * Searching
 * ---------------------------------------------------------------------------------------- */
async function post(url, body) {
    const response = await fetch(url, { method: 'POST', headers: ctx().getRequestHeaders(), body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    return response.json();
}

/** The other chats of the open character or group. */
async function listChats() {
    const c = ctx();
    if (c.groupId) {
        const group = c.groups?.find(g => String(g.id) === String(c.groupId));
        return (group?.chats ?? []).map(id => ({ file: fileName(id), group: true }));
    }
    const char = character();
    if (!char) return [];
    const data = await post('/api/characters/chats', { avatar_url: char.avatar, simple: true });
    const list = Array.isArray(data) ? data : Object.values(data ?? {});
    return list
        .map(item => ({ file: fileName(item?.file_name), avatar: char.avatar, name: char.name }))
        .filter(item => item.file);
}

async function loadChat(entry) {
    if (state.cache.has(entry.file)) return state.cache.get(entry.file);
    const data = entry.group
        ? await post('/api/chats/group/get', { id: entry.file })
        : await post('/api/chats/get', { ch_name: entry.name, file_name: entry.file, avatar_url: entry.avatar });
    if (!Array.isArray(data)) throw new Error(`unexpected answer for ${entry.file}`);
    // The first line of a chat file is its metadata, not a message.
    const messages = data[0] && !('mes' in data[0]) ? data.slice(1) : data;
    state.cache.set(entry.file, messages);
    return messages;
}

function matcher(query, matchCase, wholeWord) {
    const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const source = wholeWord ? `(?<![\\p{L}\\p{N}_])${literal}(?![\\p{L}\\p{N}_])` : literal;
    return new RegExp(source, matchCase ? 'u' : 'iu');
}

function filters() {
    const on = id => Boolean(panel?.querySelector(`#${id}`)?.checked);
    return {
        matchCase: on('smr_case'),
        wholeWord: on('smr_whole'),
        roles: { user: on('smr_user'), character: on('smr_char'), system: on('smr_system') },
    };
}

/** Adds matching messages of one chat, newest first. Returns false once the limit is reached. */
function collect(messages, file, live, regex, f, out) {
    for (let index = messages.length - 1; index >= 0; index--) {
        const message = messages[index];
        if (!quotable(message) || !f.roles[roleOf(message)]) continue;
        let start = 0;
        let end = 0;
        if (regex) {
            const match = regex.exec(message.mes);
            if (!match) continue;
            start = match.index;
            end = match.index + match[0].length;
        }
        out.push({ ...snapshot(message, file, index, live ? message : null), start, end, live });
        if (out.length >= RESULT_LIMIT) return false;
    }
    return true;
}

function scheduleSearch() {
    clearTimeout(state.timer);
    state.token++;
    setStatus('Searching…', '…');
    state.timer = setTimeout(runSearch, 180);
}

async function runSearch() {
    clearTimeout(state.timer);
    if (!panel?.open) return;
    if (syncOwner()) renderAll();
    const token = ++state.token;
    const stillWanted = () => token === state.token && panel.open;
    const query = panel.querySelector('#smr_query').value.trim();
    const f = filters();
    const s = settings();
    state.expanded.clear();
    if (!hasChat()) {
        state.results = [];
        renderResults('Open a character or group chat first.');
        return;
    }
    const regex = query ? matcher(query, f.matchCase, f.wholeWord) : null;
    const results = [];
    const current = currentFile();
    let room = collect(ctx().chat ?? [], current, true, regex, f, results);
    let failed = 0;
    if (query && s.scope === 'all' && room) {
        state.results = results;
        renderResults('Searching your other chats…');
        try {
            const chats = await listChats();
            if (!stillWanted()) return;
            const seen = new Set([current]);
            for (const entry of chats) {
                if (seen.has(entry.file)) continue;
                seen.add(entry.file);
                try {
                    const messages = await loadChat(entry);
                    if (!stillWanted()) return;
                    room = collect(messages, entry.file, false, regex, f, results);
                    if (!room) break;
                } catch (error) {
                    if (!stillWanted()) return;
                    failed++;
                    console.warn(LOG, error);
                }
            }
        } catch (error) {
            if (!stillWanted()) return;
            failed++;
            console.warn(LOG, error);
        }
    }
    if (!stillWanted()) return;
    state.results = results;
    let status;
    if (!query) status = s.scope === 'all' ? 'Latest messages here. Type to search every chat.' : 'Latest messages in this chat';
    else status = results.length ? 'Matching messages' : 'No matches';
    if (!room) status = `First ${RESULT_LIMIT}. Narrow the search to see more.`;
    if (failed) status += ` (${plural(failed, 'chat')} could not be read)`;
    renderResults(status);
}

/* ------------------------------------------------------------------------------------------
 * The picker
 * ---------------------------------------------------------------------------------------- */
function placementSelect(id) {
    const current = settings().placement;
    return `<select id="${id}" class="text_pole smr-select" data-setting="placement">${PLACEMENT_OPTIONS.map(([value, text]) =>
        `<option value="${value}"${value === current ? ' selected' : ''}>${text}</option>`).join('')}</select>`;
}

function segHtml(key, options) {
    const current = settings()[key];
    return `<div class="starkit-look-seg smr-seg" role="group">${options.map(([value, text]) => `
        <button type="button" class="starkit-look-btn${current === value ? ' is-on' : ''}" data-set="${key}" data-value="${value}" aria-pressed="${current === value}">${text}</button>`).join('')}</div>`;
}

function switchHtml(id, text, checked) {
    return `<label class="smr-switch" for="${id}"><input type="checkbox" id="${id}"${checked ? ' checked' : ''}><span class="smr-track" aria-hidden="true"></span><span>${text}</span></label>`;
}

function buildPanel() {
    panel = document.createElement('dialog');
    panel.id = 'smr_panel';
    panel.className = 'smr-panel';
    panel.setAttribute('aria-labelledby', 'smr_title');
    panel.innerHTML = `
      <div class="smr-head">
        <span class="smr-emblem" aria-hidden="true"><i class="fa-solid fa-quote-left"></i></span>
        <div class="smr-titles">
          <h3 id="smr_title">Message Recall</h3>
          <small id="smr_where"></small>
        </div>
        <button type="button" class="smr-icon smr-close" data-act="close" title="Close" aria-label="Close"><i class="fa-solid fa-xmark"></i></button>
      </div>
      <div class="smr-searchrow">
        <i class="fa-solid fa-magnifying-glass smr-dim" aria-hidden="true"></i>
        <input id="smr_query" class="smr-input" type="search" autocomplete="off" placeholder="Search messages…" aria-label="Search messages">
        <button type="button" class="smr-icon" data-act="options" title="Search and send options" aria-label="Search and send options" aria-controls="smr_opts" aria-expanded="false"><i class="fa-solid fa-sliders"></i></button>
        <button type="button" class="smr-icon" data-act="refresh" title="Search again, reloading other chats" aria-label="Search again"><i class="fa-solid fa-rotate"></i></button>
      </div>
      <div id="smr_opts" class="smr-opts" hidden>
        <div class="smr-opt">
          <span class="smr-opt-label">Search in</span>
          <div class="smr-scope-seg"></div>
        </div>
        <div class="smr-checks">
          ${switchHtml('smr_case', 'Match case', false)}
          ${switchHtml('smr_whole', 'Whole word', false)}
          ${switchHtml('smr_user', 'Your messages', true)}
          ${switchHtml('smr_char', 'Character messages', true)}
          ${switchHtml('smr_system', 'Hidden and system', false)}
        </div>
        <div class="smr-opt">
          <label class="smr-opt-label" for="smr_place_panel">Send quotes</label>
          <div class="smr-place-slot"></div>
        </div>
      </div>
      <div class="smr-status">
        <span id="smr_status" role="status"></span>
        <span id="smr_count" class="smr-count"></span>
        <button type="button" class="smr-text-btn smr-small" data-act="pick-all">Pick all</button>
      </div>
      <div id="smr_results" class="smr-results" role="list"></div>
      <div class="smr-foot">
        <button type="button" class="smr-tally" data-act="review" aria-expanded="false" aria-controls="smr_review">
          <i class="fa-solid fa-chevron-up smr-tally-chev" aria-hidden="true"></i>
          <b id="smr_tally"></b>
          <small id="smr_tokens"></small>
        </button>
        <div id="smr_review" class="smr-review" hidden>
          <div id="smr_tray" class="smr-tray"></div>
          <details class="smr-preview">
            <summary>Preview what the model gets</summary>
            <pre id="smr_preview"></pre>
          </details>
        </div>
        <div class="smr-actions">
          ${switchHtml('smr_keep', 'Keep after sending', settings().keep)}
          <span class="smr-spacer"></span>
          <button type="button" class="smr-text-btn smr-danger" data-act="clear">Clear</button>
          <button type="button" class="smr-text-btn smr-primary" data-act="done">Done</button>
        </div>
      </div>`;
    document.body.append(panel);

    panel.addEventListener('click', onPanelClick);
    panel.addEventListener('change', onPanelChange);
    panel.querySelector('#smr_query').addEventListener('input', scheduleSearch);
    panel.addEventListener('close', () => {
        state.token++;
        clearTimeout(state.timer);
    });
    // A click on the dimmed area around the picker closes it.
    panel.addEventListener('mousedown', event => {
        if (event.target !== panel || compact.matches) return;
        const box = panel.getBoundingClientRect();
        const inside = event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
        if (!inside) panel.close();
    });
    window.visualViewport?.addEventListener('resize', fitViewport);
    window.visualViewport?.addEventListener('scroll', fitViewport);
}

/** Phones shrink the visible area for the keyboard without changing 100dvh. */
function fitViewport() {
    if (!panel?.open) return;
    const view = window.visualViewport;
    panel.style.setProperty('--smr-vh', `${Math.round(view?.height ?? window.innerHeight)}px`);
    panel.style.setProperty('--smr-vtop', `${Math.round(view?.offsetTop ?? 0)}px`);
}

function openPanel({ review = false } = {}) {
    if (!panel) return;
    if (syncOwner()) renderAll();
    state.reviewOpen = review && state.picked.size > 0;
    if (state.reviewOpen) state.optionsOpen = false;
    renderPanelChrome();
    renderPicked();
    if (!panel.open) panel.showModal();
    fitViewport();
    runSearch();
    const touch = compact.matches || window.matchMedia('(pointer: coarse)').matches;
    if (!touch) panel.querySelector('#smr_query').focus();
    else panel.querySelector('.smr-close').focus();
}

function closePanel() {
    if (panel?.open) panel.close();
}

function setStatus(text, count) {
    if (!panel) return;
    panel.querySelector('#smr_status').textContent = text;
    panel.querySelector('#smr_count').textContent = count ?? '';
}

function renderPanelChrome() {
    if (!panel) return;
    const s = settings();
    const where = chatTitle();
    panel.querySelector('#smr_where').textContent = hasChat()
        ? `${where ? `${where} · ` : ''}${s.scope === 'all' ? 'every chat' : 'this chat'}`
        : 'No chat open';
    panel.querySelector('#smr_query').placeholder = s.scope === 'all' ? 'Search every chat…' : 'Search this chat…';
    panel.querySelector('.smr-scope-seg').innerHTML = segHtml('scope', [['current', 'This chat'], ['all', 'Every chat']]);
    panel.querySelector('.smr-place-slot').innerHTML = placementSelect('smr_place_panel');
    panel.querySelector('#smr_keep').checked = s.keep;
    const opts = panel.querySelector('#smr_opts');
    opts.hidden = !state.optionsOpen;
    panel.querySelector('[data-act="options"]').setAttribute('aria-expanded', String(state.optionsOpen));
    panel.querySelector('[data-act="options"]').classList.toggle('is-on', state.optionsOpen);
}

/** The excerpt shown for a result: the match with some text around it, or the start of the message. */
function snippetHtml(row) {
    const text = row.text;
    if (row.end <= row.start) return escapeHtml(text.slice(0, 400));
    const before = compact.matches ? 30 : 70;
    const from = Math.max(0, row.start - before);
    const to = Math.min(text.length, row.end + 240);
    return `${from ? '… ' : ''}${escapeHtml(text.slice(from, row.start))}<mark>${escapeHtml(text.slice(row.start, row.end))}</mark>${escapeHtml(text.slice(row.end, to))}${to < text.length ? ' …' : ''}`;
}

const ROLE_LABEL = { user: 'You', character: 'Char', system: 'System' };

function resultHtml(row) {
    const on = isPicked(row.key);
    const open = state.expanded.has(row.key);
    const from = row.live ? '' : `<span class="smr-file" title="${escapeHtml(row.file)}"><i class="fa-regular fa-folder-open" aria-hidden="true"></i> ${escapeHtml(row.file)}</span>`;
    return `
      <div class="smr-result${on ? ' is-on' : ''}${open ? ' is-open' : ''}" role="listitem" data-key="${escapeHtml(row.key)}">
        <button type="button" class="smr-check" data-act="toggle" role="checkbox" aria-checked="${on}" aria-label="Pick message ${row.index} by ${escapeHtml(row.name)}">
          <i class="fa-solid fa-check" aria-hidden="true"></i>
        </button>
        <div class="smr-result-body" data-act="toggle">
          <div class="smr-meta">
            <b class="smr-name">${escapeHtml(row.name)}</b>
            <span class="smr-badge smr-badge-${row.role}">${ROLE_LABEL[row.role]}</span>
            <span class="smr-id">#${row.index}</span>
            ${from}
          </div>
          <div class="smr-snippet">${open ? escapeHtml(row.text) : snippetHtml(row)}</div>
        </div>
        <button type="button" class="smr-icon smr-expand" data-act="expand" aria-expanded="${open}" title="${open ? 'Show less' : 'Read the whole message'}" aria-label="${open ? 'Show less' : 'Read the whole message'}">
          <i class="fa-solid fa-chevron-down" aria-hidden="true"></i>
        </button>
      </div>`;
}

function renderResults(status) {
    if (!panel) return;
    const box = panel.querySelector('#smr_results');
    box.innerHTML = state.results.length
        ? state.results.map(resultHtml).join('')
        : `<div class="smr-empty"><i class="fa-solid fa-satellite-dish" aria-hidden="true"></i><span>${escapeHtml(status)}</span></div>`;
    setStatus(status, state.results.length ? String(state.results.length) : '');
    panel.querySelector('[data-act="pick-all"]').disabled = !state.results.length || state.results.every(r => isPicked(r.key));
    box.scrollTop = 0;
}

/** Updates the result rows' picked state without redrawing the list. */
function paintResults() {
    if (!panel) return;
    for (const item of panel.querySelectorAll('.smr-result')) {
        const on = isPicked(item.dataset.key);
        item.classList.toggle('is-on', on);
        item.querySelector('.smr-check').setAttribute('aria-checked', String(on));
    }
    panel.querySelector('[data-act="pick-all"]').disabled = !state.results.length || state.results.every(r => isPicked(r.key));
}

function renderPicked() {
    if (!panel) return;
    const s = settings();
    const count = state.picked.size;
    const text = quoteBlock(state.picked.values(), s.format);
    panel.querySelector('#smr_tally').textContent = count ? `${plural(count, 'message')} picked` : 'Nothing picked yet';
    panel.querySelector('#smr_tokens').textContent = count ? `~${estimateTokens(text).toLocaleString()} tokens` : '';
    panel.querySelector('#smr_preview').textContent = text;
    panel.querySelector('[data-act="clear"]').disabled = !count;
    if (!count) state.reviewOpen = false;
    const tally = panel.querySelector('.smr-tally');
    tally.disabled = !count;
    tally.setAttribute('aria-expanded', String(state.reviewOpen));
    tally.classList.toggle('is-open', state.reviewOpen);
    panel.querySelector('#smr_review').hidden = !state.reviewOpen;
    panel.classList.toggle('smr-reviewing', state.reviewOpen);
    const rows = sortRows(state.picked.values());
    panel.querySelector('#smr_tray').innerHTML = rows.map(row => `
        <div class="smr-tray-item" data-key="${escapeHtml(row.key)}">
          <span class="smr-id">#${row.index}</span>
          <span class="smr-tray-text"><b>${escapeHtml(row.name)}</b> ${escapeHtml(row.text.slice(0, 140))}</span>
          ${row.ref ? '' : `<span class="smr-file" title="${escapeHtml(row.file)}">${escapeHtml(row.file)}</span>`}
          <button type="button" class="smr-icon smr-small-icon" data-act="unpick" title="Take out" aria-label="Take out message ${row.index} by ${escapeHtml(row.name)}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
        </div>`).join('');
    const done = panel.querySelector('[data-act="done"]');
    done.textContent = count ? 'Back to chat' : 'Done';
    paintResults();
}

async function onPanelClick(event) {
    const set = event.target.closest('[data-set]');
    if (set) {
        changeSetting(set.dataset.set, settingValue(set.dataset.value));
        return;
    }
    const button = event.target.closest('[data-act]');
    if (!button || button.disabled) return;
    const act = button.dataset.act;
    const item = button.closest('[data-key]');
    const key = item?.dataset.key;
    switch (act) {
        case 'close':
            closePanel();
            break;
        case 'done':
            closePanel();
            document.getElementById('send_textarea')?.focus();
            break;
        case 'options':
            state.optionsOpen = !state.optionsOpen;
            // Only one of the two folded parts is open at a time, so the results keep their room.
            if (state.optionsOpen) state.reviewOpen = false;
            renderPanelChrome();
            renderPicked();
            break;
        case 'review':
            state.reviewOpen = !state.reviewOpen;
            if (state.reviewOpen) state.optionsOpen = false;
            renderPanelChrome();
            renderPicked();
            break;
        case 'refresh':
            state.cache.clear();
            runSearch();
            break;
        case 'pick-all':
            await setPicked(state.results.filter(r => !isPicked(r.key)), true);
            break;
        case 'clear':
            clearPicked();
            break;
        case 'toggle': {
            // Selecting text in an open message should not pick it.
            if (window.getSelection()?.toString() && button.classList.contains('smr-result-body')) return;
            const row = state.results.find(r => r.key === key);
            if (row) await setPicked([row], !isPicked(key));
            break;
        }
        case 'expand': {
            if (state.expanded.has(key)) state.expanded.delete(key);
            else state.expanded.add(key);
            const row = state.results.find(r => r.key === key);
            if (row && item) {
                const fresh = document.createElement('div');
                fresh.innerHTML = resultHtml(row);
                item.replaceWith(fresh.firstElementChild);
            }
            break;
        }
        case 'unpick': {
            const row = state.picked.get(key);
            if (row) await setPicked([row], false);
            break;
        }
    }
}

function onPanelChange(event) {
    const target = event.target;
    if (target.dataset.setting) {
        changeSetting(target.dataset.setting, target.value);
        return;
    }
    if (target.id === 'smr_keep') {
        changeSetting('keep', target.checked);
        return;
    }
    if (['smr_case', 'smr_whole', 'smr_user', 'smr_char', 'smr_system'].includes(target.id)) scheduleSearch();
}

/* ------------------------------------------------------------------------------------------
 * The bar above the chat box, the message buttons and the wand menu
 * ---------------------------------------------------------------------------------------- */
function buildBar() {
    bar = document.createElement('div');
    bar.id = 'smr_bar';
    bar.className = 'smr-bar';
    bar.hidden = true;
    bar.innerHTML = `
      <button type="button" class="smr-bar-open" data-act="bar-open" title="Review the picked messages">
        <i class="fa-solid fa-quote-left" aria-hidden="true"></i>
        <span class="smr-bar-text"></span>
      </button>
      <button type="button" class="smr-bar-clear" data-act="bar-clear" title="Clear the picked messages" aria-label="Clear the picked messages"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>`;
    bar.addEventListener('click', event => {
        const act = event.target.closest('[data-act]')?.dataset.act;
        if (act === 'bar-open') openPanel({ review: true });
        else if (act === 'bar-clear') clearPicked();
    });
    const form = document.getElementById('send_form');
    if (form) form.prepend(bar);
    else document.body.append(bar);
}

function renderBar() {
    if (!bar) return;
    const count = state.picked.size;
    const s = settings();
    bar.hidden = !count || !s.enabled;
    const text = quoteBlock(state.picked.values(), s.format);
    bar.querySelector('.smr-bar-text').innerHTML =
        `<b>${plural(count, 'quote')}</b><span class="smr-bar-when">${s.keep ? 'with every message' : 'with your next message'}</span><span class="smr-bar-tokens">~${estimateTokens(text).toLocaleString()} tokens</span>`;
}

function buildWand() {
    const menu = document.getElementById('extensionsMenu');
    if (!menu) return;
    wand = document.createElement('div');
    wand.id = 'smr_wand';
    wand.className = 'list-group-item flex-container flexGap5 interactable';
    wand.tabIndex = 0;
    wand.setAttribute('role', 'button');
    wand.innerHTML = '<div class="fa-solid fa-quote-left extensionsMenuExtensionButton"></div><span>Message Recall</span><span class="smr-wand-count"></span>';
    wand.addEventListener('click', () => openPanel());
    wand.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            openPanel();
        }
    });
    menu.append(wand);
}

function renderWand() {
    if (!wand) return;
    wand.querySelector('.smr-wand-count').textContent = state.picked.size ? String(state.picked.size) : '';
}

/** Adds the quote button to each message's "…" menu and marks the picked messages. */
function decorateMessages() {
    const chat = ctx().chat ?? [];
    const file = currentFile();
    const enabled = settings().enabled && hasChat();
    for (const el of document.querySelectorAll('#chat .mes[mesid]')) {
        const index = Number(el.getAttribute('mesid'));
        const message = chat[index];
        const tray = el.querySelector('.extraMesButtons');
        let button = tray?.querySelector('.smr-quote');
        const can = enabled && quotable(message);
        const on = can && isPicked(keyOf(file, index));
        el.classList.toggle('smr-picked', on);
        if (!tray) continue;
        if (!can) {
            button?.remove();
            continue;
        }
        if (!button) {
            button = document.createElement('div');
            button.className = 'mes_button smr-quote fa-solid fa-quote-left interactable';
            button.setAttribute('role', 'button');
            button.tabIndex = 0;
            tray.prepend(button);
        }
        const title = on ? 'Take out of Message Recall' : 'Send with my next message';
        button.classList.toggle('is-on', on);
        button.setAttribute('aria-pressed', String(on));
        button.title = title;
        button.setAttribute('aria-label', title);
    }
}

let decorateQueued = false;
function decorateSoon() {
    if (decorateQueued) return;
    decorateQueued = true;
    requestAnimationFrame(() => {
        decorateQueued = false;
        decorateMessages();
    });
}

function onChatClick(event) {
    const button = event.target.closest('.smr-quote');
    if (!button) return;
    event.preventDefault();
    const index = Number(button.closest('.mes')?.getAttribute('mesid'));
    if (Number.isInteger(index)) pickFromChat(index);
}

function onChatKey(event) {
    if ((event.key === 'Enter' || event.key === ' ') && event.target.closest?.('.smr-quote')) {
        event.preventDefault();
        event.target.click();
    }
}

/* ------------------------------------------------------------------------------------------
 * Settings panel
 * ---------------------------------------------------------------------------------------- */
/** Seg buttons carry their value as text; "true" and "false" stand for on and off. */
function settingValue(raw) {
    return raw === 'true' ? true : raw === 'false' ? false : raw;
}

function changeSetting(key, value) {
    const s = settings();
    if (s[key] === value) return;
    s[key] = value;
    saveSettings();
    if (key === 'scope' && panel?.open) {
        renderPanelChrome();
        scheduleSearch();
    }
    renderAll();
}

function renderSettings() {
    const box = settingsBox?.querySelector('.smr-settings-body');
    if (!box) return;
    const s = settings();
    box.innerHTML = `
      <label class="checkbox_label" for="smr_enabled">
        <input type="checkbox" id="smr_enabled"${s.enabled ? ' checked' : ''}>
        <span>Enabled</span>
      </label>
      <div class="smr-field">
        <label for="smr_place_settings">Where the quotes go</label>
        ${placementSelect('smr_place_settings')}
        <small>${s.placement === 'with'
            ? 'The quotes are put in front of what you typed, inside the same message.'
            : 'The quotes go in a message of their own, sent as you, placed that many messages from the end.'}</small>
      </div>
      <div class="smr-field">
        <label>Send the picked messages with</label>
        ${segHtml('keep', [[false, 'Next message'], [true, 'Every message']])}
        <small>${s.keep
            ? 'The picked messages go with every message you send in this chat until you clear them.'
            : 'The picked messages go with your next message only.'}</small>
      </div>
      <div class="smr-field">
        <label>Quote style</label>
        ${segHtml('format', [['text', 'Readable'], ['json', 'JSON']])}
        <small>${s.format === 'json'
            ? 'One JSON line per quote, with chat, message number, speaker, role and text.'
            : 'Each quote under a short header with its message number, speaker and role.'}</small>
      </div>
      <div class="smr-field">
        <label>Search in</label>
        ${segHtml('scope', [['current', 'This chat'], ['all', 'Every chat']])}
        <small>Every chat means every saved chat with the same character or group.</small>
      </div>
      <hr class="sysHR">
      <div class="smr-field">
        <label>This chat</label>
        <div class="smr-chatinfo"></div>
        <div class="smr-row">
          <div class="menu_button" data-act="open"><i class="fa-solid fa-quote-left"></i> Pick messages</div>
          <div class="menu_button" data-act="clear"><i class="fa-solid fa-broom"></i> Clear</div>
        </div>
      </div>
      <div class="smr-help">
        <small>Open a message's <i class="fa-solid fa-ellipsis"></i> menu and tap <i class="fa-solid fa-quote-left"></i> to pick it, or pick from the wand menu or with Ctrl+Shift+M. Only the copy sent to the model gets the quotes; your saved chat keeps just what you typed.</small>
      </div>`;
    renderSettingsInfo();
}

function renderSettingsInfo() {
    const info = settingsBox?.querySelector('.smr-chatinfo');
    if (!info) return;
    if (!hasChat()) {
        info.textContent = 'No chat open.';
        return;
    }
    const count = state.picked.size;
    const tokens = estimateTokens(quoteBlock(state.picked.values(), settings().format));
    info.textContent = count ? `${plural(count, 'message')} picked, about ${tokens.toLocaleString()} tokens.` : 'Nothing picked.';
}

function buildSettings() {
    const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!container) {
        console.warn(LOG, 'Extensions settings container not found');
        return;
    }
    container.insertAdjacentHTML('beforeend', `
      <div id="smr_settings" class="smr-settings">
        <div class="inline-drawer">
          <div class="inline-drawer-toggle inline-drawer-header">
            <b>Starkit Message Recall</b>
            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
          </div>
          <div class="inline-drawer-content">
            <div class="smr-settings-body"></div>
          </div>
        </div>
      </div>`);
    settingsBox = container.querySelector('#smr_settings');
    settingsBox.querySelector('.inline-drawer-content').append(buildStarkitLookControls());
    settingsBox.addEventListener('click', event => {
        const set = event.target.closest('[data-set]');
        if (set) {
            changeSetting(set.dataset.set, settingValue(set.dataset.value));
            return;
        }
        const act = event.target.closest('[data-act]')?.dataset.act;
        if (act === 'open') openPanel();
        else if (act === 'clear') clearPicked();
    });
    settingsBox.addEventListener('change', event => {
        if (event.target.id === 'smr_enabled') changeSetting('enabled', event.target.checked);
        else if (event.target.dataset.setting) changeSetting(event.target.dataset.setting, event.target.value);
    });
    renderSettings();
}

function renderAll() {
    renderBar();
    renderWand();
    renderPicked();
    renderSettings();
    decorateSoon();
}

/* ---------- Starkit look ----------
 * Three looks: Space Age (the default), Cosmic Arcade, and Classic, which follows your
 * SillyTavern theme. This extension has two choices of its own, which change only this extension:
 *   panelStyle  its settings panel
 *   style       everything outside it (the picker, the quote bar and the picked messages)
 * They are saved in extensionSettings.starkit.ships.smr. The Starkit Hangar's choices are
 * saved at the top of extensionSettings.starkit and set every Starkit extension at once: they
 * clear each extension's own choice, and a choice left unset here follows the Hangar.
 * Cosmic Arcade is built on Space Age: both put the Space Age class on <body>, and Arcade adds
 * its own class, which recolours and reshapes the Space Age rules.
 * Every copy of the controls listens for "starkit:look" to stay in step. */
const STARKIT_ID = 'smr';
const STARKIT_LOOKS = [
    { key: 'panelStyle', cls: 'smr-space-age-panels', arcade: 'smr-arcade-panels', label: 'Settings panel', hint: 'These settings' },
    { key: 'style', cls: 'smr-space-age', arcade: 'smr-arcade', label: 'Outside the panel', hint: 'The message picker, the quote bar and picked messages' },
];
const STARKIT_THEMES = [
    { value: 'space-age', name: 'Space Age', note: "Retro '72 sunset stripes" },
    { value: 'arcade', name: 'Cosmic Arcade', note: 'Neon, pixel type and scanlines' },
    { value: 'classic', name: 'Classic', note: 'Follows your SillyTavern theme' },
];

function normalizeStarkitLook(value) {
    return value === 'classic' || value === 'arcade' ? value : 'space-age';
}

function getStarkitLook(key) {
    const all = SillyTavern.getContext().extensionSettings?.starkit ?? {};
    const own = all.ships?.[STARKIT_ID] ?? {};
    // Before there were two switches, "style" set both; the panels follow it until set on their own.
    const value = own[key] ?? (key === 'panelStyle' ? (all.panelStyle ?? all.style) : all.style);
    return normalizeStarkitLook(value);
}

function applyStarkitStyle() {
    try {
        for (const look of STARKIT_LOOKS) {
            const value = getStarkitLook(look.key);
            document.body.classList.toggle(look.cls, value !== 'classic');
            document.body.classList.toggle(look.arcade, value === 'arcade');
        }
    } catch { /* keep the current look */ }
}

// The Hangar, or this extension's own controls, changed a look.
document.addEventListener('starkit:look', applyStarkitStyle);

function setStarkitLook(key, value) {
    const c = SillyTavern.getContext();
    const isObject = v => v && typeof v === 'object';
    if (!isObject(c.extensionSettings.starkit)) c.extensionSettings.starkit = {};
    const all = c.extensionSettings.starkit;
    if (!isObject(all.ships)) all.ships = {};
    if (!isObject(all.ships[STARKIT_ID])) all.ships[STARKIT_ID] = {};
    all.ships[STARKIT_ID][key] = normalizeStarkitLook(value);
    c.saveSettingsDebounced();
    document.dispatchEvent(new CustomEvent('starkit:look'));
}

/** Three colour dots that preview a look. */
function starkitSwatch(value) {
    return `<span class="starkit-sw starkit-sw-${value}" aria-hidden="true"><i></i><i></i><i></i></span>`;
}

/** The two Look dropdowns, ready to drop into a settings drawer. */
function buildStarkitLookControls() {
    const box = document.createElement('div');
    box.className = 'starkit-look';
    let openKey = null;
    const paint = () => {
        box.innerHTML = '<div class="starkit-look-title">Look <small>this extension only</small></div>' + STARKIT_LOOKS.map(look => {
            const current = getStarkitLook(look.key);
            const theme = STARKIT_THEMES.find(t => t.value === current);
            const open = openKey === look.key;
            const options = STARKIT_THEMES.map(t => `
                <button type="button" role="option" class="starkit-dd-opt${t.value === current ? ' is-on' : ''}" data-key="${look.key}" data-value="${t.value}" aria-selected="${t.value === current}">
                    ${starkitSwatch(t.value)}<span class="starkit-dd-text"><b>${t.name}</b><small>${t.note}</small></span><i class="fa-solid fa-check starkit-dd-check" aria-hidden="true"></i>
                </button>`).join('');
            return `<div class="starkit-look-row">
                <div class="starkit-look-text"><span>${look.label}</span><small>${look.hint}</small></div>
                <div class="starkit-dd${open ? ' is-open' : ''}">
                    <button type="button" class="starkit-dd-btn" data-toggle="${look.key}" aria-haspopup="listbox" aria-expanded="${open}" aria-label="${look.label}: ${theme.name}">
                        ${starkitSwatch(current)}<span class="starkit-dd-name">${theme.name}</span><i class="fa-solid fa-chevron-down starkit-dd-chev" aria-hidden="true"></i>
                    </button>
                    <div class="starkit-dd-menu" role="listbox" aria-label="${look.label}"${open ? '' : ' hidden'}>${options}</div>
                </div>
            </div>`;
        }).join('');
    };
    box.addEventListener('click', event => {
        const toggle = event.target.closest('.starkit-dd-btn');
        if (toggle) {
            openKey = openKey === toggle.dataset.toggle ? null : toggle.dataset.toggle;
            paint();
            box.querySelector('.starkit-dd.is-open .starkit-dd-opt.is-on')?.focus();
            return;
        }
        const option = event.target.closest('.starkit-dd-opt');
        if (option) {
            openKey = null;
            setStarkitLook(option.dataset.key, option.dataset.value);
            box.querySelector(`.starkit-dd-btn[data-toggle="${option.dataset.key}"]`)?.focus();
        }
    });
    box.addEventListener('keydown', event => {
        if (event.key === 'Escape' && openKey) {
            const key = openKey;
            openKey = null;
            paint();
            box.querySelector(`.starkit-dd-btn[data-toggle="${key}"]`)?.focus();
        }
    });
    document.addEventListener('pointerdown', event => {
        if (openKey && !box.contains(event.target)) {
            openKey = null;
            paint();
        }
    });
    document.addEventListener('starkit:look', paint);
    paint();
    return box;
}

/* ------------------------------------------------------------------------------------------
 * Events and start-up
 * ---------------------------------------------------------------------------------------- */
function bindEvents() {
    const { eventSource, event_types: types, eventTypes } = ctx();
    const E = types ?? eventTypes ?? {};
    const on = (name, handler) => {
        if (!E[name]) return;
        eventSource.on(E[name], (...args) => {
            try {
                handler(...args);
            } catch (error) {
                console.error(LOG, `${name} handler failed`, error);
            }
        });
    };

    on('CHAT_CHANGED', () => {
        syncOwner();
        renderAll();
        if (panel?.open) {
            renderPanelChrome();
            runSearch();
        }
    });
    // A message you send is remembered so the interceptor can tell it apart from a swipe,
    // regeneration or continue that happens to have your message last.
    on('MESSAGE_SENT', index => {
        syncOwner();
        const message = ctx().chat?.[Number(index)];
        state.sent = state.picked.size && settings().enabled && message?.is_user ? { message, at: Date.now() } : null;
    });
    for (const name of ['GENERATION_STOPPED', 'GENERATION_ENDED']) {
        on(name, () => { state.sent = null; });
    }
    for (const name of ['MESSAGE_EDITED', 'MESSAGE_DELETED', 'MESSAGE_SWIPED', 'MESSAGE_UPDATED', 'MESSAGE_RECEIVED', 'MESSAGE_SENT', 'CHARACTER_MESSAGE_RENDERED', 'USER_MESSAGE_RENDERED', 'MORE_MESSAGES_LOADED']) {
        on(name, () => {
            if (syncOwner() || followLiveMessages()) renderAll();
            else decorateSoon();
        });
    }
}

function watchChat() {
    const chat = document.getElementById('chat');
    if (!chat) return;
    chat.addEventListener('click', onChatClick);
    chat.addEventListener('keydown', onChatKey);
    new MutationObserver(decorateSoon).observe(chat, { childList: true });
}

function onShortcut(event) {
    if (event.ctrlKey && event.shiftKey && !event.altKey && event.code === 'KeyM') {
        event.preventDefault();
        if (panel?.open) closePanel();
        else openPanel();
    }
}

function init() {
    if (document.getElementById('smr_panel')) return;
    settings();
    applyStarkitStyle();
    state.owner = chatIdentity();
    buildPanel();
    buildBar();
    buildWand();
    buildSettings();
    watchChat();
    bindEvents();
    document.addEventListener('keydown', onShortcut);
    compact.addEventListener?.('change', () => panel?.open && renderPicked());
    renderAll();
    console.log(LOG, `v${VERSION} ready`);
}

try {
    const { eventSource, event_types: E } = ctx();
    if (eventSource && E?.APP_READY) eventSource.once?.(E.APP_READY, init);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
    else init();
} catch (error) {
    console.error(LOG, 'failed to start', error);
}
