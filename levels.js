const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require("discord.js");
const supabase = require("./db");
const { log } = require("./logger");

const { must, getUser, change, getBoost, getXpForLevel } = require("./store");

const COLOR = 0xE67E22;
const IMAGE = "https://s1.directupload.eu/images/260424/twd9ydz3.jpg";

const XP_PER_MESSAGE = 15;
const XP_PER_REACTION = 15;
const MSG_CD = 60000;
const REACTION_CD = 300000;
const COINFLIP_XP_CD = 60000;
const MAX_CF_XP = 25;

const LEVELUP_CH = "1504133135468728533";

const LEVEL_ROLES = {
  1:"1504125201074487396",2:"1504131694301544528",3:"1504131724802527443",4:"1504132011227349102",
  5:"1504126007559585823",10:"1504126112136167705",15:"1504126199092215999",20:"1504126254822195211",
  25:"1504126314183921896",30:"1504126377442545704",35:"1504126440306638930",40:"1504126510737658069",
  45:"1504126572645322912",50:"1504126622167601152",55:"1504126685161722049",60:"1504126752677560471",
  65:"1504126832210088126",70:"1504126884827496548",75:"1504126937969328138",80:"1504130945731657829",
  85:"1504130989457149979",90:"1504131013247242424",95:"1504131034894045305",100:"1504131068641677494"
};

const msgCd = new Map();
const reactCd = new Map();
const cfXpCd = new Map();

// ─── Einsätze ────────────────────────────────────────────────────────────────
// Der Einsatz wird beim Start abgebucht und am Ende mit dem Gewinn ausgezahlt.
// So kann niemand mit denselben Coins mehrmals gleichzeitig spielen.
const openBets = new Set();

async function placeBet(uid, amt) {
  const res = await change(uid, { need: amt, coins: -amt });
  if (!res) return null;
  const bet = { uid, amt };
  openBets.add(bet);
  return bet;
}

async function raiseBet(bet) {
  if (!await change(bet.uid, { need: bet.amt, coins: -bet.amt })) return false;
  bet.amt *= 2;
  return true;
}

async function refund(bet) {
  if (!openBets.delete(bet)) return false;
  try { await change(bet.uid, { coins: bet.amt }); return true; }
  catch (e) { openBets.add(bet); console.error("❌ Einsatz zurückgeben:", e.message); return false; }
}

// Vor einem Neustart: Einsätze aus laufenden Spielen zurückgeben
function refundAll() { return Promise.all([...openBets].map(refund)); }

// profit > 0 = Gewinn, 0 = Einsatz zurück, < 0 = Verlust. Steuer und Bonus-XP gibt es nur bei Gewinn.
async function settle(i, bet, profit) {
  if (!openBets.delete(bet)) throw new Error("Einsatz ist schon abgerechnet");
  const { calculateTax, addTaxToJackpot } = require("./jackpot");
  const tax = profit > 0 ? calculateTax(profit) : 0;
  const net = profit - tax;
  const now = Date.now();
  const bonus = profit > 0 && now - (cfXpCd.get(bet.uid) || 0) >= COINFLIP_XP_CD ? Math.min(profit * 5, MAX_CF_XP) : 0;
  let res;
  try { res = await change(bet.uid, { coins: bet.amt + net, xp: bonus, boost: true }); }
  catch (e) { openBets.add(bet); throw e; }
  if (bonus) cfXpCd.set(bet.uid, now);
  if (tax) await addTaxToJackpot(bet.uid, tax).catch(e => console.error("❌ Jackpot-Steuer:", e.message));
  await afterChange(i.client, i.member, i.user, res);
  return { tax, net, bonusXP: res.gainedXp, coins: res.after.coins };
}

// Gemeinsamer Text für jeden Gewinn
function winText(profit, r, extra = "") {
  let t = `✅ **Gewinn:** +${profit} Coins${extra}`;
  if (r.tax > 0) t += `\n💸 **Steuer:** -${r.tax} Coins (1%)\n💰 **Netto:** +${r.net} Coins`;
  if (r.bonusXP > 0) t += `\n🎁 **Bonus:** +${r.bonusXP} XP`;
  return t + `\n\n💼 **Balance:** ${r.coins} Coins`;
}

async function tooPoor(i) {
  return i.reply({content:`❌ Du hast nur **${(await getUser(i.user.id)).coins} Coins**!`,flags:64});
}

// Spiele-Helfer: Spiel läuft max. 10 Minuten, danach darf ein neues gestartet werden
const GAME_TIMEOUT = 10 * 60 * 1000;
function gameRunning(map, uid) {
  const g = map.get(uid);
  if (!g) return false;
  if (Date.now() - g.startedAt > GAME_TIMEOUT) {
    map.delete(uid);
    if (g.bet) openBets.delete(g.bet); // nicht zu Ende gespielt: Einsatz verfällt
    return false;
  }
  return true;
}
// Platz im Spiel reservieren, Einsatz abbuchen. Gibt null zurück, wenn schon geantwortet wurde.
async function startGame(map, i, amt) {
  const uid = i.user.id;
  if (gameRunning(map, uid)) {
    await i.reply({content:"❌ Du hast bereits ein Spiel laufen! Spiel es zu Ende oder warte 10 Minuten.",flags:64});
    return null;
  }
  const game = { startedAt: Date.now(), busy: true };
  map.set(uid, game);
  try { game.bet = await placeBet(uid, amt); } catch (e) { map.delete(uid); throw e; }
  if (!game.bet) { map.delete(uid); await tooPoor(i); return null; }
  return game;
}
// Führt einen Spielzug aus. Doppelklicks werden ignoriert, bei Fehlern gibt es den Einsatz zurück.
async function play(map, i, command, turn) {
  await i.deferUpdate();
  const uid = i.user.id;
  const game = map.get(uid);
  if (!game || !gameRunning(map, uid)) return i.followUp({content:`❌ Kein aktives Spiel (evtl. abgelaufen). Starte ein neues mit \`/${command}\`.`,flags:64});
  if (game.busy) return;
  game.busy = true;
  try {
    await turn(game);
  } catch (e) {
    console.error(`❌ /${command} Fehler:`, e);
    map.delete(uid);
    const back = await refund(game.bet);
    await i.followUp({content:back ? "❌ Fehler im Spiel. Du hast deinen Einsatz zurück, bitte starte neu." : "❌ Fehler im Spiel. Falls Coins fehlen, melde dich beim Team.",flags:64}).catch(()=>{});
  } finally {
    game.busy = false;
  }
}

