import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../core/theme.dart';
import '../core/utils.dart';
import '../models/chain_report.dart';
import '../models/product.dart';
import '../services/api_service.dart';
import '../services/pdf_service.dart';
import '../state/app_state.dart';
import '../widgets/common.dart';
import '../widgets/patterns.dart';
import '../widgets/review_actions.dart';
import '../widgets/tamper_check.dart';

/// Rekod blockchain SEBENAR produk (Hyperledger Besu): transaksi, blok, kontrak, pengesahan,
/// log event dan semakan tampering — dari GET /api/products/:id/chain.
class BlockchainScreen extends StatelessWidget {
  const BlockchainScreen({super.key, required this.productKey});
  final String productKey;

  @override
  Widget build(BuildContext context) {
    return ProductLoader(
      productKey: productKey,
      // key: produk lain = State baharu (laporan blockchain tidak dikongsi antara produk)
      builder: (context, product) => _BlockchainView(key: ValueKey(product.id), product: product),
    );
  }
}

class _BlockchainView extends StatefulWidget {
  const _BlockchainView({super.key, required this.product});
  final Product product;

  @override
  State<_BlockchainView> createState() => _BlockchainViewState();
}

class _BlockchainViewState extends State<_BlockchainView> {
  bool _pdfBusy = false;
  bool _loading = true;
  ChainReport? _report;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final r = await context.read<AppState>().api.getChainReport(widget.product.id);
      if (!mounted) return;
      setState(() => _report = r);
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _pdf(Product p) async {
    setState(() => _pdfBusy = true);
    try {
      await PdfService.shareVerificationReport(p, chain: _report);
    } catch (e) {
      if (mounted) showMsg(context, 'Could not create the report: $e');
    } finally {
      if (mounted) setState(() => _pdfBusy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final app = context.watch<AppState>();
    final p = app.findProduct(widget.product.id) ?? widget.product; // terkini selepas lulus / tolak
    final r = _report;

    return Scaffold(
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(padding: EdgeInsets.zero, physics: const AlwaysScrollableScrollPhysics(), children: [
          GradientHeader(
            padding: EdgeInsets.fromLTRB(8, MediaQuery.of(context).padding.top + 6, 8, 24),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                IconButton(
                  icon: const Icon(Icons.arrow_back_rounded, color: Colors.white),
                  onPressed: () => goBack(context, fallback: '/product/${Uri.encodeComponent(p.id)}'),
                ),
                const Spacer(),
                IconButton(
                  tooltip: 'Check again',
                  icon: const Icon(Icons.refresh_rounded, color: Colors.white),
                  onPressed: _loading ? null : _load,
                ),
              ]),
              Padding(
                padding: const EdgeInsets.only(left: 12, right: 8),
                child: Row(children: [
                  Container(
                    width: 54,
                    height: 54,
                    decoration: BoxDecoration(color: HC.gold, borderRadius: BorderRadius.circular(16)),
                    child: const Icon(Icons.link_rounded, size: 30, color: HC.emeraldDark),
                  ),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text('Blockchain Record', style: heading(24, color: Colors.white)),
                      Text(p.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: HC.cream, fontSize: 13.5)),
                    ]),
                  ),
                ]),
              ),
            ]),
          ),
          Padding(
            padding: const EdgeInsets.all(16),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              if (_loading && r == null)
                const Padding(padding: EdgeInsets.symmetric(vertical: 60), child: LoadingView(message: 'Reading the blockchain...'))
              else ...[
                if (_loading) const LinearProgressIndicator(minHeight: 2, color: HC.gold),
                TamperCheckCard(report: r, error: _error, onRetry: _load),
                if (r != null && r.record != null) ...[
                  const SizedBox(height: 14),
                  _statusCard(r),
                  const SizedBox(height: 14),
                  _detailsCard(r),
                  const SizedBox(height: 14),
                  _eventLog(r),
                ],
              ],
              if (app.isAdmin && !p.isRejected && (r == null || r.record != null)) ...[
                const SizedBox(height: 14),
                ReviewCard(product: p, onChanged: (_) => _load()),
              ],
              const SizedBox(height: 14),
              _ownership(p),
              const SizedBox(height: 16),
              AppButton(
                label: 'Download Verification Report',
                icon: Icons.download_rounded,
                style: BtnStyle.gold,
                loading: _pdfBusy,
                onPressed: () => _pdf(p),
              ),
              const SizedBox(height: 12),
            ]),
          ),
        ]),
      ),
    );
  }

  // ---- Status di rantaian (bukan dari pangkalan data) ----
  Widget _statusCard(ChainReport r) {
    final s = r.record!.status;
    final verified = s == 'Verified';
    final rejected = s == 'Rejected';
    final color = verified ? const Color(0xFF16A34A) : rejected ? const Color(0xFFDC2626) : const Color(0xFFCA8A04);
    return AppCard(
      child: Row(children: [
        Icon(verified ? Icons.verified_rounded : rejected ? Icons.cancel_rounded : Icons.schedule_rounded, size: 34, color: color),
        const SizedBox(width: 12),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(
              verified ? 'Verified on Blockchain' : rejected ? 'Rejected on Blockchain' : 'Awaiting Authority Approval',
              style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16, color: HC.emeraldDark),
            ),
            const SizedBox(height: 2),
            Text(
              'Status recorded in the smart contract: $s${r.record!.transferCount > 0 ? ' · ${r.record!.transferCount} ownership transfer(s)' : ''}',
              style: TextStyle(fontSize: 12.5, color: Colors.grey.shade700),
            ),
          ]),
        ),
      ]),
    );
  }

  // ---- Butiran transaksi sebenar ----
  Widget _detailsCard(ChainReport r) {
    const mono = TextStyle(fontFamily: 'monospace', fontSize: 12, color: HC.teak, height: 1.4);
    final reg = r.registration;
    return AppCard(
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text('Transaction Details', style: heading(18, color: HC.emerald)),
        const SizedBox(height: 12),
        _field('Registration Transaction Hash', reg?.txHash ?? '', mono, copy: true),
        const SizedBox(height: 12),
        Row(children: [
          Expanded(child: _plain('Block Number', reg == null ? '-' : '#${reg.blockNumber}')),
          Expanded(child: _plain('Confirmations', reg == null ? '-' : '${reg.confirmations}')),
        ]),
        const SizedBox(height: 12),
        Row(children: [
          Expanded(child: _plain('Registered', formatChainTime(reg?.timestamp))),
          Expanded(child: _plain('Latest Block', '#${r.latestBlock}')),
        ]),
        const SizedBox(height: 12),
        _field('Smart Contract (HAFARegistry)', r.contractAddress, mono, copy: true),
        const SizedBox(height: 12),
        _plain('Network', r.networkLabel),
        const SizedBox(height: 12),
        _field('On-chain Fingerprint (SHA-256)', r.record!.dataHash, mono, copy: true),
        const SizedBox(height: 12),
        _field('IPFS Metadata CID', r.record!.metadataCid, mono, copy: true),
      ]),
    );
  }

  // ---- Log event kontrak ----
  Widget _eventLog(ChainReport r) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(color: HC.navy, borderRadius: BorderRadius.circular(16)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          const Icon(Icons.terminal_rounded, color: HC.gold, size: 18),
          const SizedBox(width: 8),
          Expanded(child: Text('Blockchain Event Log', style: heading(16, color: HC.gold))),
          Text('${r.events.length} event(s)', style: TextStyle(fontSize: 11, color: Colors.white.o(0.6))),
        ]),
        const SizedBox(height: 10),
        for (final e in r.events) _EventTile(event: e),
        Text('[LIVE] Checked at block #${r.checkedAtBlock}, ${formatChainTime(r.checkedAt)}',
            style: const TextStyle(fontFamily: 'monospace', fontSize: 11, height: 1.4, color: Color(0xFF4ADE80))),
      ]),
    );
  }

  // ---- Pemilikan (pangkalan data) ----
  Widget _ownership(Product p) => AppCard(
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('Ownership Records', style: heading(18, color: HC.emerald)),
          const SizedBox(height: 10),
          for (final rec in p.ownershipHistory)
            Container(
              margin: const EdgeInsets.only(bottom: 8),
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(color: HC.cream, borderRadius: BorderRadius.circular(12)),
              child: Row(children: [
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(rec.owner, style: const TextStyle(fontWeight: FontWeight.w700, color: HC.emeraldDark)),
                    Text('${rec.type} - ${rec.date}', style: TextStyle(fontSize: 12, color: Colors.grey.shade600)),
                  ]),
                ),
                if (rec.verificationBadge) const Icon(Icons.check_circle_rounded, color: Color(0xFF16A34A), size: 20),
              ]),
            ),
        ]),
      );

  Widget _plain(String label, String value) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(label.toUpperCase(), style: TextStyle(fontSize: 10.5, color: Colors.grey.shade600, letterSpacing: 1.1)),
        const SizedBox(height: 2),
        Text(value.isEmpty ? '-' : value, style: const TextStyle(fontWeight: FontWeight.w700, color: HC.teak, fontSize: 14)),
      ]);

  Widget _field(String label, String value, TextStyle mono, {bool copy = false}) => Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(label.toUpperCase(), style: TextStyle(fontSize: 10.5, color: Colors.grey.shade600, letterSpacing: 1.1)),
          const SizedBox(height: 4),
          Container(
            padding: const EdgeInsets.fromLTRB(12, 8, 4, 8),
            decoration: BoxDecoration(color: Colors.grey.shade50, borderRadius: BorderRadius.circular(10), border: Border.all(color: HC.creamDark)),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Expanded(child: SelectableText(value.isEmpty ? '-' : value, style: mono)),
              if (copy && value.isNotEmpty)
                IconButton(
                  visualDensity: VisualDensity.compact,
                  tooltip: 'Copy',
                  icon: const Icon(Icons.copy_rounded, size: 18, color: HC.emerald),
                  onPressed: () => copyText(context, value, label),
                ),
            ]),
          ),
        ],
      );
}

