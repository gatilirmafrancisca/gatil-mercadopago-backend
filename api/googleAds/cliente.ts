// Cliente mínimo da Data Manager API (Google) para conversões offline (gclid).
// É o caminho que o Google exige para integrações novas desde 15/06/2026, no
// lugar do uploadClickConversions da Google Ads API.
// Sem biblioteca: só fetch e node:crypto, hosts fixos e IDs validados. Nada
// aqui loga credenciais, corpos enviados ou corpos de resposta (o Google ecoa
// dados do item nas mensagens de erro): só códigos de erro.
import { createPrivateKey, sign, type KeyObject } from "node:crypto";

const URL_TOKEN = "https://oauth2.googleapis.com/token";
const URL_API = "https://datamanager.googleapis.com/v1";
const ESCOPO = "https://www.googleapis.com/auth/datamanager";
const TEMPO_LIMITE_MS = 8_000;
/** Renova o access token um pouco antes de ele vencer. */
const MARGEM_TOKEN_MS = 60_000;

export interface ConfigGoogleAds {
    contaServicoEmail: string;
    contaServicoChave: KeyObject;
    customerId: string;
    loginCustomerId?: string;
    conversionActionId: string;
}

const soDigitos = (valor: string | undefined) => (valor ?? "").replace(/-/g, "").trim();

/**
 * private_key do JSON da conta de serviço. Aceita quebras de linha reais ou
 * "\n" literal (como vem no JSON) e aspas em volta. Devolve null se não for RSA.
 */
function lerChavePrivada(valor: string | undefined): KeyObject | null {
    const pem = (valor ?? "").trim().replace(/^"|"$/g, "").replace(/\\n/g, "\n");
    if (!pem) return null;
    try {
        const chave = createPrivateKey(pem);
        return chave.asymmetricKeyType === "rsa" ? chave : null;
    } catch {
        return null; // o erro original pode citar a chave: não repassar
    }
}

/**
 * Lê a configuração do ambiente. Devolve null se faltar algo ou se algum valor
 * não tiver o formato esperado.
 */
export function lerConfigGoogleAds(env: NodeJS.ProcessEnv = process.env): ConfigGoogleAds | null {
    const contaServicoEmail = (env.GOOGLE_ADS_SERVICE_ACCOUNT_EMAIL ?? "").trim();
    const customerId = soDigitos(env.GOOGLE_ADS_CUSTOMER_ID);
    const loginCustomerId = soDigitos(env.GOOGLE_ADS_LOGIN_CUSTOMER_ID);
    const conversionActionId = soDigitos(env.GOOGLE_ADS_CONVERSION_ACTION_ID);

    if (!/^[a-z0-9.-]{1,100}@[a-z0-9.-]{1,100}\.iam\.gserviceaccount\.com$/.test(contaServicoEmail)) return null;
    if (!/^\d{10}$/.test(customerId)) return null;
    if (loginCustomerId && !/^\d{10}$/.test(loginCustomerId)) return null;
    if (!/^\d{1,20}$/.test(conversionActionId)) return null;

    const contaServicoChave = lerChavePrivada(env.GOOGLE_ADS_SERVICE_ACCOUNT_KEY);
    if (!contaServicoChave) return null;

    return {
        contaServicoEmail,
        contaServicoChave,
        customerId,
        ...(loginCustomerId ? { loginCustomerId } : {}),
        conversionActionId,
    };
}

/**
 * Falha de um item:
 * - temporario: tentar de novo mais tarde (rede, 5xx, cota, clique recente);
 * - configuracao: credencial, permissão ou ação de conversão errada; não é culpa do item;
 * - permanente: o item nunca vai ser aceito (gclid inválido, expirado...).
 */
export type Falha = { tipo: "temporario" | "configuracao" | "permanente"; codigo: string };
/** Aceito para processamento. O requestId serve para conferir o resultado depois. */
export type ResultadoEnvio = { tipo: "ok"; requestId?: string } | Falha;
/** "processando" também cobre a consulta que falhou: ela não diz nada sobre o envio. */
export type ResultadoConsulta = { tipo: "ok" } | { tipo: "processando" } | Falha;

class ErroGoogleAds extends Error {
    constructor(readonly falha: Falha) {
        super(`Google Ads: ${falha.tipo} (${falha.codigo})`);
        this.name = "ErroGoogleAds";
    }
}

/** Códigos em que o Google pode ter recebido o envio, mesmo sem responder. */
export const SEM_RESPOSTA_DO_GOOGLE = ["TIMEOUT", "REDE"];