// ─── XP & Level ──────────────────────────────────────────────────────────────

async function handleMessage(msg,client) {
  if(msg.author.bot||!msg.guild)return;
  const uid=msg.author.id,now=Date.now();
  if(now-(msgCd.get(uid)||0)<MSG_CD)return;
  msgCd.set(uid,now);
  const res=await change(uid,{xp:XP_PER_MESSAGE,boost:true});
  await afterChange(client,msg.member,msg.author,res);
}

async function handleReaction(react,user,client) {
  if(user.bot||!react.message.guildId)return;
  const uid=user.id,now=Date.now();
  if(now-(reactCd.get(uid)||0)<REACTION_CD)return;
  reactCd.set(uid,now);
  const res=await change(uid,{xp:XP_PER_REACTION,boost:true});
  const guild=react.message.guild||client.guilds.cache.get(react.message.guildId);
  const member=guild&&await guild.members.fetch(uid).catch(()=>null);
  await afterChange(client,member,user,res);
}

function milestone(l) {
  if(l===100)return "\n🎊 **MAX LEVEL!** 🎊";
  if(l===75||l===50||l===25)return "\n🎁 **MILESTONE!**";
  if(l%5===0)return "\n⭐ **5er Milestone!**";
  return "";
}

// Nach jeder Änderung: Level-Up melden und Rolle anpassen. Fehler hier dürfen nichts aufhalten.
async function afterChange(client,member,user,res) {
  try {
    const oldL=res.before.level,newL=res.after.level;
    if(newL>oldL){
      const e=new EmbedBuilder().setColor(0xF1C40F).setTitle("🎉 LEVEL UP!")
        .setDescription(`<@${user.id}> ist aufgestiegen!\n\n📊 **Level:** ${oldL} → **${newL}**\n🪙 **Coins:** +${res.levelCoins} (Gesamt: **${res.after.coins}**)${milestone(newL)}\n\nWeiter so! 💪`)
        .setThumbnail(user.displayAvatarURL()).setImage(IMAGE).setTimestamp();
      await sendLevelMessage(client,e);
      log(client,"SUCCESS","Level Up!",`User: ${user.tag}\nLevel: ${oldL} → ${newL}`,user);
    }
    if(member)await updateRoles(member,newL,client,newL>oldL);
  } catch(e) { console.error("❌ Level-Up Fehler:",e.message); }
}

async function sendLevelMessage(client,embed) {
  try{
    const ch=client.channels.cache.get(LEVELUP_CH)||await client.channels.fetch(LEVELUP_CH);
    await ch.send({embeds:[embed]});
  }catch(e){console.error("❌ Level-Nachricht Fehler:",e.message);}
}

// Jeder hat genau eine Level-Rolle: die höchste, die er erreicht hat (Level 7 behält also die Rolle von Level 5)
async function updateRoles(member,level,client,notify) {
  const step=Object.keys(LEVEL_ROLES).map(Number).filter(l=>l<=level).pop();
  const want=step?LEVEL_ROLES[step]:null;
  const role=want&&member.guild.roles.cache.get(want);
  if(want&&!role)return; // Rolle gelöscht: nichts anfassen
  const old=Object.values(LEVEL_ROLES).filter(id=>id!==want&&member.roles.cache.has(id));
  try{
    if(role&&!member.roles.cache.has(want)){
      await member.roles.add(want);
      log(client,"SUCCESS","Level-Rolle",`User: ${member.user.tag}\nLevel: ${level}\nRolle: ${role.name}`,member.user);
      if(notify)await member.send({embeds:[new EmbedBuilder().setColor(0x9B59B6).setTitle("🎁 Neue Rolle!").setDescription(`**Level ${level}**\n\n**Rolle:** ${role.name}`).setImage(IMAGE)]}).catch(()=>{});
    }
    if(old.length)await member.roles.remove(old);
  }catch(e){console.error("❌ Level-Rolle Fehler ("+member.user.tag+"):",e.message);}
}

// Fortschritt im aktuellen Level
function progress(d) {
  if(d.level>=100)return{text:"MAX",need:"–",prog:100};
  const xpN=getXpForLevel(d.level+1);
  return{text:d.xp+"/"+xpN,need:`${xpN-d.xp} XP`,prog:Math.min(100,Math.floor((d.xp/xpN)*100))};
}

async function betlabcoins(i) {
  const t=i.options.getUser("user")||i.user;
  const d=await getUser(t.id);
  const{text,need,prog}=progress(d);
  const b=getBoost(d);
  
  return i.reply({embeds:[new EmbedBuilder().setColor(COLOR).setTitle("🪙 Coins & Level")
    .setDescription(`User: **${t.username}**\n\n💰 **Coins:** ${d.coins}\n📊 **Level:** ${d.level}/100\n✨ **XP:** ${text}\n🎯 **Benötigt:** ${need}\n📈 **Progress:** ${prog}%\n\n🏆 **Total XP:** ${d.total_xp}${b>0?`\n⚡ **XP Boost:** +${b}%`:''}`)
    .setThumbnail(t.displayAvatarURL()).setImage(IMAGE)],flags:64});
}

async function betlabxp(i) {
  const t=i.options.getUser("user")||i.user;
  const d=await getUser(t.id);
  const{text,need,prog}=progress(d);
  const bar="█".repeat(Math.floor(prog/5))+"░".repeat(20-Math.floor(prog/5));
  const b=getBoost(d);
  
  return i.reply({embeds:[new EmbedBuilder().setColor(COLOR).setTitle("📊 XP Stats")
    .setDescription(`User: **${t.username}**\n\n**Level:** ${d.level}/100\n\n**XP:** ${text}\n**Benötigt:** ${need}\n\n**Progress:**\n${bar} **${prog}%**\n\n🏆 **Total:** ${d.total_xp}\n🪙 **Coins:** ${d.coins}${b>0?`\n⚡ **XP Boost:** +${b}%`:''}`)
    .setThumbnail(t.displayAvatarURL()).setImage(IMAGE)],flags:64});
}

