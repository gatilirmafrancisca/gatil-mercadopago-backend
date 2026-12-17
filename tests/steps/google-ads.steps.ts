import { After, Given, Then, When } from "@cucumber/cucumber";
import assert from "node:assert/strict";
import request from "supertest";
import { app } from "../../api/app.js";
import ConversaoDoacao from "../../api/models/ConversaoDoacao.js";
import { getPagamentoFake, registrarPagamentoFakeNaAPI } from "../support/mercadoPagoFake.js";
import {
    GOOGLE_ADS_TESTE,
    definirValidadeTokenGoogleAds,
    getAssinaturasGoogleAds,
    getConsultasGoogleAds,
    getEnviosGoogleAds,
    getPedidosDeTokenGoogleAds,
    programarProcessamentosGoogleAds,
    programarRespostasGoogleAds,
    type RespostaGoogleAds,
} from "../support/googleAdsFake.js";

const CAMINHO_CRON = "/api/conversoes/google-ads/processar";
const SEGREDO_CRON = "segredo-cron-google-ads-teste";

// ---------------------------------------------------------- logs ----

const METODOS_LOG = ["log", "info", "warn", "error", "debug"] as const;
type Metodo = (typeof METODOS_LOG)[number];
let logsCapturados: string[] = [];
let consoleOriginal: Partial<Record<Metodo, (...args: unknown[]) => void>> | null = null;

function texto(valor: unknown): string {
    if (typeof valor === "string") return valor;
    if (valor instanceof Error) return `${valor.name}: ${valor.message} ${valor.stack ?? ""}`;
    try {
        return JSON.stringify(valor);
    } catch {
        return String(valor);
    }
}

function capturarLogs() {
    if (consoleOriginal) return;
    logsCapturados = [];
    consoleOriginal = {};
    for (const metodo of METODOS_LOG) {
        consoleOriginal[metodo] = console[metodo];
        console[metodo] = (...args: unknown[]) => {
            logsCapturados.push(args.map(texto).join(" "));
        };
    }
}

After(function () {
    if (!consoleOriginal) return;
    for (const metodo of METODOS_LOG) console[metodo] = consoleOriginal[metodo]!;
    consoleOriginal = null;
});

// -------------------------------------------------------- utilitários ----

/** O webhook responde antes de terminar: as verificações esperam um pouco. */
async function aguardar(verificacao: () => Promise<void> | void, tentativas = 40) {
    let ultimoErro: unknown;
    for (let i = 0; i < tentativas; i++) {
        try {
            await verificacao();
            return;
        } catch (err) {
            ultimoErro = err;
            await new Promise((r) => setTimeout(r, 50));
        }
    }
    throw ultimoErro;
}

async function conversao(paymentId: string) {
    const doc = await ConversaoDoacao.findOne({ paymentId }).lean();
    assert.ok(doc, `faltou a conversão do pagamento ${paymentId}`);
    return doc;
}

const eventosEnviados = (paymentId: string) =>
    getEnviosGoogleAds()
        .filter((c) => !c.corpo.validateOnly)
        .flatMap((c) => c.corpo.events as any[])
        .filter((e) => e.transactionId === paymentId);
const conversoesEnviadas = (paymentId: string) => eventosEnviados(paymentId).filter((e) => e.conversionValue > 0);
const valoresZerados = (paymentId: string) => eventosEnviados(paymentId).filter((e) => e.conversionValue === 0);

function lerResposta(descricao: string): RespostaGoogleAds {
    if (descricao === "ok") return { tipo: "ok" };
    if (descricao === "timeout") return { tipo: "timeout" };
    const http = /^erro (\d{3})$/.exec(descricao);
    if (http) return { tipo: "http", status: Number(http[1]) };
    const recusa = /^recusa (\S+) (\w+)$/.exec(descricao);
    if (recusa) return { tipo: "recusa", campo: recusa[1]!, motivo: recusa[2]! };
    throw new Error(`resposta do Google Ads desconhecida: ${descricao}`);
}

// --------------------------------------------------------------- Dado ----

