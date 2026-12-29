import assert from 'node:assert/strict';
import test from 'node:test';
import { collectFootballSchedule, espnUrl } from '../src/adapters/espn.mjs';
import { getSchool } from '../src/config.mjs';
import { maintainSchool } from '../src/maintainer.mjs';
import { SourceError } from '../src/network.mjs';

const school = await getSchool('arizona');
const base = espnUrl(school, 'football', 'schedule');
const at = '2026-12-29T10:45:46.358Z';
const later = '2027-01-02T18:00:00.000Z';
const fixture = (type, count = type === 2 ? 12 : 1) => ({
  status: 'success', team: { id: school.espnId }, season: { year: 2026, type: 3 }, requestedSeason: { year: 2026, type },
  events: Array.from({ length: count }, (_, index) => ({
    id: String(type * 100 + index), season: { year: 2026 }, seasonType: { type },
    date: type === 2 ? '2026-09-' + (10 + index) + 'T17:00:00Z' : '2027-01-01T18:00:00Z',
    name: 'Arizona vs. Opponent ' + index,
    competitions: [{ status: { type: { description: 'Final' } }, competitors: [
      { team: { id: school.espnId }, homeAway: 'home', score: { value: 27 } },
      { team: { id: String(900 + index), displayName: 'Opponent ' + index }, homeAway: 'away', score: { value: 14 } },
    ] }],
  })),
});
const reader = (regular = fixture(2), postseason = fixture(3), calls = []) => async url => {
  if (!url.startsWith(base + '?')) throw new SourceError('http-503');
  calls.push(url);
  const phase = new URL(url).searchParams.get('seasontype');
  const value = phase === '2' ? regular : postseason;
  if (value instanceof Error) throw value;
  return JSON.stringify(value);
};

test('collects the complete fall season and January postseason once, in order, even after New Year', async () => {
  const calls = [];
  const regular = fixture(2);
  regular.events.reverse();
  regular.events.push(regular.events[0]);
  const result = await collectFootballSchedule({ school, at: later, get: reader(regular, fixture(3), calls) });
  assert.deepEqual(calls, [2, 3].map(type => base + '?season=2026&seasontype=' + type + '&limit=1000'));
  assert.equal(result.season, '2026');
  assert.equal(result.records.length, 13);
  assert.equal(result.records[0].id, '200');
  assert.equal(result.records.at(-1).id, '300');
  assert.equal(result.records.at(-1).date, '2027-01-01T18:00:00.000Z');
  assert.equal(result.records.at(-1).teamScore, 27);
});

test('an empty postseason is valid for a team without a bid, but an empty regular season is not', async () => {
  const empty = fixture(3, 0);
  delete empty.requestedSeason;
  const result = await maintainSchool(school, { now: at, get: reader(fixture(2), empty) });
  assert.equal(result.sports.football.schedule.status, 'ok');
  assert.equal(result.sports.football.schedule.records.length, 12);
  const invalid = await maintainSchool(school, { now: at, get: reader(fixture(2, 0)) });
  assert.equal(invalid.sports.football.schedule.status, 'unavailable');
  assert.equal(invalid.sports.football.schedule.lastSuccessAt, null);
});

test('phase failures retain all previous records and the original success time, including prior bowl results', async () => {
  const previous = await maintainSchool(school, { now: at, get: reader() });
  const lostScore = fixture(2);
  delete lostScore.events[0].competitions[0].competitors[0].score;
  const old = structuredClone(previous.sports.football.schedule);
  assert.equal(old.sourceUrl, base);
  assert.equal(old.records.length, 13);
  for (const get of [
    reader(fixture(2, 0)), reader(fixture(2, 11)), reader(fixture(2), fixture(3, 0)),
    reader(fixture(2), new SourceError('http-503')), reader(lostScore),
  ]) {
    const next = (await maintainSchool(school, { now: later, previous, get })).sports.football.schedule;
    assert.equal(next.status, 'stale');
    assert.equal(next.lastAttemptAt, later);
    assert.equal(next.lastSuccessAt, at);
    assert.deepEqual(next.records, old.records);
  }
  assert.deepEqual(previous.sports.football.schedule, old);
});

test('rejects mismatched team, season, phase, event or conflicting IDs without retrying blocked requests', async () => {
  for (const change of [
    data => { data.team.id = '99'; }, data => { data.season.year = 2025; },
    data => { data.requestedSeason.type = 2; }, data => { data.events[0].seasonType.type = 2; },
    data => { data.events[0].season.year = 2025; }, data => { data.events[0].id = '200'; },
    data => { data.events[0].competitions[0].competitors[0].team.id = '99'; },
  ]) {
    const postseason = fixture(3);
    change(postseason);
    await assert.rejects(collectFootballSchedule({ school, at, get: reader(fixture(2), postseason) }));
  }
  const requests = [];
  await assert.rejects(collectFootballSchedule({ school, at, get: reader(new SourceError('http-403'), fixture(3), requests) }), /http-403/);
  assert.equal(requests.length, 1);
});
