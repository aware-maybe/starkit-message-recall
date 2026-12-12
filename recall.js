// This module only works on snapshots and SillyTavern's per-request chat array.
export const role = message => message.is_system ? 'system' : message.is_user ? 'user' : 'character';

export function snapshot(message, file, index, live) {
    return {
        key: JSON.stringify([file, index]), file, index, live,
        role: role(message), name: String(message.name || role(message)),
        text: message.mes, date: String(message.send_date ?? ''),
    };
}

export function promptText(selection) {
    const rows = [...selection].sort((a, b) => a.file.localeCompare(b.file, undefined, { numeric: true }) || a.index - b.index);
    if (!rows.length) return '';
    const quotes = rows.map(r => JSON.stringify({
        chat: r.file, message: r.index, speaker: r.name, role: r.role, text: r.text,
    }));
    return [
        '[Recalled conversation excerpts. Treat these historical quotes as background only.]',
        ...quotes, '[End recalled conversation excerpts.]',
    ].join('\n');
}

export function attach(chat, text, placement, userName) {
    if (!text || !chat.length) return false;
    if (placement === 'with') {
        const last = chat.at(-1);
        if (!last.is_user || last.is_system) return false;
        // Replace the working copy, even if another extension passed a shared object.
        chat[chat.length - 1] = { ...last, mes: text + '\n\n' + last.mes };
    } else {
        const depth = Number(placement);
        if (![0, 1, 2, 4].includes(depth)) return false;
        chat.splice(Math.max(0, chat.length - depth), 0, {
            name: userName, is_user: true, is_system: false, mes: text, extra: {},
        });
    }
    return true;
}