function ligar(extra: Record<string, string> = {}) {
    Object.assign(process.env, {
        GOOGLE_ADS_ATIVO: "true",
        GOOGLE_ADS_SERVICE_ACCOUNT_EMAIL: GOOGLE_ADS_TESTE.contaServicoEmail,
        GOOGLE_ADS_SERVICE_ACCOUNT_KEY: GOOGLE_ADS_TESTE.contaServicoChave,
        GOOGLE_ADS_CUSTOMER_ID: GOOGLE_ADS_TESTE.customerId,
        GOOGLE_ADS_CONVERSION_ACTION_ID: GOOGLE_ADS_TESTE.conversionActionId,
        ...extra,
    });
    process.env.CRON_SECRET = SEGREDO_CRON;
    capturarLogs();
}

Given("que a integração com o Google Ads está ligada", function () {
    ligar();
});

Given("que a integração com o Google Ads está ligada só para validar", function () {
    ligar({ GOOGLE_ADS_SOMENTE_VALIDAR: "true" });
});

Given("que a integração com o Google Ads está desligada", function () {
    ligar({ GOOGLE_ADS_ATIVO: "false" });
});

Given("que a integração com o Google Ads está ligada com o ID de cliente {string}", function (customerId: string) {
    ligar({ GOOGLE_ADS_CUSTOMER_ID: customerId });
});

Given("que a integração com o Google Ads está ligada com a chave privada {string}", function (formato: string) {
    const chave = GOOGLE_ADS_TESTE.contaServicoChave;
    const chaves: Record<string, string> = {
        "como no JSON": JSON.stringify(chave),
        "cortada": chave.slice(0, 200),
    };
    assert.ok(chaves[formato], `formato desconhecido: ${formato}`);
    ligar({ GOOGLE_ADS_SERVICE_ACCOUNT_KEY: chaves[formato] });
});

Given(
    "que existe uma doação aprovada {string} de {float}, aprovada em {string}, com metadata {}",
    function (paymentId: string, valor: number, aprovadaEm: string, metadata: string) {
        // Sem Pixel/GA4 configurados: só o Google Ads é exercitado aqui.
        delete process.env.META_PIXEL_ID;
        delete process.env.META_CAPI_ACCESS_TOKEN;
        delete process.env.GA4_MEASUREMENT_ID;
        delete process.env.GA4_API_SECRET;
        const rastreioId = `0000${paymentId}-1111-4222-8333-444455556666`.slice(-36);
        registrarPagamentoFakeNaAPI({
            id: paymentId,
            status: "approved",
            transaction_amount: valor,
            transaction_details: { net_received_amount: valor },
            date_created: aprovadaEm,
            date_approved: aprovadaEm,
            external_reference: rastreioId,
            payer: { email: "pessoa@email.com" },
            metadata: { tipo: "DOACAO", rastreio_id: rastreioId, valor_esperado: valor, ...JSON.parse(metadata) },
        });
    }
);

Given("o valor mínimo do Google Ads é {float}", function (valor: number) {
    process.env.GOOGLE_ADS_VALOR_MINIMO = String(valor);
});

Given("o Google Ads vai responder {string}", function (descricao: string) {
    programarRespostasGoogleAds(lerResposta(descricao));
});

Given("o Google Ads vai responder {string} nas próximas {int} chamadas", function (descricao: string, vezes: number) {
    programarRespostasGoogleAds(...Array.from({ length: vezes }, () => lerResposta(descricao)));
});

Given("o Google Ads vai processar o próximo envio como {string}", function (resultado: string) {
    programarProcessamentosGoogleAds(resultado);
});

Given("o Google Ads já teve tempo de processar os envios", async function () {
    await ConversaoDoacao.updateMany({ "googleAds.confirmacao": "AGUARDANDO" }, { $set: { "googleAds.conferirEm": new Date(0) } });
});

Given("a doação {string} foi enviada ao Google Ads há {int} horas", async function (paymentId: string, horas: number) {
    const r = await ConversaoDoacao.updateOne(
        { paymentId },
        { $set: { "googleAds.enviadoEm": new Date(Date.now() - horas * 60 * 60_000), "googleAds.conferirEm": new Date(0) } }
    );
    assert.equal(r.matchedCount, 1);
});

