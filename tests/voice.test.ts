import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VoiceKeeper, type VoiceAdapter, type VoiceConnectionLike } from "../src/services/voice-service";

class FakeConnection implements VoiceConnectionLike {
  channelId: string | null;
  status = "ready";
  private stateListeners: Array<(status: string) => void> = [];
  private errorListeners: Array<(error: Error) => void> = [];

  constructor(channelId: string) {
    this.channelId = channelId;
  }
  destroy(): void {
    this.channelId = null;
    this.emitState("destroyed");
  }
  onStateChange(listener: (status: string) => void): () => void {
    this.stateListeners.push(listener);
    return () => {
      this.stateListeners = this.stateListeners.filter((l) => l !== listener);
    };
  }
  onError(listener: (error: Error) => void): () => void {
    this.errorListeners.push(listener);
    return () => {
      this.errorListeners = this.errorListeners.filter((l) => l !== listener);
    };
  }
  emitState(status: string): void {
    this.status = status;
    for (const l of [...this.stateListeners]) l(status);
  }
  emitError(error: Error): void {
    for (const l of [...this.errorListeners]) l(error);
  }
}

class FakeAdapter implements VoiceAdapter {
  connections = new Map<string, FakeConnection>();
  joins: Array<{ guildId: string; channelId: string }> = [];
  joinShouldThrow = false;

  join(guildId: string, channelId: string): VoiceConnectionLike {
    if (this.joinShouldThrow) throw new Error("Missing Access");
    const connection = new FakeConnection(channelId);
    this.connections.set(guildId, connection);
    this.joins.push({ guildId, channelId });
    return connection;
  }
  get(guildId: string): VoiceConnectionLike | undefined {
    const connection = this.connections.get(guildId);
    if (!connection || connection.status === "destroyed") return undefined;
    return connection;
  }
}

function makeKeeper(adapter: FakeAdapter, channelRef: { value: string | null }) {
  return new VoiceKeeper({
    getGuildId: () => "G1",
    getChannelId: () => channelRef.value,
    adapter,
    watchdogMs: 1_000,
    retryDelaysMs: [100, 200],
    log: () => {},
  });
}

describe("VoiceKeeper (presenca 24/7 em canal de voz)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("entra no canal configurado ao iniciar", () => {
    const adapter = new FakeAdapter();
    const keeper = makeKeeper(adapter, { value: "V1" });
    keeper.start();
    expect(adapter.joins).toEqual([{ guildId: "G1", channelId: "V1" }]);
    keeper.stop();
  });

  it("nao reconecta se ja esta conectado (watchdog nao duplica)", () => {
    const adapter = new FakeAdapter();
    const keeper = makeKeeper(adapter, { value: "V1" });
    keeper.start();
    vi.advanceTimersByTime(5_000);
    expect(adapter.joins).toHaveLength(1);
    keeper.stop();
  });

  it("reconecta quando a conexao cai", () => {
    const adapter = new FakeAdapter();
    const keeper = makeKeeper(adapter, { value: "V1" });
    keeper.start();
    const first = adapter.connections.get("G1")!;
    first.emitState("disconnected");
    vi.advanceTimersByTime(2_000);
    expect(adapter.joins).toHaveLength(2);
    expect(adapter.connections.get("G1")?.channelId).toBe("V1");
    keeper.stop();
  });

  it("nao sai do canal sozinho enquanto estiver ativo", () => {
    const adapter = new FakeAdapter();
    const keeper = makeKeeper(adapter, { value: "V1" });
    keeper.start();
    const connection = adapter.connections.get("G1")!;
    vi.advanceTimersByTime(120_000);
    expect(connection.channelId).toBe("V1");
    keeper.stop();
  });

  it("para de tentar reconectar apos stop()", () => {
    const adapter = new FakeAdapter();
    const keeper = makeKeeper(adapter, { value: "V1" });
    keeper.start();
    const connection = adapter.connections.get("G1")!;
    keeper.stop();
    connection.emitState("disconnected");
    vi.advanceTimersByTime(10_000);
    expect(adapter.joins).toHaveLength(1);
  });

  it("nao conecta quando o canal nao esta configurado", () => {
    const adapter = new FakeAdapter();
    const keeper = makeKeeper(adapter, { value: null });
    keeper.start();
    expect(adapter.joins).toHaveLength(0);
    keeper.stop();
  });

  it("desconecta quando o canal configurado e limpo", () => {
    const adapter = new FakeAdapter();
    const channelRef = { value: "V1" as string | null };
    const keeper = makeKeeper(adapter, channelRef);
    keeper.start();
    channelRef.value = null;
    keeper.syncNow();
    expect(adapter.get("G1")).toBeUndefined();
    keeper.stop();
  });

  it("tenta de novo com backoff quando a entrada falha e depois consegue", () => {
    const adapter = new FakeAdapter();
    adapter.joinShouldThrow = true;
    const keeper = makeKeeper(adapter, { value: "V1" });
    keeper.start();
    expect(adapter.joins).toHaveLength(0);
    vi.advanceTimersByTime(100); // 1a retentativa (falha)
    vi.advanceTimersByTime(200); // 2a retentativa (falha)
    adapter.joinShouldThrow = false;
    vi.advanceTimersByTime(200); // 3a retentativa (sucesso)
    expect(adapter.joins).toEqual([{ guildId: "G1", channelId: "V1" }]);
    keeper.stop();
  });

  it("startAfter espera o atraso e nao inicia depois de stop()", () => {
    const adapter = new FakeAdapter();
    const keeper = makeKeeper(adapter, { value: "V1" });
    keeper.startAfter(500);
    vi.advanceTimersByTime(400);
    expect(adapter.joins).toHaveLength(0);
    vi.advanceTimersByTime(100);
    expect(adapter.joins).toHaveLength(1);
    keeper.stop();

    const adapter2 = new FakeAdapter();
    const keeper2 = makeKeeper(adapter2, { value: "V1" });
    keeper2.startAfter(500);
    keeper2.stop();
    vi.advanceTimersByTime(1_000);
    expect(adapter2.joins).toHaveLength(0);
  });
});