async function betlabcf(i, client) {
  const amt=i.options.getInteger("anzahl");
  const bet=await placeBet(i.user.id,amt);
  if(!bet)return tooPoor(i);
  try{
  
  // Animation mit Emojis
  const embed1 = new EmbedBuilder()
    .setColor(0xF1C40F)
    .setTitle("🪙 COINFLIP")
    .setDescription(`**Einsatz:** ${amt} Coins\n\n🎲 Die Münze wird geworfen...`)
    .setThumbnail(i.user.displayAvatarURL());
  
  await i.editReply({ embeds: [embed1] });
  await new Promise(r=>setTimeout(r,1500));
  
  const embed2 = new EmbedBuilder()
    .setColor(0xF1C40F)
    .setTitle("🪙 COINFLIP")
    .setDescription(`**Einsatz:** ${amt} Coins\n\n🌀 Die Münze dreht sich...`)
    .setThumbnail(i.user.displayAvatarURL());
  
  await i.editReply({ embeds: [embed2] });
  await new Promise(r=>setTimeout(r,1500));
  
  // Ergebnis berechnen
  const won=Math.random()<0.5;
  
  const r=await settle(i,bet,won?amt:-amt);
  const newC=r.coins;
  
  // Ergebnis Embed
  const resultDesc=`**Einsatz:** ${amt} Coins\n\n`+(won
    ?`# 🎉 GEWONNEN!\n\n${winText(amt,r)}`
    :`# 💔 VERLOREN!\n\n❌ **-${amt} Coins**\n\n💰 **Balance:** ${newC} Coins`);
  
  const resultEmbed = new EmbedBuilder()
    .setColor(won ? 0x57F287 : 0xED4245)
    .setTitle(won ? "🎊 JACKPOT!" : "😢 SCHADE!")
    .setDescription(resultDesc)
    .setThumbnail(i.user.displayAvatarURL())
    .setImage(IMAGE)
    .setFooter({ text: won ? "Glückwunsch! 🍀" : "Nächstes Mal klappt's!" });
  
  log(i.client,"INFO","Coinflip",`User: ${i.user.tag}\nEinsatz: ${amt}\nErgebnis: ${won?"WIN":"LOSS"}${r.bonusXP>0?`\nBonus: ${r.bonusXP} XP`:''}\nBalance: ${newC}`,i.user);
  return await i.editReply({ embeds: [resultEmbed] });
  }catch(e){ await refund(bet); throw e; }
}

async function betlabranking(i) {
  const type=i.options.getString("type");
  let rows,title,line;
  if(type==="invites"){
    const {getRanking,points}=require("./invites");
    rows=(await getRanking()).filter(u=>points(u)>0).slice(0,5);
    title="🏆 TOP 5 INVITES";
    line=u=>`Punkte: **${points(u)}** (Normal: ${u.normal||0} | BETLAB: ${u.betlab||0} x2)`;
  }else{
    const col=type==="coins"?"coins":"total_xp";
    rows=must(await supabase.from("levels").select("*").order(col,{ascending:false}).limit(5),"Ranking")||[];
    title=type==="coins"?"🏆 TOP 5 COINS":"🏆 TOP 5 XP";
    line=type==="coins"?u=>`Coins: ${u.coins}`:u=>`Level: ${u.level} | XP: ${u.total_xp}`;
  }
  if(rows.length===0)return i.reply({content:"Noch keine Einträge.",flags:64});
  const m=["🥇","🥈","🥉","4.","5."];
  const names=await Promise.all(rows.map(u=>i.client.users.fetch(u.user_id).then(x=>x.username,()=>"Unbekannt")));
  const desc=rows.map((u,idx)=>`${m[idx]} **${names[idx]}**\n${line(u)}`).join("\n\n");
  return i.reply({embeds:[new EmbedBuilder().setColor(type==="coins"?0xF1C40F:COLOR).setTitle(title).setDescription(desc).setImage(IMAGE)],flags:64});
}

async function betlabeditcoins(i) {
  if(!i.member.roles.cache.has("963870711678640188"))return i.reply({content:"❌ Keine Berechtigung.",flags:64});
  const t=i.options.getUser("user");
  const amt=i.options.getInteger("anzahl");
  const{before}=await change(t.id,{set:{coins:amt}});
  log(i.client,"COINS","Coins editiert",`Ziel: ${t.tag}\nVorher: ${before.coins} → ${amt}`,i.user);
  return i.reply({content:`✅ Coins von **${t.username}** auf **${amt}** gesetzt (vorher ${before.coins}).`,flags:64});
}

async function betlabeditxp(i) {
  if(!i.member.roles.cache.has("963870711678640188"))return i.reply({content:"❌ Keine Berechtigung.",flags:64});
  const t=i.options.getUser("user");
  const tx=i.options.getInteger("xp");
  const{before,after}=await change(t.id,{set:{total_xp:tx}});
  const oldL=before.level,newL=after.level;
  
  if(newL!==oldL){
    const m=await i.guild.members.fetch(t.id).catch(()=>null);
    if(m)await updateRoles(m,newL,i.client,newL>oldL);
    await sendLevelMessage(i.client,new EmbedBuilder().setColor(0xF1C40F).setTitle("🎉 LEVEL ANGEPASST!")
      .setDescription(`<@${t.id}> wurde angepasst!\n\n📊 **Level:** ${oldL} → **${newL}**${newL>oldL?milestone(newL):""}`)
      .setThumbnail(t.displayAvatarURL()).setImage(IMAGE).setTimestamp());
  }
  
  log(i.client,"XP","XP editiert",`Ziel: ${t.tag}\nVorher: ${before.total_xp} (Lvl ${oldL})\nNachher: ${tx} (Lvl ${newL})`,i.user);
  return i.reply({content:`✅ XP von **${t.username}** auf **${tx}** gesetzt.\n**Level:** ${newL}`,flags:64});
}

