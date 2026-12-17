// Peringkat rantaian bekalan, dari bahan mentah hingga jualan akhir (Objektif 1 laporan).
// Mesti sama dengan SupplyStages dalam hafa_mobile/lib/core/constants.dart.
// Setiap peringkat hanya boleh bergerak ke HADAPAN. "Sold" direkodkan secara automatik
// apabila pemilikan dipindahkan kepada pembeli.
export const SUPPLY_STAGES = [
  'Registered',
  'Raw Materials Sourced',
  'Craft Creation Started',
  'Craft Completed',
  'Quality Inspection',
  'Packaged',
  'Shipped to Retailer',
  'Listed for Sale',
  'Sold',
];

// Peringkat yang boleh ditambah secara manual oleh artisan / admin
export const MANUAL_STAGES = SUPPLY_STAGES.filter((s) => s !== 'Registered' && s !== 'Sold');

export const stageIndex = (s) => SUPPLY_STAGES.indexOf(s || 'Registered');
