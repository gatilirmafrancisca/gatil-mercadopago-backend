// Cliente mínimo da API REST do Google Ads para conversões offline (gclid).
// Sem biblioteca: só fetch nativo, hosts fixos e IDs validados antes de montar
// a URL. Nada aqui loga tokens, corpos enviados ou corpos de resposta (o
// Google ecoa o gclid nas mensagens de erro): só códigos de erro.

const HOST_OAUTH = "https://oauth2.googleapis.com/token";
const HOST_API = "https://googleads.googleapis.com";
const TEMPO_LIMITE_MS = 8_000;
/** Renova o access token um pouco antes de ele vencer. */
const MARGEM_TOKEN_MS = 60_000;

export interface ConfigGoogleAds {
    versao: string;
    developerToken: string;
    clientId: string;
    clientSecret: string;
    refreshToken: string;
    customerId: string;
    loginCustomerId?: string;
    conversionActionId: string;
}

const SO_DIGITOS = (valor: string | undefined) => (valor ?? "").replace(/-/g, "").trim();
const SEGREDO_VALIDO = (valor: string | undefined): valor is string =>
    typeof valor === "string" && valor.length > 0 && valor.length <= 512 && !/\s/.test(valor);

/**
 * Lê a configuração do ambiente. Devolve null se faltar algo ou se algum ID
 * não tiver o formato esperado: os IDs e a versão entram na URL da API.
 */
export function lerConfigGoogleAds(env: NodeJS.ProcessEnv = process.env): ConfigGoogleAds | null {
    const versao = (env.GOOGLE_ADS_API_VERSION ?? "").trim();
    const customerId = SO_DIGITOS(env.GOOGLE_ADS_CUSTOMER_ID);
    const loginCustomerId = SO_DIGITOS(env.GOOGLE_ADS_LOGIN_CUSTOMER_ID);
    const conversionActionId = SO_DIGITOS(env.GOOGLE_ADS_CONVERSION_ACTION_ID);

    if (!/^v\d{1,3}$/.test(versao)) return null;
    if (!/^\d{10}$/.test(customerId)) return null;
    if (loginCustomerId && !/^\d{10}$/.test(loginCustomerId)) return null;
    if (!/^\d{1,20}$/.test(conversionActionId)) return null;

    const { GOOGLE_ADS_DEVELOPER_TOKEN, GOOGLE_ADS_CLIENT_ID, GOOGLE_ADS_CLIENT_SECRET, GOOGLE_ADS_REFRESH_TOKEN } = env;
    if (
        !SEGREDO_VALIDO(GOOGLE_ADS_DEVELOPER_TOKEN) ||
        !SEGREDO_VALIDO(GOOGLE_ADS_CLIENT_ID) ||
        !SEGREDO_VALIDO(GOOGLE_ADS_CLIENT_SECRET) ||
        !SEGREDO_VALIDO(GOOGLE_ADS_REFRESH_TOKEN)
    ) {
        return null;
    }

    return {
        versao,
        developerToken: GOOGLE_ADS_DEVELOPER_TOKEN,
        clientId: GOOGLE_ADS_CLIENT_ID,
        clientSecret: GOOGLE_ADS_CLIENT_SECRET,
        refreshToken: GOOGLE_ADS_REFRESH_TOKEN,
        customerId,
        ...(loginCustomerId ? { loginCustomerId } : {}),
        conversionActionId,
    };
}

/**
 * Como tratar o resultado de um item:
 * - ok: aceito (ou já existia no Google: o orderId deduplica);
 * - temporario: tentar de novo mais tarde (rede, 5xx, cota, processamento);
 * - configuracao: credencial ou permissão errada; não é culpa do item;
 * - permanente: o item nunca vai ser aceito (gclid inválido, expirado...).
 */
export type Resultado =
    | { tipo: "ok" }
    | { tipo: "temporario" | "configuracao" | "permanente"; codigo: string };

/** Erro que afeta a chamada inteira (não um item). */
export class ErroGoogleAds extends Error {
    constructor(readonly tipo: "temporario" | "configuracao", readonly codigo: string) {
        super(`Google Ads: ${tipo} (${codigo})`);
        this.name = "ErroGoogleAds";
    }
}

// ---------------------------------------------------------------- token ----

const cacheToken: { valor: string | null; venceEm: number } = { valor: null, venceEm: 0 };

/** Só para os testes. */
export function limparCacheTokenGoogleAds() {
    cacheToken.valor = null;
    cacheToken.venceEm = 0;
}

