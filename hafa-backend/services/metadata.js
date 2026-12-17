// Metadata TERAS produk: data yang dipin ke IPFS dan (Langkah 5) dicap jarinya di blockchain.
//
// Hanya medan yang TIDAK sepatutnya berubah selepas kelulusan dimasukkan. Medan yang berubah
// secara sah (status, peringkat, pemilik, harga, lencana artisan, bilangan imbasan) tidak
// dimasukkan — ia direkod terus dalam kontrak.
//
// JSON dikanonikkan (kunci disusun, tiada ruang kosong) supaya data yang sama SENTIASA
// menghasilkan bait yang sama -> CID dan SHA-256 yang sama. Inilah asas semakan tampering.
import crypto from 'node:crypto';

export const METADATA_SCHEMA = 'hafa-product/1';

const s = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));

/** Bina objek metadata teras daripada dokumen produk (Mongo / objek biasa). */
export function coreMetadata(p) {
  const a = p.artisan ?? {};
  return {
    schema: METADATA_SCHEMA,
    id: s(p.id),
    verificationId: s(p.verificationId),
    heritagePassportNumber: s(p.heritagePassportNumber),
    name: s(p.name),
    category: s(p.category),
    description: s(p.description),
    culturalSignificance: s(p.culturalSignificance),
    artisan: {
      name: s(a.name),
      location: s(a.location),
      experience: s(a.experience),
      bio: s(a.bio),
    },
    materials: Array.isArray(p.materials) ? p.materials.map(s) : [],
    productionDate: s(p.productionDate),
    productionMethod: s(p.productionMethod),
    images: Array.isArray(p.images) ? p.images.map(s) : [],
  };
}

/** JSON kanonik: kunci objek disusun secara rekursif, tiada ruang kosong. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/** SHA-256 (hex 0x...) bagi JSON kanonik — cap jari yang akan disimpan di blockchain. */
export const sha256Hex = (text) => `0x${crypto.createHash('sha256').update(text, 'utf8').digest('hex')}`;

/** { json, hash } untuk produk. */
export function fingerprint(product) {
  const json = canonicalJson(coreMetadata(product));
  return { json, hash: sha256Hex(json) };
}