async function handleCommand(i, client) {
  const COMMANDS={
    help:()=>require("./help_commands").helpCommand(i),
    betlabhelp:()=>require("./help_commands").helpCommand(i),
    teamhelp:()=>require("./help_commands").teamhelpCommand(i),
    betlabspin:()=>require("./dailyspin").betlabspin(i),
    giveaway:()=>require("./giveaway").startGiveaway(i),
    erinnerung:()=>require("./reminders").handleReminderCommand(i),
    betlabstats:()=>require("./stats_command").betlabstats(i),
    betlabcoins:()=>betlabcoins(i), betlabxp:()=>betlabxp(i), betlabranking:()=>betlabranking(i),
    betlabcoinflip:()=>betlabcf(i,client), betlabdice:()=>betlabdice(i,client), betlabblackjack:()=>betlabblackjack(i,client),
    betlabhighlow:()=>betlabhighlow(i,client), betlabrace:()=>betlabrace(i,client),
    betlabeditcoins:()=>betlabeditcoins(i), betlabeditxp:()=>betlabeditxp(i)
  };
  const fn=COMMANDS[i.commandName];
  if(!fn)return false;
  await fn();
  return true;
}

module.exports={handleMessage,handleReaction,handleCommand,handleBlackjackButton,handleHighLowButton,handleRaceButton,afterChange,refundAll,updateRoles};

// ═══════════════════════════════════════════════════════════════════════════════
// DICE GAME
// ═══════════════════════════════════════════════════════════════════════════════

const DICE_EMOJI = ["⚀","⚁","⚂","⚃","⚄","⚅"];

async function betlabdice(i, client) {
  const amt=i.options.getInteger("anzahl");
  const guess=i.options.getInteger("zahl");
  const bet=await placeBet(i.user.id,amt);
  if(!bet)return tooPoor(i);
  try{
  
  // Animation
  const embed1=new EmbedBuilder()
    .setColor(0x3498DB)
    .setTitle("🎲 DICE GAME")
    .setDescription(`**Einsatz:** ${amt} Coins\n**Deine Wahl:** ${guess}\n\n🎲 Der Würfel rollt...`)
    .setThumbnail(i.user.displayAvatarURL());
  
  await i.editReply({embeds:[embed1]});
  await new Promise(r=>setTimeout(r,1500));
  
  const embed2=new EmbedBuilder()
    .setColor(0x3498DB)
    .setTitle("🎲 DICE GAME")
    .setDescription(`**Einsatz:** ${amt} Coins\n**Deine Wahl:** ${guess}\n\n🌀 Der Würfel dreht sich...`)
    .setThumbnail(i.user.displayAvatarURL());
  
  await i.editReply({embeds:[embed2]});
  await new Promise(r=>setTimeout(r,1500));
  
  // Ergebnis
  const rolled=Math.floor(Math.random()*6)+1;
  const won=rolled===guess;
  const winAmount=amt*5;
  
  const r=await settle(i,bet,won?winAmount:-amt);
  const newC=r.coins;
  
  const resultDesc=`**Einsatz:** ${amt} Coins\n**Deine Wahl:** ${guess}\n**Gewürfelt:** ${DICE_EMOJI[rolled-1]} **${rolled}**\n\n`+(won
    ?`# 🎉 RICHTIG GERATEN!\n\n${winText(winAmount,r," (5x!)")}`
    :`# 💔 FALSCH!\n\n❌ **-${amt} Coins**\n\n💰 **Balance:** ${newC} Coins`);
  
  const resultEmbed=new EmbedBuilder()
    .setColor(won?0x57F287:0xED4245)
    .setTitle(won?"🎊 JACKPOT!":"😢 SCHADE!")
    .setDescription(resultDesc)
    .setThumbnail(i.user.displayAvatarURL())
    .setImage(IMAGE)
    .setFooter({text:won?"5x Gewinn! 🍀":"Nächstes Mal klappt's!"});
  
  log(i.client,"INFO","Dice",`User: ${i.user.tag}\nEinsatz: ${amt}\nGewählt: ${guess}\nGewürfelt: ${rolled}\nErgebnis: ${won?"WIN":"LOSS"}\nBalance: ${newC}`,i.user);
  return await i.editReply({embeds:[resultEmbed]});
  }catch(e){ await refund(bet); throw e; }
}

// ═══════════════════════════════════════════════════════════════════════════════
// BLACKJACK
// ═══════════════════════════════════════════════════════════════════════════════

const CARD_SUITS=["♠️","♥️","♣️","♦️"];
const CARD_VALUES=["A","2","3","4","5","6","7","8","9","10","J","Q","K"];

function drawCard(){
  const suit=CARD_SUITS[Math.floor(Math.random()*4)];
  const value=CARD_VALUES[Math.floor(Math.random()*13)];
  return{suit,value};
}

function cardValue(card){
  if(card.value==="A")return 11;
  if(["J","Q","K"].includes(card.value))return 10;
  return parseInt(card.value);
}

function handValue(hand){
  let val=0;
  let aces=0;
  for(const c of hand){
    val+=cardValue(c);
    if(c.value==="A")aces++;
  }
  while(val>21&&aces>0){val-=10;aces--;}
  return val;
}

function showHand(hand,hideFirst=false){
  if(hideFirst)return`🂠 **??** | ${hand[1].suit} **${hand[1].value}**`;
  return hand.map(c=>`${c.suit} **${c.value}**`).join(" | ");
}

const bjGames=new Map();

async function betlabblackjack(i, client) {
  const amt=i.options.getInteger("anzahl");
  const game=await startGame(bjGames,i,amt);
  if(!game)return;
  try{
  const playerHand=[drawCard(),drawCard()];
  const dealerHand=[drawCard(),drawCard()];
  
  Object.assign(game,{playerHand,dealerHand});
  const pVal=handValue(playerHand);
  
  let desc=`**Einsatz:** ${amt} Coins\n\n`;
  desc+=`**Deine Hand:** ${showHand(playerHand)}\n**Wert:** ${pVal}\n\n`;
  desc+=`**Dealer:** ${showHand(dealerHand,true)}\n\n`;
  
  const embed=new EmbedBuilder()
    .setColor(0xE74C3C)
    .setTitle("🃏 BLACKJACK")
    .setDescription(desc)
    .setThumbnail(i.user.displayAvatarURL())
    .setFooter({text:"Hit = Karte ziehen | Stand = Stehen bleiben | 10 Min. Zeit"});
  
  const row=new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("bj_hit").setLabel("🎴 HIT").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("bj_stand").setLabel("✋ STAND").setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId("bj_double").setLabel("⚡ DOUBLE").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("bj_surrender").setLabel("🏳️ SURRENDER").setStyle(ButtonStyle.Secondary)
  );
  
  if(pVal===21){
    bjGames.delete(i.user.id);
    return await bjBlackjack(i,playerHand,dealerHand,game.bet);
  }
  
  await i.reply({embeds:[embed],components:[row],flags:64});
  game.busy=false;
  }catch(e){ bjGames.delete(i.user.id); await refund(game.bet); throw e; }
}

