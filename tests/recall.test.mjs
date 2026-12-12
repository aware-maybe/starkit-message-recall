import test from 'node:test';
import assert from 'node:assert/strict';
import { attach, promptText, snapshot } from '../recall.js';

const first = { name: 'Sam', mes: 'First line\n"second line"', is_user: true };
const second = { name: 'Alex', mes: 'I found it.', is_user: false };
const text = promptText([snapshot(second, 'Chat', 10, true), snapshot(first, 'Chat', 2, true)]);

test('quotes have stable source order, speakers, roles and full text', () => {
    const lines = text.split('\n');
    assert.equal(lines.length, 4);
    assert.deepEqual(JSON.parse(lines[1]), { chat: 'Chat', message: 2, speaker: 'Sam', role: 'user', text: first.mes });
    assert.deepEqual(JSON.parse(lines[2]), { chat: 'Chat', message: 10, speaker: 'Alex', role: 'character', text: second.mes });
});

test('only the outgoing copy of the new message changes', () => {
    const original = Object.freeze({ ...first, mes: 'Where?', extra: { marker: true } });
    const working = [second, original];
    assert.ok(attach(working, text, 'with', 'Sam'));
    assert.equal(working.length, 2);
    assert.equal(working[0], second);
    assert.equal(original.mes, 'Where?');
    assert.deepEqual(working[1], { ...original, mes: text + '\n\nWhere?' });
});

test('empty selection, missing user turn and invalid depth are ignored', () => {
    const working = [second];
    assert.equal(promptText([]), '');
    assert.equal(attach([first], '', 'with', 'Sam'), false);
    assert.equal(attach(working, text, 'with', 'Sam'), false);
    assert.equal(attach(working, text, 'bad', 'Sam'), false);
    assert.deepEqual(working, [second]);
});

test('separate quotes use the user role and stop at the start of the chat', () => {
    for (const [placement, index] of [['0', 2], ['1', 1], ['2', 0], ['4', 0]]) {
        const working = [second, first];
        assert.ok(attach(working, text, placement, 'Sam'));
        assert.equal(working[index].mes, text);
        assert.equal(working[index].is_user, true);
        assert.equal(working[index].is_system, false);
        working.splice(index, 1);
        assert.deepEqual(working, [second, first]);
    }
});
