import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Confere o "Authorization: Bearer <CRON_SECRET>" que o Cron da Vercel manda.
 * Sem CRON_SECRET configurado, nada passa. Compara em tempo constante (os dois
 * lados viram hash SHA-256, então o tamanho do segredo também não vaza).
 */
export function cronAutorizado(authorization: string | undefined): boolean {
    const segredo = process.env.CRON_SECRET;
    if (!segredo || typeof authorization !== "string") return false;
    const esperado = createHash("sha256").update(`Bearer ${segredo}`).digest();
    const recebido = createHash("sha256").update(authorization).digest();
    return timingSafeEqual(esperado, recebido);
}
