// Rekod blockchain + semakan tampering daripada GET /api/products/:id/chain (Langkah 6 backend).

String _s(dynamic v) => v == null ? '' : v.toString();
int _i(dynamic v) => v is num ? v.toInt() : int.tryParse(_s(v)) ?? 0;
DateTime? _t(dynamic v) => v == null ? null : DateTime.tryParse(v.toString())?.toLocal();
Map<String, dynamic> _map(dynamic v) => v is Map ? Map<String, dynamic>.from(v) : <String, dynamic>{};
List<T> _list<T>(dynamic v, T Function(dynamic) f) => v is List ? v.map(f).toList() : <T>[];

/// Satu semakan tampering. [ok]: true = lulus, false = GAGAL, null = tidak dapat disemak.
class ChainCheck {
  const ChainCheck({required this.id, required this.label, required this.ok, required this.detail});
  final String id;
  final String label;
  final bool? ok;
  final String detail;

  factory ChainCheck.fromJson(dynamic raw) {
    final j = _map(raw);
    final ok = j['ok'];
    return ChainCheck(id: _s(j['id']), label: _s(j['label']), ok: ok is bool ? ok : null, detail: _s(j['detail']));
  }
}

/// Medan yang diubah dalam pangkalan data: nilai asal (disahkan oleh blockchain) vs nilai sekarang.
class ChangedField {
  const ChangedField({required this.field, required this.blockchain, required this.database});
  final String field;
  final String blockchain;
  final String database;

  factory ChangedField.fromJson(dynamic raw) {
    final j = _map(raw);
    return ChangedField(field: _s(j['field']), blockchain: _s(j['blockchain']), database: _s(j['database']));
  }

  /// "artisan.location" -> "Artisan location"
  String get label {
    final words = field.replaceAll('.', ' ').replaceAllMapped(RegExp(r'([a-z])([A-Z])'), (m) => '${m[1]} ${m[2]}');
    final lower = words.toLowerCase();
    return lower.isEmpty ? field : '${lower[0].toUpperCase()}${lower.substring(1)}';
  }
}

/// Satu event kontrak HAFARegistry (ProductRegistered, StatusChanged, StageRecorded, ...).
class ChainEvent {
  const ChainEvent({
    required this.name,
    required this.label,
    required this.txHash,
    required this.blockNumber,
    required this.timestamp,
    required this.confirmations,
    required this.details,
    required this.inDatabase,
  });
  final String name;
  final String label;
  final String txHash;
  final int blockNumber;
  final DateTime? timestamp;
  final int confirmations;
  final Map<String, dynamic> details;

  /// false = transaksi ini ada di rantaian tetapi tiada dalam pangkalan data.
  final bool inDatabase;

  factory ChainEvent.fromJson(dynamic raw) {
    final j = _map(raw);
    return ChainEvent(
      name: _s(j['name']),
      label: _s(j['label']),
      txHash: _s(j['txHash']),
      blockNumber: _i(j['blockNumber']),
      timestamp: _t(j['timestamp']),
      confirmations: _i(j['confirmations']),
      details: _map(j['details']),
      inDatabase: j['inDatabase'] != false,
    );
  }

  /// Maklumat tambahan ringkas untuk log (sebab kelulusan / penolakan, jualan).
  String get extra {
    switch (name) {
      case 'StatusChanged':
        final reason = _s(details['reason']);
        return '${_s(details['from'])} → ${_s(details['to'])}${reason.isEmpty ? '' : ' · "$reason"'}';
      case 'OwnershipTransferred':
        return details['isSale'] == true ? 'First sale' : 'Resale / transfer';
      default:
        return '';
    }
  }
}

/// Keadaan produk dalam kontrak.
class ChainRecord {
  const ChainRecord({
    required this.status,
    required this.stage,
    required this.dataHash,
    required this.metadataCid,
    required this.ownerRef,
    required this.transferCount,
    required this.registeredAt,
    required this.updatedAt,
  });
  final String status; // Pending | Verified | Rejected
  final int stage;
  final String dataHash;
  final String metadataCid;
  final String ownerRef;
  final int transferCount;
  final DateTime? registeredAt;
  final DateTime? updatedAt;

