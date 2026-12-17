// Pembantu untuk laluan yang menulis ke blockchain sebelum MongoDB.
import { chainEnabled, ChainError } from './chain.js';

// Mesej mesra pengguna bagi ralat kontrak
const CHAIN_REASONS = {
  InvalidStage: 'That stage is not allowed (stages only move forward)',
  ProductIsRejected: 'This product was rejected',
  ProductNotVerified: 'Only verified products can change owner',
  SameOwner: 'That account already owns this product',
  InvalidStatusChange: 'That status change is not allowed',
  ProductNotFound: 'This product is not on the blockchain',
};

/** Hantar respons ralat blockchain yang sesuai. */
export function chainFail(res, err) {
  console.error(err.message);
  if (err.unavailable) {
    return res.status(503).json({ error: 'The blockchain network is unavailable. Please try again later.' });
  }
  if (err.reason) return res.status(409).json({ error: CHAIN_REASONS[err.reason] || err.message });
  return res.status(502).json({ error: 'Blockchain transaction failed. Please try again.' });
}

/** Produk lama (sebelum blockchain) belum didaftar di rantaian — perlu migrasi (Langkah 7). */
export const notOnChain = (res) =>
  res.status(409).json({ error: 'This product is not on the blockchain yet. Ask an administrator to run the migration.' });

/**
 * Tulis tindakan ke blockchain SEBELUM mengemas kini MongoDB (rantaian = sumber kebenaran).
 * Pulangkan { tx } (tx = null jika blockchain dimatikan), atau { sent: true } jika respons ralat telah dihantar.
 */
export async function writeChain(res, product, send) {
  if (!chainEnabled()) return { tx: null };
  if (!product.onChain) {
    notOnChain(res);
    return { sent: true };
  }
  try {
    return { tx: await send() };
  } catch (err) {
    if (err instanceof ChainError) {
      chainFail(res, err);
      return { sent: true };
    }
    throw err;
  }
}

/** Gabungkan maklumat transaksi ke dalam kemas kini Mongo. */
export const withTx = (update, tx) => (tx ? { ...update, $push: { ...(update.$push || {}), chainTxs: tx } } : update);