async function chamar(url: string, init: RequestInit): Promise<Response> {
    try {
        return await fetch(url, { ...init, signal: AbortSignal.timeout(TEMPO_LIMITE_MS) });
    } catch (err: any) {
        // Nunca repassar o erro original (pode ter a URL e o corpo).
        throw new ErroGoogleAds({ tipo: "temporario", codigo: err?.name === "TimeoutError" ? "TIMEOUT" : "REDE" });
    }
}

const falhaDe = (err: unknown): Falha =>
    err instanceof ErroGoogleAds ? err.falha : { tipo: "temporario", codigo: "FALHA_INESPERADA" };

// ---------------------------------------------------------------- token ----

const cacheToken: { valor: string | null; venceEm: number } = { valor: null, venceEm: 0 };
let pedidoEmAndamento: Promise<string> | null = null;

export function limparCacheTokenGoogleAds() {
    cacheToken.valor = null;
    cacheToken.venceEm = 0;
}

const base64url = (valor: unknown) => Buffer.from(JSON.stringify(valor)).toString("base64url");

function assinarJwt(config: ConfigGoogleAds): string {
    const iat = Math.floor(Date.now() / 1000);
    const conteudo = [
        base64url({ alg: "RS256", typ: "JWT" }),
        base64url({ iss: config.contaServicoEmail, scope: ESCOPO, aud: URL_TOKEN, iat, exp: iat + 3600 }),
    ].join(".");
    return `${conteudo}.${sign("RSA-SHA256", Buffer.from(conteudo), config.contaServicoChave).toString("base64url")}`;
}

async function pedirAccessToken(config: ConfigGoogleAds): Promise<string> {
    let resposta: Response;
    try {
        resposta = await chamar(URL_TOKEN, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
                assertion: assinarJwt(config),
            }),
        });
    } catch {
        // Código próprio: aqui a conversão com certeza não chegou ao Google.
        throw new ErroGoogleAds({ tipo: "temporario", codigo: "OAUTH_SEM_RESPOSTA" });
    }

    if (!resposta.ok) {
        // 400/401 = conta de serviço ou chave errada; 429/5xx = Google fora.
        const temporario = resposta.status === 429 || resposta.status >= 500;
        throw new ErroGoogleAds({ tipo: temporario ? "temporario" : "configuracao", codigo: `OAUTH_${resposta.status}` });
    }

    const corpo = (await resposta.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null;
    if (typeof corpo?.access_token !== "string" || !corpo.access_token) {
        throw new ErroGoogleAds({ tipo: "temporario", codigo: "OAUTH_RESPOSTA_INVALIDA" });
    }
    const segundos = typeof corpo.expires_in === "number" && corpo.expires_in > 0 ? corpo.expires_in : 3600;
    cacheToken.valor = corpo.access_token;
    cacheToken.venceEm = Date.now() + segundos * 1000;
    return corpo.access_token;
}

async function obterAccessToken(config: ConfigGoogleAds): Promise<string> {
    if (cacheToken.valor && Date.now() < cacheToken.venceEm - MARGEM_TOKEN_MS) return cacheToken.valor;
    // Envios em paralelo dividem o mesmo pedido de token.
    pedidoEmAndamento ??= pedirAccessToken(config).finally(() => {
        pedidoEmAndamento = null;
    });
    return pedidoEmAndamento;
}

// ----------------------------------------------------- classificação ----

/** Só letras maiúsculas, dígitos e _: o código nunca carrega dado do item. */
const limparCodigo = (valor: unknown) => String(valor ?? "").replace(/[^A-Z0-9_]/g, "").slice(0, 60);

function classificarHttp(status: number, corpo: any): Falha {
    if (status === 429 || status >= 500) return { tipo: "temporario", codigo: `HTTP_${status}` };

    const detalhes: any[] = Array.isArray(corpo?.error?.details) ? corpo.error.details : [];
    const violacoes: any[] = detalhes.flatMap((d) => (Array.isArray(d?.fieldViolations) ? d.fieldViolations : []));
    const motivo = violacoes[0]?.reason ?? detalhes.find((d) => d?.reason)?.reason ?? corpo?.error?.status;
    const codigo = limparCodigo(motivo) || `HTTP_${status}`;

    // Só o identificador do clique vem de fora. Qualquer outro campo recusado é
    // erro nosso ou de configuração: a doação espera a correção, sem se perder.
    const soDoClique =
        status === 400 && violacoes.length > 0 && violacoes.every((v) => /^events\b.*ad_?identifiers/i.test(String(v?.field)));
    return { tipo: soDoClique ? "permanente" : "configuracao", codigo };
}

// Motivos do requestStatus:retrieve, sem o prefixo PROCESSING_ERROR_REASON_.
const JA_REGISTRADO = new Set(["DUPLICATE_GCLID", "DUPLICATE_TRANSACTION_ID"]);
const PASSA_COM_O_TEMPO = new Set(["TOO_RECENT_CLICK", "DESTINATION_TOO_RECENTLY_CREATED", "INTERNAL_ERROR"]);

