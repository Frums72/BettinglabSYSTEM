// Prüft den Bot mit nachgestelltem Discord und nachgestellter Datenbank: npm test
process.env.TZ = "Europe/Berlin";
const M = require("module"), A = require("assert"), { Collection } = require("discord.js");
const db = {}, logs = [], T = n => (db[n] = db[n] || []);
const PK = { levels: "user_id", invites: "user_id", daily_spin: "user_id", daily_rewards: "user_id", jackpot_participants: "user_id", join_tracker: "member_id" };
let dbDown = false, idSeq = 1;
const realTimeout = setTimeout; global.setTimeout = (f, ms, ...a) => realTimeout(f, ms >= 1000 ? 3 : ms, ...a);
const nap = ms => new Promise(r => realTimeout(r, ms));
function from(table) {
  const f = []; let op = "select", val, one, lim, rng, ord;
  const q = {
    select() { return q; }, eq(k, v) { f.push(r => r[k] === v); return q; }, neq(k, v) { f.push(r => r[k] !== v); return q; },
    like(k, v) { f.push(r => String(r[k]).startsWith(v.replace("%", ""))); return q; },
    order(k, o) { ord = [k, o && o.ascending === false ? -1 : 1]; return q; }, limit(n) { lim = n; return q; }, range(a, b) { rng = [a, b]; return q; },
    single() { one = 1; return q; }, maybeSingle() { one = 2; return q; },
    insert(v) { op = "insert"; val = v; return q; }, update(v) { op = "update"; val = v; return q; }, upsert(v) { op = "upsert"; val = v; return q; }, delete() { op = "delete"; return q; },
    then(ok, no) { return nap(Math.random() * 3).then(run).then(ok, no); }
  };
  function run() {
    if (dbDown) return { data: null, error: { message: "aus" } };
    const t = T(table); let hit = t.filter(r => f.every(x => x(r)));
    if (op === "insert") { const r = { id: idSeq++, ...val }; t.push(r); hit = [r]; }
    if (op === "upsert") { const k = PK[table], r = t.find(x => x[k] === val[k]); if (r) Object.assign(r, val); else t.push({ ...val }); return { error: null }; }
    if (op === "update") hit.forEach(r => Object.assign(r, val));
    if (op === "delete") { db[table] = t.filter(r => !hit.includes(r)); return { error: null }; }
    if (ord) hit = [...hit].sort((a, b) => (a[ord[0]] > b[ord[0]] ? 1 : -1) * ord[1]);
    if (rng) hit = hit.slice(rng[0], rng[1] + 1);
    hit = hit.slice(0, lim || 1000).map(r => ({ ...r }));
    if (one) return hit.length > 1 || (one === 1 && !hit.length) ? { data: null, error: { message: "nicht genau eine Zeile" } } : { data: hit[0] || null, error: null };
    return { data: hit, error: null };
  }
  return q;
}
const load = M._load;
M._load = (n, ...a) => n === "./db" ? { from } : n === "./logger" ? { log: (c, t, title, text) => logs.push(t + "|" + title + "|" + text) } : load(n, ...a);

const store = require("./store"), inv = require("./invites"), lev = require("./levels"), jp = require("./jackpot"), spin = require("./dailyspin"), daily = require("./dailyrewards"), auto = require("./automod"), tick = require("./tickets");
const user = id => ({ id, tag: "t" + id, username: "n" + id, bot: false, displayAvatarURL: () => "https://x.y/a.png", send: async () => {} });
const sent = [];
const client = { user: { id: "bot" }, channels: { cache: new Map(), fetch: async () => ({ send: async m => sent.push(m) }) }, users: { fetch: async id => user(id) }, guilds: { cache: new Map() } };
const roles = new Set();
const member = id => ({ id, user: user(id), guild: { roles: { cache: { get: r => ({ id: r, name: "R" + r }) } } }, send: async () => {}, roles: { cache: { has: r => roles.has(r) }, add: async r => roles.add(r), remove: async l => l.forEach(r => roles.delete(r)) } });
function act(uid, opts = {}, customId) {
  const out = [];
  return { out, client, user: user(uid), member: member(uid), customId, guild: { members: { fetch: async () => member(uid) } }, commandName: opts.cmd,
    options: { getInteger: k => opts[k], getUser: () => opts.user, getString: k => opts[k] },
    reply: async m => out.push(m), editReply: async m => out.push(m), followUp: async m => out.push(m), deferUpdate: async () => {}, deferReply: async () => {}, deleteReply: async () => {} };
}
const txt = i => i.out.map(m => typeof m === "string" ? m : m.content || m.embeds[0].data.description).join("\n");
const coins = id => (T("levels").find(r => r.user_id === id) || {}).coins;
const rich = (id, c) => { db.levels = T("levels").filter(r => r.user_id !== id); db.levels.push({ user_id: id, xp: 0, level: 0, coins: c, total_xp: 0, xp_boost: 0, xp_boost_until: null }); };
const errors = []; const ce = console.error, cl = console.log; console.error = (...a) => errors.push(a.join(" "));
process.on("unhandledRejection", e => { ce("UNBEHANDELT", e); process.exit(1); });

