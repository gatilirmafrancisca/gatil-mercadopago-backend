// O Google (OAuth + Data Manager API) é interceptado no fetch: os testes nunca
// falam com o Google. Guarda cada chamada e responde conforme as filas
// programadas pelo cenário (vazias = tudo aceito e processado com sucesso).
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
});

export const GOOGLE_ADS_TESTE = {
    contaServicoEmail: "conversoes-teste@projeto-falso.iam.gserviceaccount.com",
    /** Gerada a cada execução: não existe no Google. */
    contaServicoChave: privateKey,
    accessToken: "ya29.access-token-falso-teste",
    customerId: "123-456-7890",
    conversionActionId: "987654321",
};

export type RespostaGoogleAds =
    | { tipo: "ok" }
    | { tipo: "http"; status: number }
    | { tipo: "recusa"; campo: string; motivo: string }
    | { tipo: "timeout" };

export interface ChamadaGoogleAds {
    url: string;
    headers: Record<string, string>;
    corpo: any;
}

const envios: ChamadaGoogleAds[] = [];
const consultas: string[] = [];
const assinaturas: string[] = [];
const respostas: RespostaGoogleAds[] = [];
const processamentos: string[] = [];
let pedidosDeToken = 0;
let validadeTokenSegundos = 3600;

export const getEnviosGoogleAds = () => envios;
export const getConsultasGoogleAds = () => consultas;
export const getAssinaturasGoogleAds = () => assinaturas;
export const getPedidosDeTokenGoogleAds = () => pedidosDeToken;
export function programarRespostasGoogleAds(...novas: RespostaGoogleAds[]) {
    respostas.push(...novas);
}
/** "SUCCESS", "PROCESSING", "erro 500" ou um motivo de recusa (ex.: INVALID_GCLID). */
export function programarProcessamentosGoogleAds(...novos: string[]) {
    processamentos.push(...novos);
}
export function definirValidadeTokenGoogleAds(segundos: number) {
    validadeTokenSegundos = segundos;
}

const json = (corpo: unknown, status = 200) =>
    new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json" } });

function jwtValido(jwt: string): boolean {
    const [cabecalho = "", dados = "", assinatura = ""] = jwt.split(".");
    if (!verify("RSA-SHA256", Buffer.from(`${cabecalho}.${dados}`), createPublicKey(publicKey), Buffer.from(assinatura, "base64url"))) {
        return false;
    }
    const ler = (parte: string) => JSON.parse(Buffer.from(parte, "base64url").toString());
    const c = ler(dados);
    const agora = Date.now() / 1000;
    return (
        ler(cabecalho).alg === "RS256" &&
        c.iss === GOOGLE_ADS_TESTE.contaServicoEmail &&
        c.scope === "https://www.googleapis.com/auth/datamanager" &&
        c.aud === "https://oauth2.googleapis.com/token" &&
        c.iat <= agora + 1 &&
        c.exp > agora &&
        c.exp - c.iat <= 3600
    );
}

/** Chamado no Before, depois de resetarPainelFake (embrulha o fetch dele). */
export function resetarGoogleAdsFake() {
    for (const lista of [envios, consultas, assinaturas, respostas, processamentos]) lista.length = 0;
    pedidosDeToken = 0;
    validadeTokenSegundos = 3600;

    const fetchAnterior = globalThis.fetch;
    globalThis.fetch = (async (entrada: any, init?: any) => {
        const url = String(entrada instanceof Request ? entrada.url : entrada);

        if (url.startsWith("https://oauth2.googleapis.com/")) {
            pedidosDeToken++;
            const corpo = new URLSearchParams(String(init?.body ?? ""));
            const jwt = corpo.get("assertion") ?? "";
            assinaturas.push(jwt);
            return corpo.get("grant_type") === "urn:ietf:params:oauth:grant-type:jwt-bearer" && jwtValido(jwt)
                ? json({ access_token: GOOGLE_ADS_TESTE.accessToken, expires_in: validadeTokenSegundos, token_type: "Bearer" })
                : json({ error: "invalid_grant" }, 400);
        }

        if (url === "https://datamanager.googleapis.com/v1/events:ingest") {
            const corpo = JSON.parse(String(init?.body ?? "{}"));
            envios.push({ url, headers: { ...(init?.headers ?? {}) }, corpo });
            // O Google ecoa o dado do item na mensagem: o código não pode logar isto.
            const eco = `evento recusado: gclid ${corpo.events?.[0]?.adIdentifiers?.gclid}`;

            const resposta = respostas.shift() ?? { tipo: "ok" };
            if (resposta.tipo === "timeout") {
                const erro = new Error("The operation was aborted due to timeout");
                erro.name = "TimeoutError";
                throw erro;
            }
            if (resposta.tipo === "http") return json({ error: { code: resposta.status, message: eco } }, resposta.status);
            if (resposta.tipo === "recusa") {
                return json(
                    {
                        error: {
                            code: 400,
                            status: "INVALID_ARGUMENT",
                            message: eco,
                            details: [
                                { "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "INVALID_ARGUMENT" },
                                {
                                    "@type": "type.googleapis.com/google.rpc.BadRequest",
                                    fieldViolations: [{ field: resposta.campo, description: eco, reason: resposta.motivo }],
                                },
                            ],
                        },
                    },
                    400,
                );
            }
            return json({ requestId: `requisicao/${envios.length}` });
        }

        if (url.startsWith("https://datamanager.googleapis.com/v1/requestStatus:retrieve?")) {
            consultas.push(new URL(url).searchParams.get("requestId") ?? "");
            const processamento = processamentos.shift() ?? "SUCCESS";
            const http = /^erro (\d{3})$/.exec(processamento);
            if (http) return json({ error: { code: Number(http[1]) } }, Number(http[1]));
            const ok = processamento === "SUCCESS" || processamento === "PROCESSING";
            return json({
                requestStatusPerDestination: [
                    ok
                        ? { requestStatus: processamento }
                        : {
                              requestStatus: "FAILED",
                              errorInfo: { errorCounts: [{ recordCount: "1", reason: `PROCESSING_ERROR_REASON_${processamento}` }] },
                          },
                ],
            });
        }

        // API antiga (bloqueada para integrações novas) ou rota desconhecida.
        if (/^https:\/\/(googleads|datamanager)\.googleapis\.com/.test(url)) throw new Error("rota do Google não esperada nos testes");

        return fetchAnterior(entrada, init);
    }) as typeof fetch;
}
