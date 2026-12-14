// O Google Ads (OAuth + API REST) é interceptado no fetch: os testes nunca
// falam com o Google. Guarda cada chamada e responde conforme a fila de
// respostas programada pelo cenário (vazia = tudo aceito).

export const GOOGLE_ADS_TESTE = {
    developerToken: "dev-token-falso-teste",
    clientId: "client-id-falso.apps.googleusercontent.com",
    clientSecret: "client-secret-falso-teste",
    refreshToken: "1//refresh-token-falso-teste",
    accessToken: "ya29.access-token-falso-teste",
    customerId: "123-456-7890",
    conversionActionId: "987654321",
};

export type RespostaGoogleAds =
    | { tipo: "ok" }
    | { tipo: "http"; status: number }
    | { tipo: "parcial"; familia: string; codigo: string }
    | { tipo: "timeout" };

export interface ChamadaGoogleAds {
    metodo: "uploadClickConversions" | "uploadConversionAdjustments";
    url: string;
    headers: Record<string, string>;
    corpo: any;
}

const chamadas: ChamadaGoogleAds[] = [];
const respostas: RespostaGoogleAds[] = [];
let pedidosDeToken = 0;
let validadeTokenSegundos = 3600;

export const getChamadasGoogleAds = () => chamadas;
export const getPedidosDeTokenGoogleAds = () => pedidosDeToken;
export function programarRespostasGoogleAds(...novas: RespostaGoogleAds[]) {
    respostas.push(...novas);
}
export function definirValidadeTokenGoogleAds(segundos: number) {
    validadeTokenSegundos = segundos;
}

const json = (corpo: unknown, status = 200) =>
    new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json" } });

/** Chamado no Before, depois de resetarPainelFake (embrulha o fetch dele). */
export function resetarGoogleAdsFake() {
    chamadas.length = 0;
    respostas.length = 0;
    pedidosDeToken = 0;
    validadeTokenSegundos = 3600;

    const fetchAnterior = globalThis.fetch;
    globalThis.fetch = (async (entrada: any, init?: any) => {
        const url = String(entrada instanceof Request ? entrada.url : entrada);

        if (url.startsWith("https://oauth2.googleapis.com/")) {
            pedidosDeToken++;
            const corpo = new URLSearchParams(String(init?.body ?? ""));
            const valido =
                corpo.get("grant_type") === "refresh_token" &&
                corpo.get("refresh_token") === GOOGLE_ADS_TESTE.refreshToken &&
                corpo.get("client_secret") === GOOGLE_ADS_TESTE.clientSecret;
            return valido
                ? json({ access_token: GOOGLE_ADS_TESTE.accessToken, expires_in: validadeTokenSegundos, token_type: "Bearer" })
                : json({ error: "invalid_grant" }, 400);
        }

        if (url.startsWith("https://googleads.googleapis.com/")) {
            const metodo = url.endsWith(":uploadConversionAdjustments") ? "uploadConversionAdjustments" : "uploadClickConversions";
            const corpo = JSON.parse(String(init?.body ?? "{}"));
            chamadas.push({ metodo, url, headers: { ...(init?.headers ?? {}) }, corpo });

            const resposta = respostas.shift() ?? { tipo: "ok" };
            if (resposta.tipo === "timeout") {
                const erro = new Error("The operation was aborted due to timeout");
                erro.name = "TimeoutError";
                throw erro;
            }
            if (resposta.tipo === "http") {
                return json({ error: { code: resposta.status, message: "erro simulado com gclid " + JSON.stringify(corpo).slice(0, 80) } }, resposta.status);
            }
            const campo = metodo === "uploadClickConversions" ? "conversions" : "conversionAdjustments";
            const itens: any[] = corpo[campo] ?? [];
            if (resposta.tipo === "parcial") {
                return json({
                    partialFailureError: {
                        code: 3,
                        // O Google ecoa o dado do item na mensagem: o código não pode logar isto.
                        message: `falha no item ${itens[0]?.gclid ?? ""}`,
                        details: [
                            {
                                "@type": "type.googleapis.com/google.ads.googleads.v21.errors.GoogleAdsFailure",
                                errors: [
                                    {
                                        errorCode: { [resposta.familia]: resposta.codigo },
                                        message: `gclid ${itens[0]?.gclid ?? ""} recusado`,
                                        location: { fieldPathElements: [{ fieldName: campo, index: 0 }] },
                                    },
                                ],
                            },
                        ],
                    },
                    results: itens.slice(1).map(() => ({})),
                });
            }
            return json({ results: itens.map(() => ({})) });
        }

        return fetchAnterior(entrada, init);
    }) as typeof fetch;
}