async function chamar(url: string, init: RequestInit): Promise<Response> {
    try {
        return await fetch(url, { ...init, signal: AbortSignal.timeout(TEMPO_LIMITE_MS) });
    } catch (err: any) {
        // Timeout ou rede: nunca repassar o erro original (pode ter a URL e o corpo).
        throw new ErroGoogleAds("temporario", err?.name === "TimeoutError" ? "TIMEOUT" : "REDE");
    }
}

async function obterAccessToken(config: ConfigGoogleAds): Promise<string> {
    if (cacheToken.valor && Date.now() < cacheToken.venceEm - MARGEM_TOKEN_MS) return cacheToken.valor;

    const resposta = await chamar(HOST_OAUTH, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
            grant_type: "refresh_token",
            client_id: config.clientId,
            client_secret: config.clientSecret,
            refresh_token: config.refreshToken,
        }),
    });

    if (!resposta.ok) {
        // 400/401 = refresh token ou cliente OAuth errado; 5xx = Google fora.
        throw new ErroGoogleAds(resposta.status >= 500 ? "temporario" : "configuracao", `OAUTH_${resposta.status}`);
    }

    const corpo = (await resposta.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null;
    if (typeof corpo?.access_token !== "string" || !corpo.access_token) {
        throw new ErroGoogleAds("temporario", "OAUTH_RESPOSTA_INVALIDA");
    }
    const segundos = typeof corpo.expires_in === "number" && corpo.expires_in > 0 ? corpo.expires_in : 3600;
    cacheToken.valor = corpo.access_token;
    cacheToken.venceEm = Date.now() + segundos * 1000;
    return corpo.access_token;
}

// ----------------------------------------------------- classificação ----

// Códigos que significam "já está lá": reenvio do mesmo orderId/retratação.
const JA_FEITO = new Set([
    "CLICK_CONVERSION_ALREADY_EXISTS",
    "DUPLICATE_CLICK_CONVERSION_IN_REQUEST",
    "CONVERSION_ALREADY_RETRACTED",
]);
// Códigos que passam sozinhos com o tempo.
const TEMPORARIOS = new Set([
    "TOO_RECENT_CONVERSION_ACTION",
    "TOO_RECENT_CONVERSION",
    "CONVERSION_NOT_FOUND", // a conversão ainda está sendo processada antes da retratação
    "INTERNAL_ERROR",
    "TRANSIENT_ERROR",
    "RESOURCE_EXHAUSTED",
    "RESOURCE_TEMPORARILY_EXHAUSTED",
]);
// Famílias de erro que dizem respeito à conta/credencial, não ao item.
const FAMILIAS_CONFIGURACAO = new Set(["authenticationError", "authorizationError", "headerError", "requestError"]);
const FAMILIAS_TEMPORARIAS = new Set(["quotaError", "internalError"]);

interface ErroGoogle {
    errorCode?: Record<string, unknown>;
    location?: { fieldPathElements?: { fieldName?: string; index?: number }[] };
}

/** Só letras maiúsculas, dígitos e _: o código nunca carrega dado do item. */
const limparCodigo = (valor: unknown) => String(valor ?? "").replace(/[^A-Z0-9_]/g, "").slice(0, 80) || "DESCONHECIDO";

function classificarErro(erro: ErroGoogle): Resultado {
    const [familia, valor] = Object.entries(erro.errorCode ?? {})[0] ?? [];
    const codigo = limparCodigo(valor);
    if (JA_FEITO.has(codigo)) return { tipo: "ok" };
    if (TEMPORARIOS.has(codigo) || (familia && FAMILIAS_TEMPORARIAS.has(familia))) return { tipo: "temporario", codigo };
    if (familia && FAMILIAS_CONFIGURACAO.has(familia)) return { tipo: "configuracao", codigo };
    return { tipo: "permanente", codigo };
}

function errosDoCorpo(corpo: any): ErroGoogle[] {
    const detalhes = corpo?.details ?? corpo?.error?.details;
    if (!Array.isArray(detalhes)) return [];
    return detalhes.flatMap((d: any) => (Array.isArray(d?.errors) ? d.errors : []));
}

/** Índice do item que falhou, pelo caminho do campo (conversions[i] / conversionAdjustments[i]). */
function indiceDoErro(erro: ErroGoogle, campo: string): number | null {
    const elemento = erro.location?.fieldPathElements?.find((e) => e.fieldName === campo);
    return typeof elemento?.index === "number" ? elemento.index : null;
}