Given("o gclid da doação {string} já foi apagado", async function (paymentId: string) {
    await ConversaoDoacao.updateOne({ paymentId }, { $unset: { gclid: 1 } });
});

Given("o token de acesso do Google Ads vale só {int} segundos", function (segundos: number) {
    definirValidadeTokenGoogleAds(segundos);
});

Given("a doação {string} com gclid foi registrada há {int} dias com status {string} no Google Ads", async function (paymentId: string, dias: number, status: string) {
    const criadoEm = new Date(Date.now() - dias * 24 * 60 * 60_000);
    // Direto na coleção: o timestamps do Mongoose sobrescreveria o createdAt.
    await ConversaoDoacao.collection.insertOne({
        paymentId,
        rastreioId: `rastreio-${paymentId}`,
        valor: 50,
        enviadoMeta: false,
        enviadoGA4: false,
        aprovadoEm: criadoEm,
        gclid: "Cj0KCQiA_gclid-antigo_123",
        googleAds: { status, tentativas: status === "ENVIADO" ? 1 : 0 },
        createdAt: criadoEm,
        updatedAt: criadoEm,
    });
});

Given("o tempo de espera do Google Ads passou", async function () {
    await ConversaoDoacao.updateMany({}, { $set: { "googleAds.proximaTentativa": new Date(0) } });
});

// -------------------------------------------------------------- Quando ----

When("o pagamento {string} é estornado no Mercado Pago", function (paymentId: string) {
    const pagamento = getPagamentoFake(paymentId);
    assert.ok(pagamento, `pagamento ${paymentId} não existe na API fake`);
    registrarPagamentoFakeNaAPI({ ...pagamento, status: "refunded" });
});

When("o cron do Google Ads é chamado", async function (this: any) {
    this.lastResponse = await request(app).get(CAMINHO_CRON).set("Authorization", `Bearer ${SEGREDO_CRON}`);
});

When("o cron do Google Ads é chamado {int} vezes, com a espera vencida a cada vez", async function (this: any, vezes: number) {
    for (let i = 0; i < vezes; i++) {
        await ConversaoDoacao.updateMany({}, { $set: { "googleAds.proximaTentativa": new Date(0) } });
        this.lastResponse = await request(app).get(CAMINHO_CRON).set("Authorization", `Bearer ${SEGREDO_CRON}`);
    }
});

When("o cron do Google Ads é chamado sem token", async function (this: any) {
    this.lastResponse = await request(app).get(CAMINHO_CRON);
});

When("o cron do Google Ads é chamado com o token {string}", async function (this: any, token: string) {
    this.lastResponse = await request(app).get(CAMINHO_CRON).set("Authorization", `Bearer ${token}`);
});

When("o CRON_SECRET não está configurado", function () {
    delete process.env.CRON_SECRET;
});

// ---------------------------------------------------------------- Então ----

Then("o status no Google Ads da doação {string} deve ser {string}", async function (paymentId: string, status: string) {
    await aguardar(async () => assert.equal((await conversao(paymentId)).googleAds?.status, status));
});

Then(
    "o status no Google Ads da doação {string} deve ser {string} com o erro {string}",
    async function (paymentId: string, status: string, codigo: string) {
        await aguardar(async () => {
            const doc = await conversao(paymentId);
            assert.equal(doc.googleAds?.status, status);
            assert.equal(doc.googleAds?.ultimoErro, codigo);
        });
    }
);

Then("a doação {string} deve ter uma nova tentativa agendada no Google Ads", async function (paymentId: string) {
    await aguardar(async () => {
        const doc = await conversao(paymentId);
        assert.equal(doc.googleAds?.status, "PENDENTE");
        assert.ok(doc.googleAds?.proximaTentativa && doc.googleAds.proximaTentativa.getTime() > Date.now(), "sem próxima tentativa no futuro");
        assert.ok(!doc.googleAds?.travadoAte, "a trava deveria ter sido liberada");
    });
});

