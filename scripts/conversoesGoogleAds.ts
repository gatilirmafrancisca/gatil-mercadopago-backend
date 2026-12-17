// scripts/conversoesGoogleAds.ts
//
// Envia ao Google Ads as conversões de doação que estão na fila (as mesmas que
// o Cron da Vercel envia 1×/dia em /api/conversoes/google-ads/processar) e
// confere o resultado dos envios anteriores.
// Imprime só contagens e códigos de erro: nunca gclid nem credenciais.
//
// Uso:
//   npm run conversoes:google-ads                                # mostra a fila e envia
//   npm run conversoes:google-ads -- --validar                   # só valida no Google (nada muda)
//   npm run conversoes:google-ads -- --reprocessar-descartados   # devolve à fila o que esgotou tentativas
//   npm run conversoes:google-ads -- --limite 500
//   npm run conversoes:google-ads -- --so-resumo                 # só mostra a fila

import "dotenv/config";
import mongoose from "mongoose";
import {
    googleAdsAtivo,
    processarPendentesGoogleAds,
    reabrirDescartadosGoogleAds,
    resumirFilaGoogleAds,
} from "../api/services/googleAdsConversao.service.js";

const args = process.argv.slice(2);
const flag = (nome: string) => args.includes(nome);
const valorDe = (nome: string) => {
    const i = args.indexOf(nome);
    return i >= 0 ? args[i + 1] : undefined;
};

async function main() {
    const mongoUri = process.env.MONGODB_URI;
    const dbName = process.env.MONGODB_DB_NAME;
    if (!mongoUri) throw new Error("MONGODB_URI não definida.");
    if (!dbName) throw new Error("MONGODB_DB_NAME não definida.");

    const limite = Number(valorDe("--limite") ?? 200);
    if (!Number.isInteger(limite) || limite < 1 || limite > 5000) throw new Error("--limite deve ser um inteiro de 1 a 5000.");
    if (flag("--validar")) process.env.GOOGLE_ADS_SOMENTE_VALIDAR = "true";

    await mongoose.connect(mongoUri, { dbName });

    console.log("Fila antes:", await resumirFilaGoogleAds());
    if (flag("--so-resumo")) return;

    if (flag("--reprocessar-descartados")) {
        console.log(`${await reabrirDescartadosGoogleAds()} conversão(ões) voltaram para a fila.`);
    }

    if (!googleAdsAtivo()) {
        console.log("GOOGLE_ADS_ATIVO não é \"true\": nada foi enviado.");
        return;
    }

    const resumo = await processarPendentesGoogleAds({ limite });
    console.log("Resultado:", resumo);
    console.log("Fila depois:", await resumirFilaGoogleAds());
}

main()
    .catch((err) => {
        console.error(err?.name ?? "Error", err?.message ?? "");
        process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
