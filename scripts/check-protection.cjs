const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync("data/store.db");
const s = (k) => db.prepare("SELECT value FROM settings WHERE key = ?").get(k)?.value;
console.log("protection_enabled =", s("protection_enabled"));
console.log("protection_channel_id =", s("protection_channel_id"));
console.log("linkguard_enabled =", s("linkguard_enabled"));
console.log("--- ultimas ocorrencias ---");
for (const r of db
  .prepare("SELECT id, user_id, user_tag, ban_status, ban_error, cleanup_status, notice_channel_id, notice_message_id, created_at FROM protection_incidents ORDER BY id DESC LIMIT 5")
  .all()) {
  console.log(
    ` #${r.id} ${r.user_tag ?? r.user_id} | ban=${r.ban_status}${r.ban_error ? ` (${r.ban_error.slice(0, 80)})` : ""} | limpeza=${r.cleanup_status} | dm_canal=${r.notice_channel_id ?? "nenhum"} dm_msg=${r.notice_message_id ?? "nenhuma"} | ${r.created_at}`,
  );
}
db.close();