/// Satu baris log: masa, blok, nama event, hash transaksi (ketik untuk salin).
class _EventTile extends StatelessWidget {
  const _EventTile({required this.event});
  final ChainEvent event;

  @override
  Widget build(BuildContext context) {
    final e = event;
    final dim = Colors.white.o(0.6);
    return InkWell(
      onTap: () => copyText(context, e.txHash, 'Transaction hash'),
      child: Padding(
        padding: const EdgeInsets.only(bottom: 10),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('[${formatChainTime(e.timestamp)}] block #${e.blockNumber}',
              style: TextStyle(fontFamily: 'monospace', fontSize: 10.5, color: dim)),
          Row(children: [
            Expanded(
              child: Text(e.label,
                  style: const TextStyle(fontFamily: 'monospace', fontSize: 12.5, fontWeight: FontWeight.w700, color: Colors.white)),
            ),
            Text('${e.confirmations} conf.', style: TextStyle(fontFamily: 'monospace', fontSize: 10.5, color: dim)),
          ]),
          if (e.extra.isNotEmpty)
            Text(e.extra, style: TextStyle(fontFamily: 'monospace', fontSize: 11, color: Colors.white.o(0.8))),
          Text('tx ${shortHash(e.txHash, 26)}', style: const TextStyle(fontFamily: 'monospace', fontSize: 11, color: HC.goldLight)),
          if (!e.inDatabase)
            const Text('! missing from the HAFA database',
                style: TextStyle(fontFamily: 'monospace', fontSize: 11, color: Color(0xFFF87171))),
        ]),
      ),
    );
  }
}