// ------------------------------------------------------------ chamadas ----

async function requisitar(config: ConfigGoogleAds, caminho: string, corpo?: unknown): Promise<any> {
    const token = await obterAccessToken(config);
    const resposta = await chamar(`${URL_API}/${caminho}`, {
        method: corpo ? "POST" : "GET",
        headers: { Authorization: `Bearer ${token}`, ...(corpo ? { "Content-Type": "application/json" } : {}) },
        ...(corpo ? { body: JSON.stringify(corpo) } : {}),
    });
    const json = await resposta.json().catch(() => null);
    if (!resposta.ok) {
        if (resposta.status === 401) limparCacheTokenGoogleAds();
        throw new ErroGoogleAds(classificarHttp(resposta.status, json));
    }
    return json;
}

const BRT_MS = 3 * 60 * 60_000;

/** "2026-12-08T14:03:00-03:00" (RFC 3339), no horário de Brasília. */
export function dataHoraGoogleAds(data: Date): string {
    // Brasil sem horário de verão desde 2019.
    return `${new Date(data.getTime() - BRT_MS).toISOString().slice(0, 19)}-03:00`;
}

export interface ConversaoParaEnviar {
    gclid: string;
    /** 0 zera o valor de uma conversão já enviada (estorno). */
    valor: number;
    aprovadoEm: Date;
    /** paymentId do Mercado Pago: o Google não conta duas vezes o mesmo ID. */
    transactionId: string;
}

/**
 * Envia uma conversão. É uma por requisição de propósito: nesta API um item
 * inválido derruba a requisição inteira. Reenviar o mesmo transactionId não
 * duplica: o Google trata como ajuste de valor da conversão existente.
 * Nunca lança erro.
 */
export async function enviarConversao(
    config: ConfigGoogleAds,
    item: ConversaoParaEnviar,
    { somenteValidar }: { somenteValidar: boolean },
): Promise<ResultadoEnvio> {
    try {
        const json = await requisitar(config, "events:ingest", {
            destinations: [
                {
                    operatingAccount: { accountType: "GOOGLE_ADS", accountId: config.customerId },
                    ...(config.loginCustomerId
                        ? { loginAccount: { accountType: "GOOGLE_ADS", accountId: config.loginCustomerId } }
                        : {}),
                    productDestinationId: config.conversionActionId,
                },
            ],
            // Só chega aqui o que teve aceite de marketing no site.
            consent: { adUserData: "CONSENT_GRANTED" },
            events: [
                {
                    adIdentifiers: { gclid: item.gclid },
                    conversionValue: Math.round(item.valor * 100) / 100,
                    currency: "BRL",
                    eventTimestamp: dataHoraGoogleAds(item.aprovadoEm),
                    transactionId: item.transactionId,
                    eventSource: "WEB",
                },
            ],
            validateOnly: somenteValidar,
        });
        return typeof json?.requestId === "string" && json.requestId ? { tipo: "ok", requestId: json.requestId } : { tipo: "ok" };
    } catch (err) {
        return falhaDe(err);
    }
}

/** Resultado de um envio aceito (o Google leva de 30 min a 24 h). Nunca lança erro. */
export async function consultarEnvio(config: ConfigGoogleAds, requestId: string): Promise<ResultadoConsulta> {
    let json: any;
    try {
        json = await requisitar(config, `requestStatus:retrieve?requestId=${encodeURIComponent(requestId)}`);
    } catch (err) {
        console.warn("[google ads] falha ao consultar um envio", { codigo: falhaDe(err).codigo });
        return { tipo: "processando" };
    }

    const destino = json?.requestStatusPerDestination?.[0];
    if (destino?.requestStatus === "SUCCESS") return { tipo: "ok" };
    if (destino?.requestStatus !== "FAILED" && destino?.requestStatus !== "PARTIAL_SUCCESS") return { tipo: "processando" };

    // errorInfo traz uma lista de { recordCount, reason }; aqui há um registro só.
    const erros = Object.values(destino.errorInfo ?? {}).flat() as { reason?: unknown }[];
    const motivo = String(erros.find((e) => e?.reason)?.reason ?? "").replace(/^PROCESSING_ERROR_(REASON_)?/, "");
    const codigo = limparCodigo(motivo);
    if (JA_REGISTRADO.has(codigo)) return { tipo: "ok" };
    if (!codigo || PASSA_COM_O_TEMPO.has(codigo)) return { tipo: "temporario", codigo: codigo || "SEM_MOTIVO" };
    return { tipo: "permanente", codigo };
}