(async () => {
  // ── Invites ──
  let links = [{ code: "A", uses: 5, inviter: user("a") }, { code: "B", uses: 2, inviter: user("b") }, { code: "EINMAL", uses: 0, maxUses: 1, inviter: user("c") }];
  const guild = { id: "g", name: "G", client, invites: { fetch: async () => { const c = new Collection(links.map(l => [l.code, { ...l }])); await nap(Math.random() * 8); return c; } } };
  const join = id => inv.handleJoin({ id, guild, user: user(id) }, client), leave = id => inv.handleLeave({ id, guild, user: user(id) }, client);
  const n = id => (T("invites").find(r => r.user_id === id) || {}).normal || 0;
  await inv.cacheInvites(guild);
  A(await inv.selfTest()); A.equal(T("invites").length, 0);
  links[0].uses += 3; links[1].uses++; // 4 Leute gleichzeitig
  await Promise.all(["m1", "m2", "m3", "m4"].map(join));
  A.deepEqual([n("a"), n("b")], [3, 1]);
  links = links.filter(l => l.code !== "EINMAL"); await join("m5"); A.equal(n("c"), 1);
  links.push({ code: "NEU", uses: 1, inviter: user("d") }); await join("m6"); A.equal(n("d"), 1);
  await join("m7"); A.equal(n("a") + n("b") + n("c") + n("d"), 6); // Server-URL: niemand bekommt etwas
  links[0].uses++; await join("a"); A.equal(n("a"), 3); // eigener Link
  await Promise.all([leave("m5"), leave("m5")]); A.equal(n("c"), 0);
  links[1].uses++; await join("m5"); A.equal(n("b"), 2);
  dbDown = true; await A.rejects(inv.handleCommand(act("t", { cmd: "betlabinvites" }))); dbDown = false; A.equal(n("b"), 2);
  for (let k = 0; k < 1500; k++) T("invites").push({ user_id: "x" + k, normal: 0, betlab: 0 });
  T("invites").push({ user_id: "zz", normal: 0, betlab: 5 });
  const rk = act("zz", { cmd: "betlabinvites" }); await inv.handleCommand(rk); A(/Gesamtpunkte:\*\* 10/.test(txt(rk)) && /#1/.test(txt(rk)));
  cl("ok Invites: gleichzeitig, Einmal-Link, neuer Link, eigener Link, Verlassen, Ausfall, Rang über 1000 User");

  // ── Coins gehen nie verloren ──
  await Promise.all(Array.from({ length: 50 }, () => store.change("p", { coins: 2 }))); A.equal(coins("p"), 100);
  dbDown = true; await A.rejects(store.change("p", { coins: 1 })); dbDown = false; A.equal(coins("p"), 100);
  await Promise.all(Array.from({ length: 5 }, async () => { const i = act("p", { cmd: "betlabcoinflip", anzahl: 100 }); await lev.handleCommand(i, client); return txt(i); }))
    .then(t => A.equal(t.filter(x => /Du hast nur/.test(x)).length, 4));
  cl("ok Coins: 50 Buchungen gleichzeitig, Ausfall löscht nichts, kein Mehrfach-Einsatz");

  // ── Spiele: Balance im Text = Datenbank, Topf stimmt ──
  const game = { betlabcoinflip: [], betlabdice: [], betlabblackjack: ["bj_hit", "bj_stand", "bj_double", "bj_surrender"], betlabhighlow: ["hl_higher", "hl_lower", "hl_cashout"], betlabrace: ["race_1", "race_9"] };
  const handler = { betlabblackjack: "handleBlackjackButton", betlabhighlow: "handleHighLowButton", betlabrace: "handleRaceButton" };
  let rounds = 0, wins = 0;
  for (const [cmd, btns] of Object.entries(game)) await Promise.all(Array.from({ length: 60 }, async (_, k) => {
    const id = cmd + k; rich(id, 1000); const all = act(id, { cmd, anzahl: k % 3 ? 100 : 1, zahl: 3 });
    await lev.handleCommand(all, client);
    for (let c = 0; btns.length && c < 40 && !/Balance/.test(txt(all)); c++) {
      const b = () => { const i = act(id, {}, btns[Math.floor(Math.random() * btns.length)]); i.editReply = i.followUp = async m => all.out.push(m); return lev[handler[cmd]](i, client); };
      await Promise.all([b(), b()]); // immer Doppelklick
    }
    const m = [...txt(all).matchAll(/Balance:\*\* (\d+)/g)]; A.equal(m.length, 1, cmd + " " + txt(all));
    A.equal(+m[0][1], coins(id)); A(!/undefined|NaN/.test(txt(all)), txt(all)); rounds++; if (coins(id) > 1000) wins++;
  }));
  A(wins > 40); A.equal(await lev.refundAll().then(r => r.length), 0);
  cl("ok Spiele: " + rounds + " Runden mit Doppelklicks, jede genau einmal abgerechnet");
  rich("r", 50); await lev.handleCommand(act("r", { cmd: "betlabrace", anzahl: 50 }), client); A.equal(coins("r"), 0); await lev.refundAll(); A.equal(coins("r"), 50);
  cl("ok Neustart mitten im Spiel: Einsatz zurück");

  // ── Level ──
  rich("l", 0); Object.assign(T("levels").find(r => r.user_id === "l"), { total_xp: 490, level: 4, xp: 90 }); roles.clear();
  await lev.handleMessage({ author: user("l"), member: member("l"), guild: {} }, client); A.equal(coins("l"), 2); A.equal(roles.size, 1);
  const r5 = [...roles][0]; const up = await store.change("l", { xp: 200 }); A.equal(up.after.level, 7); A.equal(up.levelCoins, 2); await lev.afterChange(client, member("l"), user("l"), up); A.deepEqual([...roles], [r5]);
  const mx = act("l", { cmd: "betlabxp" }); await store.change("l", { set: { total_xp: 999999 } }); await lev.handleCommand(mx, client); A(/MAX/.test(txt(mx)));
  for (const type of ["invites", "coins", "xp"]) { const i = act("l", { cmd: "betlabranking", type }); await lev.handleCommand(i, client); A(/🥇/.test(txt(i))); }
  for (const cmd of ["help", "betlabhelp", "teamhelp", "betlabstats", "betlabcoins"]) { const i = act("l", { cmd }); await lev.handleCommand(i, client); A(i.out.length === 1); }
  cl("ok Level: Rolle bleibt zwischen den Stufen, Coins je Level, Level 100, Ranglisten, Hilfe");

  // ── Daily ──
  rich("d", 0); const press = () => { const i = act("d", {}, "daily_spin:d"); return spin.handleDailySpinButton(i).then(() => i); };
  await Promise.all([press(), press(), press()]); const c1 = coins("d"); A(c1 >= 5 && c1 <= 50); A(/bereits gedreht/.test(txt(await press()))); A.equal(coins("d"), c1);
  const fremd = act("q", {}, "daily_spin:d"); await spin.handleDailySpinButton(fremd); A(/nicht dein/.test(txt(fremd)));
  rich("e", 0); const dm = { author: user("e"), member: member("e"), guild: {}, client }; dbDown = true; await daily.autoDailyReward(dm); dbDown = false;
  await daily.autoDailyReward(dm); await daily.autoDailyReward(dm); A.equal(coins("e"), 5);
  cl("ok Daily Spin und Daily Reward: genau einmal, Ausfall wird nachgeholt");

  // ── Jackpot ──
  A.equal(jp.weekKey(new Date("2027-01-04T06:59:00Z")), "2026-12-28"); A.equal(jp.weekKey(new Date("2027-01-04T07:00:00Z")), "2027-01-04"); A.equal(jp.weekKey(new Date("2026-12-28T08:00:05Z")), "2026-12-28"); A.equal(jp.weekKey(new Date("2026-07-06T06:00:00Z")), "2026-07-06");
  db.weekly_jackpot = [{ id: 1, total: 70, week_start: "2020-01-01T00:00:00Z" }, { id: 2, total: 30, week_start: null }]; db.jackpot_participants = [{ user_id: "j1", total_tax_paid: 1 }, { user_id: "weg", total_tax_paid: 1 }]; rich("j1", 0);
  client.guilds.cache.set("g", { members: { cache: new Map([["j1", { user: user("j1") }]]), fetch: async () => { throw Object.assign(Error(), { code: 10007 }); } } });
  const drawn = await Promise.all([jp.drawIfDue(client), jp.drawIfDue(client)]); A.deepEqual(drawn, [true, false]); A.equal(coins("j1"), 100); A.equal(T("weekly_jackpot").length, 1); A.equal(await jp.getJackpotTotal(), 0);
  cl("ok Jackpot: eine Ziehung pro Woche, nur anwesende Mitglieder, alte Doppel-Zeilen zusammengeführt");

  // ── Automod ──
  const post = async (content, parentId, edited) => { let del = 0; const r = await auto.handleMessage({ content, client, guild: {}, author: user("s" + content), member: { ...member("s"), timeout: async () => { throw Error("Rechte"); } }, channel: { id: "1", name: "c", parentId, send: async () => ({ delete: async () => {} }) }, delete: async () => del++ }, client, edited); return r && del === 1; };
  A(await post("https://spam.de")); A(await post("discordapp.com/invite/x")); A(!await post("https://tenor.com/view/tor-123")); A(await post("https://tenor.com/a https://spam.de")); A(!await post("https://paypal.de/x", "1496997563637698580")); A(await post("www.x.de", null, true)); A(!await post("Tor!"));
  cl("ok Automod: Links weg, GIFs und Tickets erlaubt, löscht auch ohne Timeout-Recht");

  const real = errors.filter(e => !/aus$|: aus/.test(e)); A.deepEqual(real, []);
  cl("Alle Prüfungen bestanden"); process.exit(0);
})().catch(e => { ce(e, errors.slice(0, 5)); process.exit(1); });
