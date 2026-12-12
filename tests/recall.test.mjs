// Run with: node tests/recall.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { attach, CLOSE_LINE, estimateTokens, keyOf, OPEN_LINE, quoteBlock, roleOf, snapshot, sortRows } from '../recall.js';

const sam = { name: 'Sam', mes: 'First line\n"second line"', is_user: true };
const alex = { name: 'Alex', mes: 'I found it.', is_user: false };
const note = { name: 'System', mes: 'Hidden note', is_user: false, is_system: true };

const picked = [
    snapshot(alex, 'Chat B', 3),
    snapshot(alex, 'Chat A', 10, alex),
    snapshot(sam, 'Chat A', 2, sam),
];

test('roles and keys', () => {
    assert.equal(roleOf(sam), 'user');
    assert.equal(roleOf(alex), 'character');
    assert.equal(roleOf(note), 'system');
    assert.equal(snapshot(sam, 'Chat A', 2).key, keyOf('Chat A', 2));
    assert.notEqual(keyOf('Chat A', 2), keyOf('Chat A', 3));
    assert.equal(snapshot({ mes: 'x' }, 'f', 0).name, 'character');
});

test('quotes are grouped by chat, other chats first, then by message number', () => {
    assert.deepEqual(sortRows(picked).map(r => [r.file, r.index]), [['Chat B', 3], ['Chat A', 2], ['Chat A', 10]]);
});

test('readable quotes keep speaker, role and the full text', () => {
    const text = quoteBlock(picked, 'text');
    assert.ok(text.startsWith(OPEN_LINE));
    assert.ok(text.endsWith(CLOSE_LINE));
    assert.ok(text.includes('From the chat "Chat A":\n\n#2 Sam (user):\nFirst line\n"second line"'));
    assert.ok(text.indexOf('From the chat "Chat B"') < text.indexOf('#2 Sam (user)'));
    assert.ok(text.indexOf('#2 Sam (user)') < text.indexOf('#10 Alex (character)'));
    assert.equal(text.split('From the chat').length - 1, 2);
});

test('JSON quotes are one parseable line each', () => {
    const lines = quoteBlock(picked, 'json').split('\n');
    assert.equal(lines.length, 5);
    assert.deepEqual(JSON.parse(lines[1]), { chat: 'Chat B', message: 3, speaker: 'Alex', role: 'character', text: alex.mes });
    assert.deepEqual(JSON.parse(lines[2]), { chat: 'Chat A', message: 2, speaker: 'Sam', role: 'user', text: sam.mes });
});

test('nothing picked means nothing sent', () => {
    assert.equal(quoteBlock([], 'text'), '');
    assert.equal(quoteBlock([], 'json'), '');
    assert.equal(estimateTokens(''), 0);
    assert.equal(estimateTokens('abcde'), 2);
});

test('"with my message" changes only the outgoing copy of the newest message', () => {
    const text = quoteBlock(picked);
    const original = Object.freeze({ ...sam, mes: 'Where?', extra: { marker: true } });
    const working = [alex, original];
    assert.ok(attach(working, text, 'with', 'Sam'));
    assert.equal(working.length, 2);
    assert.equal(working[0], alex);
    assert.equal(original.mes, 'Where?');
    assert.deepEqual(working[1], { ...original, mes: `${text}\n\nWhere?` });
});

test('no user message last, no text or an unknown placement leaves the chat alone', () => {
    const text = quoteBlock(picked);
    const working = [alex];
    assert.equal(attach([sam], '', 'with', 'Sam'), false);
    assert.equal(attach(working, text, 'with', 'Sam'), false);
    assert.equal(attach(working, text, '3', 'Sam'), false);
    assert.equal(attach(working, text, 'bad', 'Sam'), false);
    assert.equal(attach([], text, '0', 'Sam'), false);
    assert.equal(attach([{ ...sam, is_system: true }], text, 'with', 'Sam'), false);
    assert.deepEqual(working, [alex]);
});

test('a separate quote message is a user turn at the chosen depth', () => {
    const text = quoteBlock(picked);
    for (const [placement, index] of [['0', 2], ['1', 1], ['2', 0], ['4', 0]]) {
        const working = [alex, sam];
        assert.ok(attach(working, text, placement, 'Sam'));
        assert.equal(working.length, 3);
        assert.equal(working[index].mes, text);
        assert.equal(working[index].is_user, true);
        assert.equal(working[index].is_system, false);
        assert.equal(working[index].name, 'Sam');
        working.splice(index, 1);
        assert.deepEqual(working, [alex, sam]);
    }
});