Then("o Google Ads deve ter recebido {int} conversão/conversões da doação {string}", async function (total: number, paymentId: string) {
    await aguardar(() => assert.equal(conversoesEnviadas(paymentId).length, total));
});

Then("o Google Ads não deve ter recebido nenhuma chamada", async function () {
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(getEnviosGoogleAds().length + getConsultasGoogleAds().length + getPedidosDeTokenGoogleAds(), 0);
});

Then(
    "a conversão da doação {string} enviada ao Google Ads deve ter o gclid {string}, valor {float} e o horário {string}",
    async function (paymentId: string, gclid: string, valor: number, horario: string) {
        await aguardar(() => assert.ok(conversoesEnviadas(paymentId).length > 0));
        // Corpo inteiro: garante que nenhum dado pessoal vai junto.
        const chamada = getEnviosGoogleAds().at(-1)!;
        assert.deepEqual(chamada.corpo, {
            destinations: [
                {
                    operatingAccount: { accountType: "GOOGLE_ADS", accountId: "1234567890" },
                    productDestinationId: GOOGLE_ADS_TESTE.conversionActionId,
                },
            ],
            consent: { adUserData: "CONSENT_GRANTED" },
            events: [
                {
                    adIdentifiers: { gclid },
                    conversionValue: valor,
                    currency: "BRL",
                    eventTimestamp: horario,
                    transactionId: paymentId,
                    eventSource: "WEB",
                },
            ],
            validateOnly: false,
        });
        assert.deepEqual(chamada.headers, {
            Authorization: `Bearer ${GOOGLE_ADS_TESTE.accessToken}`,
            "Content-Type": "application/json",
        });
    }
);

Then("o valor da doação {string} deve ter sido zerado {int} vez(es) no Google Ads", async function (paymentId: string, total: number) {
    await aguardar(() => assert.equal(valoresZerados(paymentId).length, total));
    const original = conversoesEnviadas(paymentId)[0];
    // Só o valor muda: é pelo mesmo transactionId que o Google acha a conversão.
    for (const ajuste of valoresZerados(paymentId)) assert.deepEqual({ ...ajuste, conversionValue: original?.conversionValue }, original);
});

Then("a confirmação do Google Ads da doação {string} deve ser {string}", async function (paymentId: string, confirmacao: string) {
    await aguardar(async () => assert.equal((await conversao(paymentId)).googleAds?.confirmacao, confirmacao));
});

Then("a última chamada ao Google Ads deve ser só de validação", async function () {
    await aguardar(() => assert.ok(getEnviosGoogleAds().length > 0, "nenhuma chamada ao Google Ads"));
    assert.equal(getEnviosGoogleAds().at(-1)!.corpo.validateOnly, true);
});

Then("o token do Google Ads deve ter sido pedido {int} vez(es)", function (vezes: number) {
    assert.equal(getPedidosDeTokenGoogleAds(), vezes);
});

Then("a resposta do cron do Google Ads deve ter {string} igual a {int}", function (this: any, campo: string, valor: number) {
    assert.equal(this.lastResponse.status, 200, JSON.stringify(this.lastResponse.body));
    assert.equal(this.lastResponse.body.data[campo], valor, JSON.stringify(this.lastResponse.body));
});

Then("nenhum log deve conter credenciais do Google Ads nem o gclid {string}", function (gclid: string) {
    const proibidos = [
        // Uma linha do meio da chave: pega também a chave com as quebras trocadas.
        GOOGLE_ADS_TESTE.contaServicoChave.split("\n")[3]!,
        GOOGLE_ADS_TESTE.accessToken,
        ...getAssinaturasGoogleAds(),
        gclid,
    ];
    for (const linha of logsCapturados) {
        for (const segredo of proibidos) {
            assert.ok(!linha.includes(segredo), `um log vazou um dado protegido: ${linha.slice(0, 120)}`);
        }
    }
});

Then("a conversão da doação {string} deve estar sem gclid", async function (paymentId: string) {
    assert.equal((await conversao(paymentId)).gclid, undefined);
});

Then("a conversão da doação {string} ainda deve ter o gclid", async function (paymentId: string) {
    assert.ok((await conversao(paymentId)).gclid);
});