async function handleBlackjackButton(i,client){
  return play(bjGames,i,"betlabblackjack",async function(game){
  const{playerHand,dealerHand,bet}=game;
  const done=()=>bjGames.delete(i.user.id);
  
  if(i.customId==="bj_hit"){
    playerHand.push(drawCard());
    const pVal=handValue(playerHand);
    
    if(pVal>21){
      done();
      await bjBust(i,playerHand,dealerHand,bet);
      return;
    }
    
    let desc=`**Einsatz:** ${bet.amt} Coins\n\n`;
    desc+=`**Deine Hand:** ${showHand(playerHand)}\n**Wert:** ${pVal}\n\n`;
    desc+=`**Dealer:** ${showHand(dealerHand,true)}\n\n`;
    
    const embed=new EmbedBuilder()
      .setColor(0xE74C3C)
      .setTitle("🃏 BLACKJACK")
      .setDescription(desc)
      .setThumbnail(i.user.displayAvatarURL())
      .setFooter({text:"Hit = Karte ziehen | Stand = Stehen bleiben | 10 Min. Zeit"});
    
    const row=new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("bj_hit").setLabel("🎴 HIT").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId("bj_stand").setLabel("✋ STAND").setStyle(ButtonStyle.Danger)
    );
    
    return await i.editReply({embeds:[embed],components:[row]});
  }
  
  if(i.customId==="bj_double"){
    if(playerHand.length!==2)return; // nur direkt am Anfang möglich
    if(!await raiseBet(bet)){
      return await i.followUp({content:"❌ Nicht genug Coins zum Verdoppeln!",flags:64});
    }
    
    // Einsatz verdoppelt: genau 1 Karte, dann Stand
    playerHand.push(drawCard());
    const pVal=handValue(playerHand);
    
    if(pVal>21){
      done();
      await bjBust(i,playerHand,dealerHand,bet);
      return;
    }
    
    // Dealer zieht
    while(handValue(dealerHand)<17){
      dealerHand.push(drawCard());
    }
    
    done();
    await bjResolve(i,playerHand,dealerHand,bet);
    return;
  }
  
  if(i.customId==="bj_surrender"){
    if(playerHand.length!==2)return; // nur direkt am Anfang möglich
    done();
    // 50% vom Einsatz zurück
    const returnAmount=Math.floor(bet.amt*0.5);
    const newC=(await settle(i,bet,returnAmount-bet.amt)).coins;
    
    let desc=`**Einsatz:** ${bet.amt} Coins\n\n`;
    desc+=`**Deine Hand:** ${showHand(playerHand)}\n**Wert:** ${handValue(playerHand)}\n\n`;
    desc+=`**Dealer:** ${showHand(dealerHand,true)}\n\n`;
    desc+=`# 🏳️ AUFGEGEBEN!\n\n↩️ **+${returnAmount} Coins zurück** (50%)\n\n💰 **Neue Balance:** ${newC} Coins`;
    
    const embed=new EmbedBuilder()
      .setColor(0xF39C12)
      .setTitle("🏳️ SURRENDER")
      .setDescription(desc)
      .setThumbnail(i.user.displayAvatarURL())
      .setImage(IMAGE)
      .setFooter({text:"50% zurück - Nächstes Mal!"});
    
    log(i.client,"INFO","Blackjack",`User: ${i.user.tag}\nEinsatz: ${bet.amt}\nErgebnis: SURRENDER\nZurück: ${returnAmount}\nBalance: ${newC}`,i.user);
    await i.editReply({embeds:[embed],components:[]});
    return;
  }
  
  if(i.customId==="bj_stand"){
    // Dealer zieht
    while(handValue(dealerHand)<17){
      dealerHand.push(drawCard());
    }
    
    done();
    await bjResolve(i,playerHand,dealerHand,bet);
  }
  });
}

async function bjBlackjack(i,playerHand,dealerHand,bet){
  const profit=Math.floor(bet.amt*1.5);
  const r=await settle(i,bet,profit);
  const newC=r.coins;
  
  let desc=`**Einsatz:** ${bet.amt} Coins\n\n`;
  desc+=`**Deine Hand:** ${showHand(playerHand)}\n**Wert:** 21\n\n`;
  desc+=`**Dealer:** ${showHand(dealerHand)}\n**Wert:** ${handValue(dealerHand)}\n\n`;
  desc+=`# 🎉 BLACKJACK!\n\n${winText(profit,r," (2.5x!)")}`;
  
  const embed=new EmbedBuilder()
    .setColor(0x57F287)
    .setTitle("🎊 BLACKJACK!")
    .setDescription(desc)
    .setThumbnail(i.user.displayAvatarURL())
    .setImage(IMAGE)
    .setFooter({text:"BLACKJACK! 🍀"});
  
  log(i.client,"INFO","Blackjack",`User: ${i.user.tag}\nEinsatz: ${bet.amt}\nErgebnis: BLACKJACK\nBalance: ${newC}`,i.user);
  return await i.reply({embeds:[embed],flags:64});
}

