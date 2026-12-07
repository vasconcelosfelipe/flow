/**
 * Cliente da Pluggy, somente leitura: o único POST é o login (`/auth`), todo o
 * resto é GET. As chaves existem só no ambiente do serviço `sincronizador` —
 * este arquivo não é importado pelo app web.
 */

const API = "https://api.pluggy.ai";

export type ItemPluggy = {
  id: string;
  status?: string;
  lastUpdatedAt?: string | null;
  consentExpiresAt?: string | null;
  error?: { code?: string } | null;
};

export type ContaPluggy = {
  id: string;
  itemId: string;
  type: "BANK" | "CREDIT";
  subtype: string;
  name: string;
  marketingName?: string | null;
  currencyCode?: string;
  balance: number;
  creditData?: { balanceDueDate?: string | null } | null;
};

export type TransacaoPluggy = {
  id: string;
  date: string;
  description: string;
  descriptionRaw?: string | null;
  currencyCode?: string;
  amount: number;
  amountInAccountCurrency?: number | null;
  status?: "POSTED" | "PENDING";
  category?: string | null;
  creditCardMetadata?: {
    billId?: string | null;
    billForecastDate?: string | null;
    installmentNumber?: number | null;
    totalInstallments?: number | null;
  } | null;
};

export type FaturaPluggy = {
  id: string;
  dueDate: string;
  billClosingDate?: string | null;
  totalAmount: number;
};

export type ClientePluggy = {
  item(itemId: string): Promise<ItemPluggy>;
  contas(itemId: string): Promise<ContaPluggy[]>;
  transacoes(contaId: string, desde: string): Promise<TransacaoPluggy[]>;
  faturas(contaId: string): Promise<FaturaPluggy[]>;
};

export async function criarClientePluggy(clientId: string, clientSecret: string): Promise<ClientePluggy> {
  async function chamar<T>(caminho: string, init: RequestInit): Promise<T> {
    const resposta = await fetch(API + caminho, { ...init, signal: AbortSignal.timeout(60_000) });
    // A mensagem de erro leva só o caminho e o status: nunca chave, id ou corpo.
    if (!resposta.ok) throw new Error(`Pluggy respondeu ${resposta.status} em ${caminho.split("?")[0].replace(/\/[0-9a-f-]{20,}/gi, "/…")}`);
    return (await resposta.json()) as T;
  }

  const { apiKey } = await chamar<{ apiKey: string }>("/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ clientId, clientSecret }),
  });
  const obter = <T>(caminho: string) =>
    chamar<T>(caminho, { method: "GET", headers: { Accept: "application/json", "X-API-KEY": apiKey } });
  const q = encodeURIComponent;

  return {
    item: (itemId) => obter<ItemPluggy>(`/items/${q(itemId)}`),
    contas: async (itemId) => (await obter<{ results: ContaPluggy[] }>(`/accounts?itemId=${q(itemId)}`)).results,
    faturas: async (contaId) => (await obter<{ results: FaturaPluggy[] }>(`/bills?accountId=${q(contaId)}`)).results,
    async transacoes(contaId, desde) {
      const todas: TransacaoPluggy[] = [];
      const base = new URLSearchParams({ accountId: contaId, dateFrom: desde });
      let parametros = base;
      for (let pagina = 0; pagina < 100; pagina++) {
        const r = await obter<{ results: TransacaoPluggy[]; next?: string | null }>(`/v2/transactions?${parametros}`);
        todas.push(...r.results);
        if (!r.next) return todas;
        const cursor = r.next.includes("after=") ? new URLSearchParams(r.next.split("?").pop()).get("after")! : r.next;
        parametros = new URLSearchParams(base);
        parametros.set("after", cursor);
      }
      // Lista cortada faria o resto parecer "removido pelo banco".
      throw new Error("Pluggy devolveu páginas demais de transações");
    },
  };
}
