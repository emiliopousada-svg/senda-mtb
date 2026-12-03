'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function createElement(tagName) {
    return {
        tagName,
        children: [],
        classList: { add() {}, remove() {} },
        append(...children) { this.children.push(...children); },
        appendChild(child) { this.children.push(child); },
        replaceChildren(...children) { this.children = children; },
        addEventListener() {},
        setAttribute() {},
        textContent: ''
    };
}

test('completed duel UI labels times as unverified and does not display a winner', () => {
    const list = createElement('div');
    const context = vm.createContext({
        Cloud: { uid: 'user-1' },
        document: { createElement },
        $: () => list,
        fmtDur: seconds => `${seconds}s`,
        console: { warn() {} },
        toast() {},
        cloudApi: async () => ({})
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'app', 'group-duels.js'), 'utf8')
            + '\nglobalThis.testGroupDuelRender = groupDuelRender;',
        context
    );

    context.testGroupDuelRender([{
        challengerName: 'One',
        opponentName: 'Two',
        segmentTitle: 'Forest segment',
        challengerTime: 30,
        opponentTime: 25,
        status: 'completed',
        winnerName: 'Two'
    }]);

    const paragraphs = list.children[0].children.filter(element => element.tagName === 'p');
    assert.match(paragraphs[2].textContent, /calculados desde GPX/);
    assert.match(paragraphs[3].textContent, /no hay un ganador verificado/);
    assert.doesNotMatch(paragraphs[3].textContent, /Ganador: Two/);
});