async function bjBust(i,playerHand,dealerHand,bet){
  const newC=(await settle(i,bet,-bet.amt)).coins;
  
  const pVal=handValue(playerHand);
  
  let desc=`**Einsatz:** ${bet.amt} Coins\n\n`;
  desc+=`**Deine Hand:** ${showHand(playerHand)}\n**Wert:** ${pVal}\n\n`;
  desc+=`**Dealer:** ${showHand(dealerHand,true)}\n\n`;
  desc+=`# 💥 BUST!\n\n❌ **-${bet.amt} Coins**\n\n💰 **Neue Balance:** ${newC} Coins`;
  
  const embed=new EmbedBuilder()
    .setColor(0xED4245)
    .setTitle("💥 BUST!")
    .setDescription(desc)
    .setThumbnail(i.user.displayAvatarURL())
    .setImage(IMAGE)
    .setFooter({text:"Über 21! Nächstes Mal!"});
  
  log(i.client,"INFO","Blackjack",`User: ${i.user.tag}\nEinsatz: ${bet.amt}\nErgebnis: BUST\nBalance: ${newC}`,i.user);
  return await i.editReply({embeds:[embed],components:[]});
}

async function bjResolve(i,playerHand,dealerHand,bet){
  const pVal=handValue(playerHand);
  const dVal=handValue(dealerHand);
  const result=dVal>21||pVal>dVal?"WIN":pVal===dVal?"PUSH":"LOSS";
  const r=await settle(i,bet,result==="WIN"?bet.amt:result==="PUSH"?0:-bet.amt);
  const newC=r.coins,bonusXP=r.bonusXP;
  
  let desc=`**Einsatz:** ${bet.amt} Coins\n\n`;
  desc+=`**Deine Hand:** ${showHand(playerHand)}\n**Wert:** ${pVal}\n\n`;
  desc+=`**Dealer:** ${showHand(dealerHand)}\n**Wert:** ${dVal}\n\n`;
  
  if(result==="WIN"){
    desc+=`# 🎉 GEWONNEN!\n\n${winText(bet.amt,r)}`;
  }else if(result==="PUSH"){
    desc+=`# 🤝 UNENTSCHIEDEN!\n\n↔️ **Einsatz zurück**\n\n💰 **Balance:** ${newC} Coins`;
  }else{
    desc+=`# 💔 VERLOREN!\n\n❌ **-${bet.amt} Coins**\n\n💰 **Balance:** ${newC} Coins`;
  }
  
  const embed=new EmbedBuilder()
    .setColor(result==="WIN"?0x57F287:result==="PUSH"?0xF1C40F:0xED4245)
    .setTitle(result==="WIN"?"🎊 GEWONNEN!":result==="PUSH"?"🤝 UNENTSCHIEDEN":"😢 VERLOREN")
    .setDescription(desc)
    .setThumbnail(i.user.displayAvatarURL())
    .setImage(IMAGE)
    .setFooter({text:result==="WIN"?"Glückwunsch! 🍀":result==="PUSH"?"Kein Gewinner!":"Nächstes Mal klappt's!"});
  
  log(i.client,"INFO","Blackjack",`User: ${i.user.tag}\nEinsatz: ${bet.amt}\nErgebnis: ${result}${bonusXP>0?`\nBonus: ${bonusXP} XP`:''}\nBalance: ${newC}`,i.user);
  return await i.editReply({embeds:[embed],components:[]});
}


// ═══════════════════════════════════════════════════════════════════════════════
// HIGH/LOW GAME
// ═══════════════════════════════════════════════════════════════════════════════

const hlGames = new Map();
const HIGHLOW_MULTIPLIERS = [1.5, 2, 3, 4.5, 6, 8, 12, 18, 25, 40];

async function betlabhighlow(i, client) {
  const amt = i.options.getInteger("anzahl");
  const game = await startGame(hlGames, i, amt);
  if(!game) return;
  try {
  const firstNum = Math.floor(Math.random() * 100) + 1;
  Object.assign(game, { round: 0, currentNum: firstNum, history: [firstNum] });
  
  let desc = `**Einsatz:** ${amt} Coins\n**Runde:** 1\n**Bei richtigem Tipp:** ${HIGHLOW_MULTIPLIERS[1]}x\n\n`;
  desc += `# 🎲 AKTUELLE ZAHL: **${firstNum}**\n\n`;
  desc += `Wird die nächste Zahl höher oder niedriger sein?`;
  
  const embed = new EmbedBuilder()
    .setColor(0x3498DB)
    .setTitle("🔢 HIGH/LOW")
    .setDescription(desc)
    .setThumbnail(i.user.displayAvatarURL())
    .setFooter({text: "Tipp richtig = Weiter! Falsch = Alles verloren! | 10 Min. Zeit"});
  
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("hl_higher").setLabel("📈 HIGHER").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("hl_lower").setLabel("📉 LOWER").setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId("hl_cashout").setLabel("💰 CASHOUT").setStyle(ButtonStyle.Primary).setDisabled(true)
  );
  
  await i.reply({embeds: [embed], components: [row], flags: 64});
  game.busy = false;
  } catch(e) { hlGames.delete(i.user.id); await refund(game.bet); throw e; }
}