  factory ChainRecord.fromJson(dynamic raw) {
    final j = _map(raw);
    return ChainRecord(
      status: _s(j['status']),
      stage: _i(j['stage']),
      dataHash: _s(j['dataHash']),
      metadataCid: _s(j['metadataCid']),
      ownerRef: _s(j['ownerRef']),
      transferCount: _i(j['transferCount']),
      registeredAt: _t(j['registeredAt']),
      updatedAt: _t(j['updatedAt']),
    );
  }
}

class ChainRegistration {
  const ChainRegistration({required this.txHash, required this.blockNumber, required this.timestamp, required this.confirmations});
  final String txHash;
  final int blockNumber;
  final DateTime? timestamp;
  final int confirmations;

  factory ChainRegistration.fromJson(dynamic raw) {
    final j = _map(raw);
    return ChainRegistration(
      txHash: _s(j['txHash']),
      blockNumber: _i(j['blockNumber']),
      timestamp: _t(j['timestamp']),
      confirmations: _i(j['confirmations']),
    );
  }
}

class ChainReport {
  const ChainReport({
    required this.productId,
    required this.enabled,
    required this.verdict,
    required this.message,
    required this.checkedAt,
    required this.checkedAtBlock,
    required this.networkName,
    required this.consensus,
    required this.chainId,
    required this.client,
    required this.latestBlock,
    required this.contractAddress,
    required this.record,
    required this.registration,
    required this.events,
    required this.databaseHash,
    required this.chainHash,
    required this.hashMatches,
    required this.changedFields,
    required this.checks,
  });

  final String productId;
  final bool enabled;

  /// PASSED | TAMPERED | NOT_ON_CHAIN | DISABLED
  final String verdict;
  final String message;
  final DateTime? checkedAt;
  final int checkedAtBlock;
  final String networkName;
  final String consensus;
  final int chainId;
  final String client;
  final int latestBlock;
  final String contractAddress;
  final ChainRecord? record;
  final ChainRegistration? registration;
  final List<ChainEvent> events;
  final String databaseHash;
  final String chainHash;
  final bool hashMatches;
  final List<ChangedField> changedFields;
  final List<ChainCheck> checks;

  bool get passed => verdict == 'PASSED';
  bool get tampered => verdict == 'TAMPERED';
  bool get notOnChain => verdict == 'NOT_ON_CHAIN';
  bool get disabled => verdict == 'DISABLED' || !enabled;

  List<ChainCheck> get failedChecks => checks.where((c) => c.ok == false).toList();

  /// "Hyperledger Besu · QBFT · chain 13370"
  String get networkLabel => [
        if (networkName.isNotEmpty) networkName,
        if (consensus.isNotEmpty) consensus,
        if (chainId > 0) 'chain $chainId',
      ].join(' · ');

  factory ChainReport.fromJson(Map<String, dynamic> j) {
    final net = _map(j['network']);
    final integ = _map(j['integrity']);
    return ChainReport(
      productId: _s(j['productId']),
      enabled: j['enabled'] != false,
      verdict: _s(j['verdict']),
      message: _s(j['message']),
      checkedAt: _t(j['checkedAt']),
      checkedAtBlock: _i(j['checkedAtBlock']),
      networkName: _s(net['name']),
      consensus: _s(net['consensus']),
      chainId: _i(net['chainId']),
      client: _s(net['client']),
      latestBlock: _i(net['latestBlock']),
      contractAddress: _s(j['contractAddress']),
      record: j['record'] is Map ? ChainRecord.fromJson(j['record']) : null,
      registration: j['registration'] is Map ? ChainRegistration.fromJson(j['registration']) : null,
      events: _list<ChainEvent>(j['events'], ChainEvent.fromJson),
      databaseHash: _s(integ['databaseHash']),
      chainHash: _s(integ['chainHash']),
      hashMatches: integ['hashMatches'] == true,
      changedFields: _list<ChangedField>(integ['changedFields'], ChangedField.fromJson),
      checks: _list<ChainCheck>(integ['checks'], ChainCheck.fromJson),
    );
  }
}

/// "2026-12-17 19:32:39" (masa tempatan peranti)
String formatChainTime(DateTime? t) {
  if (t == null) return '-';
  String two(int n) => n.toString().padLeft(2, '0');
  return '${t.year}-${two(t.month)}-${two(t.day)} ${two(t.hour)}:${two(t.minute)}:${two(t.second)}';
}
