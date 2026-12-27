import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {existingModelPreview} from '../../server/nba-baseline.mjs';
import {weeklyRosterComparison, weeklyRosterRelease} from '../../server/nba-roster-projections.mjs';
const data=JSON.parse(fs.readFileSync(new URL('../../preview/nba-baseline.json',import.meta.url)));
test('established NBA point forecasts are copied unchanged for dated preview review',()=>{const result=existingModelPreview(data,'preview');assert.equal(result.players.length,268);assert.equal(result.previewOnly,true);assert.match(result.label,/not an eligible DFS slate/);for(let i=0;i<data.players.length;i++){assert.deepEqual(result.players[i].statline,data.players[i].statline);assert.equal(result.players[i].projection,data.players[i].projection);assert.deepEqual(result.players[i].fantasyPoints,data.players[i].fantasyPoints);}assert.equal(data.modelUnchanged,true);});
test('baseline snapshot cannot become approved production or optimizer data',()=>{for(const environment of ['production','development',undefined])assert.throws(()=>existingModelPreview(data,environment));const result=existingModelPreview(data,'preview');assert.equal(result.publishApproved,undefined);assert.equal(result.kind,undefined);});
test('preview sanitizes private fields and rejects ambiguous or invalid records',()=>{const source=structuredClone(data);source.weights={secret:1};source.players[0].statline.privateWeight=12;source.players[0].features={private:1};const result=existingModelPreview(source,'preview');assert(!JSON.stringify(result).includes('privateWeight'));assert(!JSON.stringify(result).includes('features'));for(const change of [s=>s.players.push(s.players[0]),s=>s.players[0].projection=null,s=>s.modelUnchanged=false,s=>s.sourceHash='invalid',s=>s.players[0].fantasyPoints.Yahoo=null]){const s=structuredClone(data);change(s);assert.throws(()=>existingModelPreview(s,'preview'));}});

test('the original pregame roster comparison remains available through Sunday Pacific', () => {
  const days = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31',
    '2027-01-01', '2027-01-02', '2027-01-03'];
  const firstTip = '2026-12-29T00:30:00Z';
  const forecast = {
    schemaVersion: 1, kind: 'weekly-roster-projections', sport: 'NBA', publishApproved: true,
    weekStart: days[0], capturedAt: '2026-12-27T20:00:00Z', validUntil: firstTip,
    provenance: {modelHash: 'model', sourceHash: 'source', scheduleHash: 'a'.repeat(64)},
    players: [{...data.players[0], id: '1', startsAt: firstTip}],
    coverage: {'1': days.map((day, index) => ({day, status: index ? 'off' : 'forecast'}))},
  };
  const midweek = Date.parse('2027-01-01T17:00:00Z');
  assert.throws(() => weeklyRosterRelease(forecast, midweek));
  const comparison = weeklyRosterComparison(forecast, midweek);
  assert.equal(comparison.pregameSnapshot, true);
  assert.equal(comparison.validUntil, '2027-01-04T08:00:00.000Z');
  assert.deepEqual(comparison.players, weeklyRosterRelease(forecast, Date.parse(forecast.capturedAt)).players);
  assert.throws(() => weeklyRosterComparison(forecast, Date.parse(comparison.validUntil)));
  assert.throws(() => weeklyRosterComparison({...forecast, capturedAt: firstTip}, midweek));
});
