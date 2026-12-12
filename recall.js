/**
 * Starkit Message Recall: the part that builds what the model sees.
 *
 * Nothing here touches the page or SillyTavern itself, so it can be tested on its own
 * (node tests/recall.test.mjs). It works on plain snapshots of messages and on the working
 * copy of the chat that SillyTavern hands to a generation interceptor.
 */

/** 'user', 'character' or 'system', the way the picker and the quotes name a message's sender. */
export function roleOf(message) {
    if (message?.is_system) return 'system';
    return message?.is_user ? 'user' : 'character';
}

/** The key a picked message is stored under: its chat and its number in that chat. */
export function keyOf(file, index) {
    return JSON.stringify([String(file), Number(index)]);
}

/**
 * A copy of a message as it was picked. `ref` is the live message object for messages in the
 * open chat, so the pick can follow the message when earlier ones are deleted or it is edited.
 */
export function snapshot(message, file, index, ref = null) {
    const role = roleOf(message);
    return {
        key: keyOf(file, index),
        file: String(file),
        index: Number(index),
        role,
        name: String(message?.name || role),
        text: String(message?.mes ?? ''),
        ref,
    };
}

/**
 * Picked messages grouped by chat, oldest first within each chat. Other chats come first and
 * the open chat last, so its quotes sit closest to the new message.
 */
export function sortRows(rows) {
    return [...rows].sort((a, b) =>
        Number(Boolean(a.ref)) - Number(Boolean(b.ref))
        || a.file.localeCompare(b.file, undefined, { numeric: true })
        || a.index - b.index);
}

export const OPEN_LINE = '[Recalled messages: earlier messages the user picked to bring back into this conversation. Treat them as quoted background for the user\'s next message, not as new turns.]';
export const CLOSE_LINE = '[End of recalled messages.]';

/**
 * The block of quotes sent to the model.
 * 'text' writes each quote under a small header; 'json' writes one JSON object per quote.
 */
export function quoteBlock(rows, format = 'text') {
    const sorted = sortRows(rows);
    if (!sorted.length) return '';
    if (format === 'json') {
        return [
            OPEN_LINE,
            ...sorted.map(r => JSON.stringify({ chat: r.file, message: r.index, speaker: r.name, role: r.role, text: r.text })),
            CLOSE_LINE,
        ].join('\n');
    }
    const parts = [OPEN_LINE];
    let file = null;
    for (const r of sorted) {
        if (r.file !== file) {
            file = r.file;
            parts.push(`From the chat "${file}":`);
        }
        parts.push(`#${r.index} ${r.name} (${r.role}):\n${r.text}`);
    }
    parts.push(CLOSE_LINE);
    return parts.join('\n\n');
}

/** A rough token count: about four characters to a token. */
export function estimateTokens(text) {
    return Math.ceil(String(text ?? '').length / 4);
}

export const PLACEMENTS = ['with', '0', '1', '2', '4'];

/**
 * Puts the quotes into the working copy of the chat.
 *   'with'            in front of the newest user message, in the same message
 *   '0' '1' '2' '4'   as a separate user message that many messages from the end
 * The newest message is replaced with a copy rather than changed, so the saved chat and
 * other extensions holding the same object never see the quotes.
 * Returns true when the quotes went in.
 */
export function attach(chat, text, placement, userName) {
    if (!text || !Array.isArray(chat) || !chat.length) return false;
    if (placement === 'with') {
        const last = chat[chat.length - 1];
        if (!last?.is_user || last.is_system) return false;
        chat[chat.length - 1] = { ...last, mes: `${text}\n\n${last.mes ?? ''}` };
        return true;
    }
    if (!PLACEMENTS.includes(String(placement))) return false;
    const depth = Number(placement);
    chat.splice(Math.max(0, chat.length - depth), 0, {
        name: userName,
        is_user: true,
        is_system: false,
        send_date: '',
        mes: text,
        extra: {},
    });
    return true;
}
