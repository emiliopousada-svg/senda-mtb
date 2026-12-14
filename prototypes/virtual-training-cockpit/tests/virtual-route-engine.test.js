'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../virtual-route-engine.js');

const climbGpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="SENDA test">
  <metadata><name>Subida de prueba &amp; bajada</name></metadata>
  <trk><trkseg>
    <trkpt lat="42.000000" lon="-8.000000"><ele>100</ele></trkpt>
    <trkpt lat="42.000100" lon="-8.000000"><ele>110</ele></trkpt>
    <trkpt lat="42.000200" lon="-8.000000"><ele>120</ele></trkpt>
    <trkpt lat="42.000300" lon="-8.000000"><ele>115</ele></trkpt>
  </trkseg></trk>
</gpx>`;

test('parses GPX track points, route name and cumulative distance', () => {
    const route = engine.parseGpx(climbGpx, 'archivo.gpx');
    assert.equal(route.name, 'Subida de prueba & bajada');
    assert.equal(route.points.length, 4);
    assert.ok(route.totalDistanceM > 30 && route.totalDistanceM < 40);
    assert.equal(route.hasElevation, true);
    assert.equal(route.totalAscentM, 20);
    assert.equal(route.totalDescentM, 5);
});

test('calculates virtual route grade and elevation progress without GPS samples', () => {
    const route = engine.parseGpx(climbGpx);
    const midpoint = route.totalDistanceM / 3;
    const progress = engine.progressAtDistance(route, midpoint);
    assert.ok(progress.gradePercent > 5);
    assert.ok(progress.elevationM > 105 && progress.elevationM < 115);
    assert.ok(progress.ascentM > 0);
    assert.equal(progress.completed, false);
});

test('clamps the virtual route position to the route end', () => {
    const route = engine.parseGpx(climbGpx);
    const progress = engine.progressAtDistance(route, route.totalDistanceM + 100);
    assert.equal(progress.completed, true);
    assert.equal(progress.distanceM, route.totalDistanceM);
    assert.equal(progress.elevationM, 115);
});

test('accepts GPX routes without elevation but does not invent a gradient', () => {
    const route = engine.parseGpx(`<gpx><rte><name>Sin altura</name>
      <rtept lat="42" lon="-8"></rtept>
      <rtept lat="42.001" lon="-8"></rtept>
    </rte></gpx>`);
    assert.equal(route.hasElevation, false);
    assert.equal(engine.gradeAtDistance(route, route.totalDistanceM / 2), null);
    assert.equal(route.totalAscentM, 0);
});

test('rejects malformed or oversized GPX input and invalid coordinates', () => {
    assert.throws(() => engine.parseGpx('no es gpx'), /no parece ser un GPX/);
    assert.throws(() => engine.parseGpx('<gpx><trk><trkseg><trkpt lat="42" lon="-8"/></trkseg></trk></gpx>'), /dos puntos/);
    assert.throws(() => engine.buildRoute({ points: [{ lat: 100, lon: 0 }, { lat: 0, lon: 0 }] }), /coordenadas/);
});

test('supports route points when GPX uses rtept instead of trkpt', () => {
    const route = engine.parseGpx(`<gpx><rte><rtept lat="42" lon="-8"><ele>10</ele></rtept>
      <rtept lat="42.0001" lon="-8"><ele>12</ele></rtept></rte></gpx>`);
    assert.equal(route.points.length, 2);
    assert.equal(route.totalAscentM, 2);
});


test('accepts self-closing GPX points without elevation', () => {
    const route = engine.parseGpx(`<gpx><trk><trkseg>
      <trkpt lat="42" lon="-8"/>
      <trkpt lat="42.0001" lon="-8"/>
    </trkseg></trk></gpx>`);
    assert.equal(route.points.length, 2);
    assert.equal(route.hasElevation, false);
    assert.equal(route.totalAscentM, 0);
});