async function enviar(
    config: ConfigGoogleAds,
    metodo: "uploadClickConversions" | "uploadConversionAdjustments",
    campoResposta: "conversions" | "conversion_adjustments",
    corpo: Record<string, unknown>,
    total: number,
): Promise<Resultado[]> {
    const token = await obterAccessToken(config);
    const resposta = await chamar(`${HOST_API}/${config.versao}/customers/${config.customerId}:${metodo}`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
            "developer-token": config.developerToken,
            ...(config.loginCustomerId ? { "login-customer-id": config.loginCustomerId } : {}),
        },
        body: JSON.stringify(corpo),
    });

    const json = await resposta.json().catch(() => null);

    if (!resposta.ok) {
        if (resposta.status === 401) cacheToken.valor = null;
        const primeiro = errosDoCorpo(json)[0];
        const classificado = primeiro ? classificarErro(primeiro) : null;
        if (resposta.status === 429 || resposta.status >= 500) throw new ErroGoogleAds("temporario", `HTTP_${resposta.status}`);
        // 400/401/403 da chamada inteira (credencial, permissão, ação de conversão
        // inexistente): problema de configuração, não dos itens.
        throw new ErroGoogleAds("configuracao", classificado && classificado.tipo !== "ok" ? classificado.codigo : `HTTP_${resposta.status}`);
    }

    // partialFailure: a chamada passa, e cada item com erro aparece com o índice.
    const resultados: Resultado[] = Array.from({ length: total }, () => ({ tipo: "ok" }) as Resultado);
    const campoCamel = campoResposta === "conversions" ? "conversions" : "conversionAdjustments";
    for (const erro of errosDoCorpo(json?.partialFailureError)) {
        const indice = indiceDoErro(erro, campoCamel) ?? indiceDoErro(erro, campoResposta);
        if (indice === null || indice < 0 || indice >= total) continue;
        resultados[indice] = classificarErro(erro);
    }
    return resultados;
}

// ------------------------------------------------------------ chamadas ----

const BRT_MS = 3 * 60 * 60_000;

/** "2026-12-08 14:03:00-03:00": formato exigido pelo Google Ads, no horário de Brasília. */
export function dataHoraGoogleAds(data: Date): string {
    const brt = new Date(data.getTime() - BRT_MS).toISOString(); // Brasil sem horário de verão desde 2019
    return `${brt.slice(0, 10)} ${brt.slice(11, 19)}-03:00`;
}

export interface ConversaoParaEnviar {
    gclid: string;
    valor: number;
    aprovadoEm: Date;
    /** paymentId do Mercado Pago: o Google descarta o mesmo orderId repetido. */
    orderId: string;
}

const acaoDeConversao = (config: ConfigGoogleAds) =>
    `customers/${config.customerId}/conversionActions/${config.conversionActionId}`;

export function enviarConversoes(
    config: ConfigGoogleAds,
    itens: ConversaoParaEnviar[],
    { somenteValidar }: { somenteValidar: boolean },
): Promise<Resultado[]> {
    return enviar(
        config,
        "uploadClickConversions",
        "conversions",
        {
            conversions: itens.map((item) => ({
                gclid: item.gclid,
                conversionAction: acaoDeConversao(config),
                conversionDateTime: dataHoraGoogleAds(item.aprovadoEm),
                conversionValue: Math.round(item.valor * 100) / 100,
                currencyCode: "BRL",
                orderId: item.orderId,
                // Só chega aqui o que teve aceite de marketing no site.
                consent: { adUserData: "GRANTED" },
            })),
            partialFailure: true,
            validateOnly: somenteValidar,
        },
        itens.length,
    );
}

export function retratarConversoes(
    config: ConfigGoogleAds,
    itens: { orderId: string }[],
    { somenteValidar }: { somenteValidar: boolean },
): Promise<Resultado[]> {
    const agora = dataHoraGoogleAds(new Date());
    return enviar(
        config,
        "uploadConversionAdjustments",
        "conversion_adjustments",
        {
            conversionAdjustments: itens.map((item) => ({
                conversionAction: acaoDeConversao(config),
                adjustmentType: "RETRACTION",
                adjustmentDateTime: agora,
                orderId: item.orderId,
            })),
            partialFailure: true,
            validateOnly: somenteValidar,
        },
        itens.length,
    );
}
