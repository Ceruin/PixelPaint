import { NEEDS, SNACKS, SHOP, GRADES, priceOf } from './pyxlStats.js';
import { RACES, raceUnlocked, medalName } from './pyxlRace.js';
import { GAMES } from './pyxlGames.js';
import { openBuilder } from './courseBuilder.js';
import { courseLink, readCourseLink, readCourseFile } from './courseShare.js';
import { normalizeCourse } from './raceCourse.js';

// PixelPaintAPI.pyxl: Pyxl the mascot for agents (see /llms.txt, "Pyxl"). Calls return her state;
// what she does takes a moment (she animates, then her needs change), so read state() again later.
export function pyxlApi(pyxl, { setMode } = {}) {
  const fail = msg => { throw new Error(`PixelPaint API: ${msg}`); };
  const find = (list, v, what) => list.find(x => x[0] === v || x[1].toLowerCase() === String(v).toLowerCase()) ?? fail(`no ${what} ${JSON.stringify(v)}; one of ${list.map(x => x[0]).join(', ')}`);
  const playing = () => document.body.dataset.game != null;
  const api = {
    state() {
      const s = pyxl.stats;
      return {
        name: s.name, stage: s.stage, mood: s.mood, needs: Object.fromEntries(NEEDS.map(([k]) => [k, Math.round(s[k])])),
        happiness: Math.round(s.happiness), level: s.level, rings: s.rings, asleep: !!s.asleep, sick: s.sick || null, atSchool: !!s.school,
        skills: Object.fromEntries(Object.entries(s.skills).map(([k, v]) => [k, { grade: GRADES[v.grade], level: v.level, points: v.pts }])),
        medals: Object.fromEntries(RACES.map(([id, label]) => [label, medalName(s.medals[id])])), races: { won: s.wins, run: s.races },
        unlockedRaces: RACES.filter((_, i) => raceUnlocked(s, i)).map(r => r[1]),
        playing: playing(),   // a game, race or the course builder is up
        friends: (pyxl.roster?.friends() ?? []).map(m => ({ name: m.stats.name, stage: m.stats.stage })),
        games: GAMES.map(([id, name]) => ({ id, name })), snacks: SNACKS.map(x => x[0]), shop: SHOP.map(it => ({ id: it[0], name: it[1], price: priceOf(it) })),   // (one item a day is 30% off)
      };
    },
    // 'pet', 'play', 'nap', 'wake', 'doctor', or { feed: snack }, { toy: 'ball'|'bubbles'|'crayons'|'box'|'radio'|'tv' }, { buy: shop item }
    care(what) {
      const k = typeof what === 'string' ? what : Object.keys(what ?? {})[0], v = what?.[k];
      if (k === 'pet' || k === 'nap' || k === 'wake' || k === 'doctor') pyxl[k]();
      else if (k === 'play') pyxl.playGame();
      else if (k === 'feed') pyxl.feed(find(SNACKS, v, 'snack'));
      else if (k === 'toy') pyxl.toy(['ball', 'bubbles', 'crayons', 'box', 'radio', 'tv'].includes(v) ? v : fail(`no toy ${JSON.stringify(v)}; one of ball, bubbles, crayons, box, radio, tv`));
      else if (k === 'buy') { const it = find(SHOP, v, 'shop item'); pyxl.buy([it[0], it[1], priceOf(it), it[3]]); }
      else fail(`care is 'pet', 'play', 'nap', 'wake', 'doctor', { feed }, { toy } or { buy }, not ${JSON.stringify(what)}`);
      return api.state();
    },
    // her card on a tab: 'care', 'chart', 'school', 'games' or 'shop' (the docked panel if it's open)
    open(tab = 'care') {
      if (!['care', 'chart', 'school', 'games', 'shop'].includes(tab)) fail(`tab is care, chart, school, games or shop, not ${JSON.stringify(tab)}`);
      if (pyxl.stats.stage === 'egg') fail('she is still an egg: no card yet');
      pyxl.openCare?.();
      [...document.querySelectorAll(`.pc-tab[data-tab="${tab}"]`)].find(b => b.getClientRects().length)?.click();
      return api.state();
    },
    close() { document.querySelector('.pyxl-card [aria-label="Close"]')?.click(); return api.state(); },
    say(text, ms = 2400) { pyxl.say(String(text ?? ''), ms); return api.state(); },
    // a mini-game (ids in state().games) or a race (0–2 or its name: Beginner, Jewel, Challenge); one at a time
    play(game = 'stars') { const [id] = find(GAMES, game, 'game'); if (playing()) fail('a game is already on'); pyxl.playGame(id); return api.state(); },
    race(level = 0) {
      const i = typeof level === 'number' ? level : RACES.findIndex(r => r[0] === level || r[1].toLowerCase() === String(level).toLowerCase());
      if (!RACES[i]) fail(`race is 0–${RACES.length - 1} or one of ${RACES.map(r => r[1]).join(', ')}, not ${JSON.stringify(level)}`);
      if (!raceUnlocked(pyxl.stats, i)) fail(`win gold in the ${RACES[i - 1][1]} race first`);
      if (playing()) fail('a game is already on');
      setMode?.('paint'); pyxl.race(i); return api.state();
    },
    // quit whatever game or race is up (as Escape does)
    quit() { if (playing()) dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); return api.state(); },
    course: {
      // the course builder, with a course (its JSON, .course file text, or a share link) or empty
      async open(course = null) {
        let c = null;
        if (typeof course === 'string') c = /#course=/.test(course) ? await readCourseLink(course.slice(course.indexOf('#'))) : readCourseFile(course);
        else if (course) c = normalizeCourse(course);
        if (course && !c) fail('that is not a course (JSON, .course file text or a #course= link)');
        setMode?.('paint');
        if (!openBuilder(pyxl, { course: c, shared: !!c })) fail('a game is already on');
        return api.state();
      },
      // a share link for a course (null if it's too big for a link)
      link: course => courseLink(course ?? fail('link(course) needs a course')),
    },
  };
  return api;
}
