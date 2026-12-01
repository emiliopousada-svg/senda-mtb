'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

test('advanced statistics charts are created only when the statistics page loads them', () => {
    const createdCharts = [];
    const gradient = { addColorStop() {} };
    const canvasContext = {
        createLinearGradient() { return gradient; }
    };
    const context = vm.createContext({
        $: () => ({ getContext: () => canvasContext }),
        Chart: class Chart {
            constructor(canvas, config) {
                createdCharts.push({ canvas, config });
            }
        },
        statsChart: null
    });
    const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'stats.js'), 'utf8');
    vm.runInContext(source, context);

    context.statsInitCharts(false);
    assert.equal(createdCharts.length, 1, 'only the home dashboard chart should initialize eagerly');

    context.statsInitCharts(true);
    assert.equal(createdCharts.length, 11, 'the remaining ten charts belong to advanced statistics');

    context.statsInitCharts(true);
    assert.equal(createdCharts.length, 11, 're-entering statistics must not duplicate chart instances');
});
