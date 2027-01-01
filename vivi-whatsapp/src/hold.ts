// Pausa do privado quando o WhatsApp restringe a conta ("reachout timelock").
//
// Com a restrição ativa, contato novo sempre espera. Respostas a quem já escreveu saem (escolha do Felipe em 31/12/2026),
// até isso derrubar a Vivi uma vez: daí em diante (strict) as mensagens privadas ficam guardadas, nem "lida" ela marca,
// e são tratadas aos poucos quando o WhatsApp liberar.

export interface TimeLock {
  isActive?: boolean;
  timeEnforcementEnds?: Date;
}
interface HeldStore {
  hold(chatId: string, data: string): void;
  held(): { id: number; chat_id: string; data: string }[];
  dropHeld(id: number): void;
}
export interface HoldDeps {
  store: HeldStore;
  log: (...a: unknown[]) => void;
  check: () => Promise<unknown>; // consulta a restrição; a resposta chega em update()
  connected: () => boolean;
  strict: () => boolean; // true: durante a restrição, nem respostas saem
  replay: (data: string, more: boolean) => Promise<void>; // more: há outra mensagem da mesma conversa depois desta
  now?: () => number;
}

export const MARGIN_MS = 2 * 60_000; // folga depois do horário que o WhatsApp informa
export const RECHECK_MS = 5 * 60_000;
const MAX_HELD = 500;

export class Hold {
  private d: HoldDeps;
  private until = Infinity; // sem a resposta do WhatsApp, considera restrito
  private checkedAt = -Infinity;
  private busy = false;
  constructor(deps: HoldDeps) {
    this.d = deps;
  }

  private now = () => this.d.now?.() ?? Date.now();
  /** Restrição ativa (ou ainda desconhecida): nada para contato novo. */
  locked = (): boolean => this.until > 0;
  /** Restrição confirmada pelo WhatsApp, não só ainda desconhecida. */
  restricted = (): boolean => this.until > 0 && this.until !== Infinity;
  /** Nem respostas podem sair. */
  blocked = (): boolean => this.until === Infinity || (this.locked() && this.d.strict());

  update(lock: TimeLock): void {
    const was = this.until;
    this.until = lock.isActive ? (lock.timeEnforcementEnds?.getTime() || this.now() + 3600_000) + MARGIN_MS : 0;
    if (was !== this.until) this.d.log(this.until ? `${this.d.strict() ? "privado pausado" : "contatos novos pausados"} pelo WhatsApp até ${new Date(this.until).toISOString()}` : "privado liberado pelo WhatsApp");
  }

  /** Ao conectar: não envia nada no privado até saber se há restrição. */
  async recheck(): Promise<void> {
    this.checkedAt = this.now();
    if (!this.until) this.until = Infinity;
    await this.d.check().catch((e) => this.d.log("não deu para consultar a restrição; privado segue em espera", e instanceof Error ? e.message.slice(0, 120) : ""));
  }

  /** true se a mensagem ficou guardada: há restrição, ou outra da mesma conversa ainda na espera. */
  keep(chatId: string, data: () => string): boolean {
    const held = this.d.store.held();
    if (!this.blocked() && !held.some((h) => h.chat_id === chatId)) return false;
    if (held.length < MAX_HELD) this.d.store.hold(chatId, data());
    this.d.log(`mensagem privada guardada (${Math.min(held.length + 1, MAX_HELD)} na espera)`);
    return true;
  }

  /** Uma mensagem por ciclo, para não sair tudo de uma vez quando liberar. */
  async tick(): Promise<void> {
    if (this.busy || !this.d.connected()) return;
    this.busy = true;
    try {
      const now = this.now();
      if (this.locked()) {
        if ((this.until === Infinity || now >= this.until) && now - this.checkedAt >= RECHECK_MS) return await this.recheck();
        if (this.blocked()) return;
      }
      const [first, ...rest] = this.d.store.held();
      if (!first) return;
      this.d.store.dropHeld(first.id); // antes de tratar: melhor perder uma do que responder em laço
      await this.d.replay(first.data, rest.some((h) => h.chat_id === first.chat_id));
    } catch (e) {
      this.d.log("privado: erro ao tratar mensagem guardada", e instanceof Error ? e.message.slice(0, 120) : "");
    } finally {
      this.busy = false;
    }
  }
}
