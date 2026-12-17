import mongoose from 'mongoose';

const { Mixed } = mongoose.Schema.Types;

const productSchema = new mongoose.Schema(
  {
    id: { type: String, unique: true, index: true }, // e.g. "HP001"
    name: { type: String, required: true },
    category: { type: String, index: true },
    description: String,
    culturalSignificance: String,
    artisan: Mixed,
    materials: [String],
    productionDate: String,
    productionMethod: String,
    price: String,
    images: [String],
    verificationId: { type: String, unique: true, sparse: true },
    blockchainHash: String, // hash transaksi pendaftaran di Besu ('' jika tiada blockchain)
    // Rekod blockchain (Langkah 5)
    onChain: { type: Boolean, default: false, index: true },
    blockNumber: Number, // blok transaksi pendaftaran
    contractAddress: String,
    chainTxs: [Mixed], // { action, txHash, blockNumber, at } bagi setiap transaksi
    ipfsCid: String, // CID IPFS bagi metadata teras (JSON kanonik)
    metadataHash: String, // SHA-256 JSON kanonik yang sama (cap jari untuk blockchain)
    heritagePassportNumber: String,
    status: { type: String, default: 'Pending Verification', index: true },
    ownershipHistory: [Mixed],
    provenanceTimeline: [Mixed],
    qrCode: String,
    // Pemilikan (akaun server). Produk contoh lama tiada nilai ini.
    artisanUserId: { type: String, index: true }, // akaun artisan yang mendaftar
    currentOwnerId: { type: String, index: true }, // pemilik semasa (berubah selepas pindah milik)
    currentOwnerName: String,
    // Peringkat rantaian bekalan terkini (lihat models/supplyStages.js)
    supplyStage: { type: String, default: 'Registered' },
    touristScans: { type: Number, default: 0 },
    verificationRequests: { type: Number, default: 0 },
  },
  { timestamps: true }
);

// Hide Mongo internals from API responses
productSchema.set('toJSON', {
  transform: (_doc, ret) => {
    delete ret._id;
    delete ret.__v;
    return ret;
  },
});

export default mongoose.model('Product', productSchema);
