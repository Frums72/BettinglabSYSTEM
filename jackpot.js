const { EmbedBuilder } = require("discord.js");
const supabase = require("./db");
const { log } = require("./logger");
const { withLock, must, fetchAll, change } = require("./store");

const JACKPOT_CHANNEL = "1505213996276645980";

// 1% vom Gewinn, aufgerundet. Bei nur 1 Coin Gewinn keine Steuer, sonst bliebe nichts übrig.
function calculateTax(profit) {
  return profit > 1 ? Math.ceil(profit * 0.01) : 0;
}

// Liest den Topf. Gibt es mehrere Zeilen, werden sie zu einer zusammengeführt.
async function readPot() {
  const rows = must(await supabase.from("weekly_jackpot").select("*").order("id"), "weekly_jackpot") || [];
  if (rows.length === 0) {
    return must(await supabase.from("weekly_jackpot").insert({ total: 0, week_start: new Date().toISOString() }).select().single(), "Jackpot anlegen");
  }
  const pot = rows[0];
  if (rows.length > 1) {
    pot.total = rows.reduce(function(s, r) { return s + (r.total || 0); }, 0);
    for (const r of rows.slice(1)) must(await supabase.from("weekly_jackpot").delete().eq("id", r.id), "Jackpot aufräumen");
    await savePot(pot, { total: pot.total });
  }
  return pot;
}
async function savePot(pot, values) {
  must(await supabase.from("weekly_jackpot").update(values).eq("id", pot.id), "Jackpot speichern");
}

function getJackpotTotal() {
  return withLock("jackpot", async function() { return (await readPot()).total || 0; });
}

// Zahlt in den Topf ein und trägt den User als Teilnehmer ein
function addTaxToJackpot(userId, tax) {
  if (tax <= 0) return Promise.resolve();
  return withLock("jackpot", async function() {
    const pot = await readPot();
    await savePot(pot, { total: (pot.total || 0) + tax });
    const old = must(await supabase.from("jackpot_participants").select("*").eq("user_id", userId).maybeSingle(), "jackpot_participants");
    must(await supabase.from("jackpot_participants").upsert({ user_id: userId, total_tax_paid: ((old && old.total_tax_paid) || 0) + tax }), "jackpot_participants speichern");
  });
}

// Datum des letzten Montags, 08:00 Uhr deutscher Zeit. Jede Woche hat genau einen Schlüssel.
function weekKey(date) {
  const p = {};
  new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
    .formatToParts(date).forEach(function(x) { p[x.type] = x.value; });
  const d = new Date(Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour - 8));
  d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7);
  return d.toISOString().slice(0, 10);
}

// Zieht, sobald eine neue Woche begonnen hat. Verpasst der Bot den Montag, wird beim nächsten Start nachgeholt.
async function drawIfDue(client) {
  const result = await withLock("jackpot", async function() {
    const pot = await readPot();
    if (pot.week_start && weekKey(new Date(pot.week_start)) === weekKey(new Date())) return null;

    const all = await fetchAll("jackpot_participants", "*", "user_id");
    const present = [];
    for (const p of all) {
      for (const guild of client.guilds.cache.values()) {
        const m = guild.members.cache.get(p.user_id) || await guild.members.fetch(p.user_id).catch(function(e) {
          if (e.code === 10007 || e.code === 10013) return null;
          throw e; // Störung: später noch einmal versuchen
        });
        if (m) { present.push(m.user); break; }
      }
    }

    const week_start = new Date().toISOString();
    if (!pot.total || present.length === 0) { await savePot(pot, { week_start }); return null; }

    // Erst abschließen, dann gutschreiben: so gibt es nie zwei Gewinner
    const winner = present[Math.floor(Math.random() * present.length)];
    await savePot(pot, { total: 0, week_start });
    must(await supabase.from("jackpot_participants").delete().neq("user_id", ""), "jackpot_participants leeren");
    return { winner, total: pot.total, count: present.length };
  });
  if (!result) return false;

  const { winner, total, count } = result;
  console.log("🎰 Jackpot gezogen: " + winner.tag + " (" + total + " Coins)");
  try {
    await change(winner.id, { coins: total });
  } catch (e) {
    console.error("❌ Jackpot-Gutschrift Fehler:", e.message);
    log(client, "ERROR", "Jackpot nicht gutgeschrieben", `Gewinner: ${winner.tag}\nCoins: ${total}\nBitte von Hand gutschreiben.\nFehler: ${e.message}`, winner);
  }

  const embed = function(text) {
    return new EmbedBuilder().setColor(0x57F287).setTitle("🎊 JACKPOT GEWINNER!")
      .setDescription(`${text}\n\n💰 **Gewinn:** ${total.toLocaleString("de-DE")} Coins\n🎟️ **Teilnehmer:** ${count}\n\n🎉 Herzlichen Glückwunsch!`)
      .setThumbnail(winner.displayAvatarURL()).setTimestamp();
  };
  await winner.send({ embeds: [embed("**Du hast den Weekly Jackpot gewonnen!**")] }).catch(function() {});
  const ch = await client.channels.fetch(JACKPOT_CHANNEL).catch(function() { return null; });
  if (ch) await ch.send({ content: `🎊 ${winner}`, embeds: [embed(`**${winner.username}** hat den Weekly Jackpot gewonnen!`)] })
    .catch(function(e) { console.error("Jackpot-Nachricht Fehler:", e.message); });

  log(client, "SUCCESS", "Weekly Jackpot", `Gewinner: ${winner.tag}\nGewinn: ${total} Coins\nTeilnehmer: ${count}`, winner);
  return true;
}

module.exports = { calculateTax, addTaxToJackpot, getJackpotTotal, drawIfDue, weekKey };
