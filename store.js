// ─── store.js ─────────────────────────────────────────────────────────────────
// Einziger Ort, an dem Coins und XP geändert werden. Pro User läuft immer nur eine
// Änderung gleichzeitig, und immer auf dem aktuellen Stand. So geht nichts verloren.
const supabase = require("./db");

const locks = new Map();
function withLock(key, fn) {
  const run = (locks.get(key) || Promise.resolve()).then(fn);
  const tail = run.catch(function() {});
  locks.set(key, tail);
  tail.then(function() { if (locks.get(key) === tail) locks.delete(key); });
  return run;
}

// Wirft bei einer Störung einen Fehler. Sonst sähe ein Ausfall aus wie "User hat 0 Coins".
function must(res, what) {
  if (res.error) throw new Error("Datenbank (" + what + "): " + res.error.message);
  return res.data;
}

// Supabase liefert höchstens 1000 Zeilen pro Abfrage
async function fetchAll(table, columns, orderBy) {
  const all = [];
  for (;;) {
    const rows = must(await supabase.from(table).select(columns).order(orderBy).range(all.length, all.length + 999), table) || [];
    all.push(...rows);
    if (rows.length < 1000) return all;
  }
}

function getXpForLevel(l) {
  if (l <= 10) return 100;
  if (l <= 25) return 150;
  if (l <= 50) return 200;
  if (l <= 75) return 300;
  return 500;
}

function getLevelFromTotalXp(tx) {
  let l = 0, n = 0;
  while (l < 100 && tx >= n + getXpForLevel(l + 1)) { n += getXpForLevel(l + 1); l++; }
  return { level: l, currentXp: tx - n };
}

function getCoinReward(l) {
  if (l === 100) return 10;
  if (l === 75 || l === 50 || l === 25) return 5;
  if (l % 5 === 0) return 2;
  return 1;
}

function getBoost(d) {
  return d.xp_boost && d.xp_boost_until && new Date(d.xp_boost_until) > new Date() ? d.xp_boost : 0;
}

async function getUser(uid) {
  const row = must(await supabase.from("levels").select("*").eq("user_id", uid).maybeSingle(), "levels") || {};
  return {
    user_id: uid, xp: row.xp || 0, level: row.level || 0, coins: row.coins || 0, total_xp: row.total_xp || 0,
    xp_boost: row.xp_boost || 0, xp_boost_until: row.xp_boost_until || null
  };
}

// coins/xp: Änderung (+/-) · boost: XP-Boost des Users anrechnen · set: feste Werte · need: so viele Coins müssen da sein
// Ergebnis: { before, after, gainedXp, levelCoins } oder null, wenn die Coins nicht reichen
function change(uid, opt) {
  return withLock(uid, async function() {
    const before = await getUser(uid);
    if (opt.need && before.coins < opt.need) return null;
    const after = Object.assign({}, before, opt.set || {});
    const gainedXp = opt.xp ? Math.floor(opt.xp * (1 + (opt.boost ? getBoost(before) : 0) / 100)) : 0;
    after.total_xp += gainedXp;
    const lv = getLevelFromTotalXp(after.total_xp);
    after.level = lv.level;
    after.xp = lv.currentXp;
    // Coins für jedes neu erreichte Level (nicht, wenn das Team die XP von Hand setzt)
    let levelCoins = 0;
    if (!(opt.set && "total_xp" in opt.set)) for (let l = before.level + 1; l <= after.level; l++) levelCoins += getCoinReward(l);
    after.coins = Math.max(0, after.coins + (opt.coins || 0) + levelCoins);
    must(await supabase.from("levels").upsert(after), "levels speichern");
    return { before, after, gainedXp, levelCoins };
  });
}

module.exports = { withLock, must, fetchAll, getUser, change, getBoost, getXpForLevel, getLevelFromTotalXp };
