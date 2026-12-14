// Diagnostico das permissoes efetivas do bot em um canal.
// Uso: npx tsx scripts/check-channel-perms.ts <channelId>
import "dotenv/config";

const token = process.env.DISCORD_TOKEN ?? "";
const channelId = process.argv[2];

const PERMS: Array<[bigint, string]> = [
  [1n << 3n, "Administrador"],
  [1n << 10n, "Ver Canal"],
  [1n << 11n, "Enviar Mensagens"],
  [1n << 13n, "Gerenciar Mensagens"],
  [1n << 14n, "Inserir Links (embeds)"],
  [1n << 15n, "Anexar Arquivos"],
  [1n << 16n, "Ler Historico de Mensagens"],
  [1n << 28n, "Gerenciar Cargos"],
];

async function api(path: string): Promise<any> {
  const res = await fetch(`https://discord.com/api/v10${path}`, {
    headers: { Authorization: `Bot ${token}` },
  });
  if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
  return res.json();
}

async function main(): Promise<void> {
  if (!channelId) {
    console.error("Informe o ID do canal: npx tsx scripts/check-channel-perms.ts <channelId>");
    process.exit(1);
  }
  const me = await api("/users/@me");
  const channel = await api(`/channels/${channelId}`);
  const guildId: string = channel.guild_id;
  const member = await api(`/guilds/${guildId}/members/${me.id}`);
  const roles: any[] = await api(`/guilds/${guildId}/roles`);
  const roleMap = new Map<string, any>(roles.map((r) => [r.id, r]));

  let base = 0n;
  const everyone = roleMap.get(guildId);
  if (everyone) base |= BigInt(everyone.permissions);
  for (const roleId of member.roles as string[]) {
    const role = roleMap.get(roleId);
    if (role) base |= BigInt(role.permissions);
  }

  const all = (1n << 64n) - 1n;
  let everyoneAllow = 0n;
  let everyoneDeny = 0n;
  let roleAllow = 0n;
  let roleDeny = 0n;
  let memberAllow = 0n;
  let memberDeny = 0n;
  for (const ow of channel.permission_overwrites ?? []) {
    const allow = BigInt(ow.allow);
    const deny = BigInt(ow.deny);
    if (ow.type === 0 && ow.id === guildId) {
      everyoneAllow |= allow;
      everyoneDeny |= deny;
    } else if (ow.type === 0 && (member.roles as string[]).includes(ow.id)) {
      roleAllow |= allow;
      roleDeny |= deny;
    } else if (ow.type === 1 && ow.id === me.id) {
      memberAllow |= allow;
      memberDeny |= deny;
    }
  }

  let effective = (base & ~everyoneDeny) | everyoneAllow;
  effective = (effective & ~roleDeny) | roleAllow;
  effective = (effective & ~memberDeny) | memberAllow;
  effective &= all;

  console.log(`Canal: #${channel.name} (tipo ${channel.type}) em ${guildId}`);
  console.log(`Bot: ${me.username}`);
  if ((effective & (1n << 3n)) !== 0n) {
    console.log("Permissoes efetivas: ADMINISTRADOR (todas)");
    return;
  }
  console.log("Permissoes efetivas relevantes:");
  for (const [bit, name] of PERMS) {
    console.log(` - ${name}: ${(effective & bit) !== 0n ? "OK" : "FALTANDO"}`);
  }
}

void main().catch((err) => {
  console.error("Falha no diagnostico:", err instanceof Error ? err.message : err);
  process.exit(1);
});
