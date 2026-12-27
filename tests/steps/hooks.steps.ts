import { Before, After, BeforeAll } from "@cucumber/cucumber";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import Rifa from "../../api/models/Rifa.js";
import Pedido from "../../api/models/Pedido.js";
import UtmTag from "../../api/models/UtmTag.js";
import ConversaoDoacao from "../../api/models/ConversaoDoacao.js";
import { limparCacheUtm } from "../../api/services/utm.service.js";
import { turnstileClient } from "../../api/middlewares/turnstile.js";
import { resetarFakesMercadoPago } from "../support/mercadoPagoFake.js";
import { PAINEL_URL_TESTE, resetarPainelFake } from "../support/painelFake.js";
import { resetarEmailFake } from "../support/emailFake.js";
import { resetarGoogleAdsFake } from "../support/googleAdsFake.js";
import { limparCacheTokenGoogleAds } from "../../api/googleAds/cliente.js";
import { tarefasRifa } from "../../api/services/rifa.service.js";

BeforeAll(function () {
    // Só define se ainda não existir — em CI, o workflow já define
    // esses valores; localmente, sem .env de teste, isso evita que
    // todo mundo precise lembrar de criar um antes de rodar.
    process.env.JWT_SECRET ??= "segredo-de-teste-local";
    process.env.MP_ACCESS_TOKEN ??= "fake-token-testes";
    process.env.MP_WEBHOOK_SECRET ??= "segredo-webhook-teste";
    process.env.RESEND_API_KEY ??= "re_fake_teste";
    process.env.EMAIL_FROM ??= "Teste <teste@example.com>";
    // Sempre o fake: os testes nunca falam com o painel de verdade.
    process.env.PAINEL_ADM_URL = PAINEL_URL_TESTE;
    process.env.PAINEL_ADM_INTERNAL_SECRET ??= "segredo-painel-teste";
    process.env.FRONTEND_URL ??= "https://rifa.teste";
});

let mongod: MongoMemoryServer;
let cenarios = 0;

Before(async function (this: any) {
    // O rate limit de criar-pix é por IP e vale pro processo inteiro: cada
    // cenário usa o seu (trust proxy lê o X-Forwarded-For), como pessoas
    // diferentes, pra um cenário não consumir o limite do outro.
    cenarios++;
    this.ipCenario = `10.0.${Math.floor(cenarios / 256)}.${cenarios % 256}`;

    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());

    // Mongoose cria índices em segundo plano, de forma assíncrona, logo
    // após a conexão abrir — sem esperar isso terminar, existe uma
    // janela real (mais visível em CI do que localmente) onde o índice
    // único de claimedNumber ainda não existe, e testes de corrida
    // conseguem passar dos dois lados por pura sorte de timing.
    await Rifa.init();
    await Pedido.init();
    await UtmTag.init();
    await ConversaoDoacao.init();
    // Cache das tags de UTM é por processo: cada cenário começa do banco.
    limparCacheUtm();

    resetarFakesMercadoPago();
    resetarPainelFake();
    // Depois do painel: o fake do Google Ads embrulha o fetch dele.
    resetarGoogleAdsFake();
    limparCacheTokenGoogleAds();
    resetarEmailFake();
    // Google Ads desligado por padrão; os cenários de conversão offline ligam.
    for (const chave of Object.keys(process.env)) {
        if (chave.startsWith("GOOGLE_ADS_")) delete process.env[chave];
    }

    // Cada cenário começa sem a trava de "no máximo a cada 5 minutos" das
    // tarefas da rifa, e sem o modo de Pix de teste ligado.
    tarefasRifa.ultimaExecucao = 0;
    delete process.env.PIX_TESTE_CHAVE;
    // Turnstile desligado por padrão; os cenários anti-robô ligam.
    delete process.env.TURNSTILE_SECRET;
    delete process.env.TURNSTILE_OBRIGATORIO;
    delete process.env.RIFA_FLUXO_LEGADO;
    // Vendas abertas nos cenários de compra; vendas-encerradas.feature fecha.
    process.env.RIFA_VENDAS_ABERTAS = "true";
    turnstileClient.verificar = async (token) => ({ success: token === "token-humano" });
});

After(async function () {
    await mongoose.disconnect();
    await mongod.stop();
});