async function handleHighLowButton(i, client) {
  return play(hlGames, i, "betlabhighlow", async function(game) {
  const {round, currentNum, history} = game;
  const bet = game.bet.amt;
  
  if(i.customId === "hl_cashout") {
    if(round < 1) return; // Knopf aus einem alten Spiel
    const multi = HIGHLOW_MULTIPLIERS[round];
    const winAmount = Math.floor(bet * multi);
    const profit = winAmount - bet;
    hlGames.delete(i.user.id);
    const r = await settle(i, game.bet, profit);
    const newC = r.coins;
    
    let desc = `**Einsatz:** ${bet} Coins\n**Runden geschafft:** ${round}\n**Multiplikator:** ${multi}x\n\n`;
    desc += `# 💰 AUSGEZAHLT!\n\n${winText(profit, r)}`;
    
    const embed = new EmbedBuilder()
      .setColor(0x57F287)
      .setTitle("🎊 GEWINN GESICHERT!")
      .setDescription(desc)
      .setThumbnail(i.user.displayAvatarURL())
      .setImage(IMAGE)
      .setFooter({text: `${round} Runden gemeistert! 🍀`});
    
    log(i.client, "INFO", "HighLow", `User: ${i.user.tag}\nEinsatz: ${bet}\nRunden: ${round}\nGewinn: ${winAmount}\nBalance: ${newC}`, i.user);
    await i.editReply({embeds: [embed], components: []});
    return;
  }
  
  if(round >= HIGHLOW_MULTIPLIERS.length - 1) return; // Maximum erreicht, nur noch auszahlen
  const choice = i.customId === "hl_higher" ? "higher" : "lower";
  
  // Animation
  let desc = `**Einsatz:** ${bet} Coins\n**Runde:** ${round + 1}\n\n`;
  desc += `**Letzte Zahl:** ${currentNum}\n**Deine Wahl:** ${choice === "higher" ? "📈 HIGHER" : "📉 LOWER"}\n\n`;
  desc += `🎲 Neue Zahl wird gezogen...`;
  
  const animEmbed = new EmbedBuilder()
    .setColor(0xF1C40F)
    .setTitle("🔢 HIGH/LOW")
    .setDescription(desc)
    .setThumbnail(i.user.displayAvatarURL());
  
  await i.editReply({embeds: [animEmbed], components: []});
  await new Promise(r => setTimeout(r, 2000));
  
  const newNum = Math.floor(Math.random() * 100) + 1;
  const correct = (choice === "higher" && newNum > currentNum) || (choice === "lower" && newNum < currentNum);
  
  if(!correct || newNum === currentNum) {
    // VERLOREN
    hlGames.delete(i.user.id);
    const newC = (await settle(i, game.bet, -bet)).coins;
    
    
    let loseDesc = `**Einsatz:** ${bet} Coins\n**Runden geschafft:** ${round}\n\n`;
    loseDesc += `**Letzte Zahl:** ${currentNum}\n**Neue Zahl:** ${newNum}\n\n`;
    loseDesc += `# 💔 FALSCH!\n\n❌ **-${bet} Coins**\n\n💰 **Neue Balance:** ${newC} Coins`;
    
    const loseEmbed = new EmbedBuilder()
      .setColor(0xED4245)
      .setTitle("😢 GAME OVER!")
      .setDescription(loseDesc)
      .setThumbnail(i.user.displayAvatarURL())
      .setImage(IMAGE)
      .setFooter({text: "Nächstes Mal klappt's!"});
    
    log(i.client, "INFO", "HighLow", `User: ${i.user.tag}\nEinsatz: ${bet}\nRunden: ${round}\nErgebnis: LOSS\nBalance: ${newC}`, i.user);
    await i.editReply({embeds: [loseEmbed], components: []});
    return;
  }
  
  // RICHTIG - Weiter!
  const newRound = round + 1;
  const multi = HIGHLOW_MULTIPLIERS[newRound];
  game.round = newRound;
  game.currentNum = newNum;
  game.history.push(newNum);
  
  let nextDesc = `**Einsatz:** ${bet} Coins\n**Runde:** ${newRound + 1}\n**Multiplikator:** ${multi}x\n\n`;
  nextDesc += `# 🎲 AKTUELLE ZAHL: **${newNum}**\n\n`;
  nextDesc += `**Verlauf:** ${history.join(" → ")} → **${newNum}**\n\n`;
  nextDesc += `Wird die nächste Zahl höher oder niedriger sein?`;
  
  const nextEmbed = new EmbedBuilder()
    .setColor(0x57F287)
    .setTitle("✅ RICHTIG!")
    .setDescription(nextDesc)
    .setThumbnail(i.user.displayAvatarURL())
    .setFooter({text: `Aktueller Gewinn: ${Math.floor(bet * multi)} Coins`});
  
  const nextRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("hl_higher").setLabel("📈 HIGHER").setStyle(ButtonStyle.Success).setDisabled(newRound >= HIGHLOW_MULTIPLIERS.length - 1),
    new ButtonBuilder().setCustomId("hl_lower").setLabel("📉 LOWER").setStyle(ButtonStyle.Danger).setDisabled(newRound >= HIGHLOW_MULTIPLIERS.length - 1),
    new ButtonBuilder().setCustomId("hl_cashout").setLabel("💰 CASHOUT").setStyle(ButtonStyle.Primary)
  );
  
  await i.editReply({embeds: [nextEmbed], components: [nextRow]});
  });
}


// ═══════════════════════════════════════════════════════════════════════════════
// RACE GAME
// ═══════════════════════════════════════════════════════════════════════════════

const RACE_ANIMALS = [
  { id: 1, emoji: "🐎", name: "Pferd" },
  { id: 2, emoji: "🐕", name: "Hund" },
  { id: 3, emoji: "🐇", name: "Hase" },
  { id: 4, emoji: "🐢", name: "Schildkröte" },
  { id: 5, emoji: "🦘", name: "Känguru" },
  { id: 6, emoji: "🐆", name: "Gepard" },
  { id: 7, emoji: "🦊", name: "Fuchs" },
  { id: 8, emoji: "🐿️", name: "Eichhörnchen" },
  { id: 9, emoji: "🦌", name: "Hirsch" },
  { id: 10, emoji: "🐅", name: "Tiger" }
];

const raceGames = new Map();

async function betlabrace(i, client) {
  const amt = i.options.getInteger("anzahl");
  const game = await startGame(raceGames, i, amt);
  if(!game) return;
  try {
  
  let desc = `**Einsatz:** ${amt} Coins\n\n🏁 **WÄHLE DEIN TIER!**\n\n`;
  for(const a of RACE_ANIMALS) {
    desc += `**${a.id}.** ${a.emoji} ${a.name}\n`;
  }
  
  const embed = new EmbedBuilder()
    .setColor(0x3498DB)
    .setTitle("🏇 RACE - TIER WÄHLEN")
    .setDescription(desc)
    .setThumbnail(i.user.displayAvatarURL())
    .setFooter({text: "Klicke auf dein Tier!"});
  
  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("race_1").setLabel("1️⃣ 🐎").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("race_2").setLabel("2️⃣ 🐕").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("race_3").setLabel("3️⃣ 🐇").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("race_4").setLabel("4️⃣ 🐢").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("race_5").setLabel("5️⃣ 🦘").setStyle(ButtonStyle.Primary)
  );
  
  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("race_6").setLabel("6️⃣ 🐆").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("race_7").setLabel("7️⃣ 🦊").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("race_8").setLabel("8️⃣ 🐿️").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("race_9").setLabel("9️⃣ 🦌").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("race_10").setLabel("🔟 🐅").setStyle(ButtonStyle.Primary)
  );
  
  await i.reply({embeds: [embed], components: [row1, row2], flags: 64});
  game.busy = false;
  } catch(e) { raceGames.delete(i.user.id); await refund(game.bet); throw e; }
}

