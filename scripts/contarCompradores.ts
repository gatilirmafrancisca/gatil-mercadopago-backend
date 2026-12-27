// scripts/contarCompradores.ts
//
// Conta quantas PESSOAS compraram bilhetes da rifa (quem comprou mais de um
// conta uma vez). Só lê o banco e só mostra totais: nenhum nome, e-mail ou
// telefone aparece na saída.
//
// Dois bilhetes são da mesma pessoa se têm o mesmo e-mail, o mesmo telefone
// ou a mesma compra (pedidoId).
//
// Uso: npm run contar:compradores

import "dotenv/config";
import { pathToFileURL } from "node:url";
import mongoose from "mongoose";
import Rifa from "../api/models/Rifa.js";

export interface Bilhete {
    email?: string | null;
    phone?: string | null;
    pedidoId?: string | null;
}

export function contarCompradores(bilhetes: Bilhete[]) {
    const pai = bilhetes.map((_, i) => i);
    const raiz = (i: number): number => (pai[i] === i ? i : (pai[i] = raiz(pai[i]!)));
    const dono = new Map<string, number>();
    let semContato = 0;

    bilhetes.forEach((b, i) => {
        const email = b.email?.trim().toLowerCase();
        // Sem o 55 do Brasil, para "+55 71 9..." e "71 9..." baterem.
        const fone = b.phone?.replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, "");
        const chaves = [
            email && `e:${email}`,
            fone && fone.length >= 10 && `t:${fone}`,
            b.pedidoId && `p:${b.pedidoId}`,
        ].filter((c): c is string => Boolean(c));
        if (!chaves.length) semContato++;
        for (const c of chaves) {
            const outro = dono.get(c);
            if (outro === undefined) dono.set(c, i);
            else pai[raiz(i)] = raiz(outro);
        }
    });

    const porPessoa = new Map<number, number>();
    bilhetes.forEach((_, i) => porPessoa.set(raiz(i), (porPessoa.get(raiz(i)) ?? 0) + 1));
    const quantidades = [...porPessoa.values()];
    return {
        bilhetes: bilhetes.length,
        pessoas: quantidades.length,
        comMaisDeUm: quantidades.filter((q) => q > 1).length,
        maiorQuantidade: Math.max(0, ...quantidades),
        semContato,
    };
}

async function main() {
    const { MONGODB_URI: uri, MONGODB_DB_NAME: dbName } = process.env;
    if (!uri || !dbName) throw new Error("Defina MONGODB_URI e MONGODB_DB_NAME.");
    await mongoose.connect(uri, { dbName, autoIndex: false, autoCreate: false });

    const bilhetes = await Rifa.find(
        { status: "APROVADO", claimedNumber: { $ne: null }, teste: { $ne: true } },
        { email: 1, phone: 1, pedidoId: 1 },
    ).lean();
    const r = contarCompradores(bilhetes);

    console.log(`Bilhetes pagos:               ${r.bilhetes}`);
    console.log(`Pessoas que compraram:        ${r.pessoas}`);
    console.log(`Compraram mais de um bilhete: ${r.comMaisDeUm}`);
    console.log(`Maior quantidade por pessoa:  ${r.maiorQuantidade}`);
    if (r.semContato) console.log(`Atenção: ${r.semContato} bilhete(s) sem contato, contados como uma pessoa cada.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main()
        .catch((e) => { console.error(e); process.exitCode = 1; })
        .finally(() => mongoose.disconnect());
}