async function handleRaceButton(i, client) {
  return play(raceGames, i, "betlabrace", async function(game) {
  const choice = parseInt(i.customId.split("_")[1]);
  const selected = RACE_ANIMALS[choice - 1];
  const bet = game.bet.amt;
  
  // START
  let desc = `**Einsatz:** ${bet} Coins\n**Deine Wahl:** ${selected.emoji} **${selected.name}** (#${choice})\n\n`;
  desc += `🏁 **DAS RENNEN BEGINNT!**\n\n`;
  desc += `Auf die Plätze... Fertig...`;
  
  const embed1 = new EmbedBuilder()
    .setColor(0xF1C40F)
    .setTitle("🏇 RACE")
    .setDescription(desc)
    .setThumbnail(i.user.displayAvatarURL())
    .setFooter({text: "⏱️ Das Rennen startet gleich!"});
  
  await i.editReply({embeds: [embed1], components: []});
  await new Promise(r => setTimeout(r, 1500));
  
  // Rennen simulieren - jedes Tier bekommt zufällige Geschwindigkeit
  const raceResults = RACE_ANIMALS.map(a => ({
    ...a,
    speed: Math.random() * 100 + 50,
    progress: 0
  }));
  
  // Animation Phasen: 25%, 50%, 75%, 100%
  const phases = [
    {pct: 25, text: "🏁 **25% - DAS FELD IST NOCH DICHT!**", color: 0xE67E22},
    {pct: 50, text: "🏁 **50% - ES BILDEN SICH FAVORITEN!**", color: 0xE74C3C},
    {pct: 75, text: "🏁 **75% - DER ENDSPURT BEGINNT!**", color: 0x9B59B6},
    {pct: 100, text: "🏁 **ZIELEINLAUF!**", color: 0xF1C40F}
  ];
  
  for(const phase of phases) {
    for(const r of raceResults) {
      r.progress = Math.min((r.speed / 150) * phase.pct, phase.pct);
    }
    raceResults.sort((a, b) => b.progress - a.progress);
    
    let phaseDesc = `**Einsatz:** ${bet} Coins\n**Deine Wahl:** ${selected.emoji} **${selected.name}**\n\n`;
    phaseDesc += `${phase.text}\n\n`;
    
    for(let idx = 0; idx < raceResults.length; idx++) {
      const a = raceResults[idx];
      const barLength = Math.floor(a.progress / 10);
      const bar = "▓".repeat(barLength) + "░".repeat(10 - barLength);
      const marker = a.id === choice ? " ← 🎯" : "";
      phaseDesc += `${a.emoji} ${bar}${marker}\n`;
    }
    
    const phaseEmbed = new EmbedBuilder()
      .setColor(phase.color)
      .setTitle("🏇 RACE")
      .setDescription(phaseDesc)
      .setThumbnail(i.user.displayAvatarURL());
    
    await i.editReply({embeds: [phaseEmbed]});
    await new Promise(r => setTimeout(r, 1500));
  }
  
  // Finale Sortierung nach Geschwindigkeit
  raceResults.sort((a, b) => b.speed - a.speed);
  
  // ERGEBNIS
  const place = raceResults.findIndex(a => a.id === choice) + 1;
  let multi = 0;
  let result = "";
  
  if(place === 1) {
    multi = 5;
    result = "WIN";
  } else if(place === 2) {
    multi = 3;
    result = "WIN";
  } else if(place === 3) {
    multi = 2;
    result = "WIN";
  } else if(place === 4 || place === 5) {
    multi = 1;
    result = "PUSH";
  } else {
    multi = 0;
    result = "LOSS";
  }
  
  const profit = Math.floor(bet * multi) - bet;
  raceGames.delete(i.user.id);
  const r = await settle(i, game.bet, profit);
  const newC = r.coins;
  
  // Ergebnis Embed
  let desc3 = `**Einsatz:** ${bet} Coins\n**Deine Wahl:** ${selected.emoji} **${selected.name}**\n\n`;
  desc3 += `🏁 **ENDERGEBNIS:**\n\n`;
  
  for(let idx = 0; idx < Math.min(5, raceResults.length); idx++) {
    const a = raceResults[idx];
    const medal = idx === 0 ? "🥇" : idx === 1 ? "🥈" : idx === 2 ? "🥉" : idx === 3 || idx === 4 ? "🏅" : "";
    const marker = a.id === choice ? " ← **DU**" : "";
    desc3 += `${medal} **Platz ${idx + 1}:** ${a.emoji} ${a.name}${marker}\n`;
  }
  
  desc3 += `\n`;
  
  if(result === "WIN") {
    desc3 += `# 🎉 PLATZ ${place}!\n\n${winText(profit, r, ` (${multi}x)`)}`;
  } else if(result === "PUSH") {
    desc3 += `# 🤝 PLATZ ${place}!\n\n↔️ **Einsatz zurück**`;
  } else {
    desc3 += `# 💔 PLATZ ${place}!\n\n❌ **-${bet} Coins**`;
  }
  
  if(result !== "WIN") desc3 += `\n\n💼 **Balance:** ${newC} Coins`;
  
  const resultEmbed = new EmbedBuilder()
    .setColor(result === "WIN" ? 0x57F287 : result === "PUSH" ? 0xF1C40F : 0xED4245)
    .setTitle(result === "WIN" ? "🎊 GEWONNEN!" : result === "PUSH" ? "🤝 UNENTSCHIEDEN" : "😢 VERLOREN")
    .setDescription(desc3)
    .setThumbnail(i.user.displayAvatarURL())
    .setImage(IMAGE)
    .setFooter({text: result === "WIN" ? `Top ${place}! 🍀` : result === "PUSH" ? "Platz 4-5!" : "Nächstes Mal!"});
  
  log(i.client, "INFO", "Race", `User: ${i.user.tag}\nEinsatz: ${bet}\nTier: ${selected.name}\nPlatz: ${place}\nErgebnis: ${result}\nBalance: ${newC}`, i.user);
  await i.editReply({embeds: [resultEmbed]});
  });
}
