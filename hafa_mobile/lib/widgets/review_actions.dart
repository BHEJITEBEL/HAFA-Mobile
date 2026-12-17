import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../core/theme.dart';
import '../core/utils.dart';
import '../models/product.dart';
import '../services/api_service.dart';
import '../state/app_state.dart';
import 'common.dart';

/// Butang Pihak Berkuasa Warisan (admin): Lulus / Tolak / Batal kelulusan.
/// Backend menulis keputusan ke blockchain dahulu, kemudian MongoDB.
/// Digunakan dalam Admin Dashboard, halaman produk dan halaman Blockchain Record.
class ReviewActions extends StatefulWidget {
  const ReviewActions({super.key, required this.product, this.onChanged});
  final Product product;

  /// Dipanggil dengan produk terkini selepas status berjaya ditukar.
  final ValueChanged<Product>? onChanged;

  @override
  State<ReviewActions> createState() => _ReviewActionsState();
}

class _ReviewActionsState extends State<ReviewActions> {
  String? _busy; // 'Verified' | 'Rejected' semasa permintaan berjalan

  Future<String?> _askReason(String title) {
    final ctrl = TextEditingController();
    return showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(title),
        content: TextField(
          controller: ctrl,
          autofocus: true,
          maxLength: 300,
          maxLines: 3,
          decoration: const InputDecoration(labelText: 'Reason (required)', hintText: 'e.g. Materials could not be verified'),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: const Color(0xFFDC2626)),
            onPressed: () {
              if (ctrl.text.trim().length >= 3) Navigator.pop(ctx, ctrl.text.trim());
            },
            child: const Text('Confirm'),
          ),
        ],
      ),
    ).whenComplete(ctrl.dispose);
  }

  Future<void> _set(String status) async {
    final p = widget.product;
    var reason = '';
    if (status == 'Rejected') {
      final r = await _askReason(p.isVerified ? 'Revoke approval' : 'Reject product');
      if (r == null) return;
      reason = r;
    }
    if (!mounted) return;
    setState(() => _busy = status);
    try {
      final updated = await context.read<AppState>().setProductStatus(p, status, reason);
      if (!mounted) return;
      showMsg(context, status == 'Verified' ? '${p.name} approved and recorded on the blockchain' : '${p.name} rejected');
      widget.onChanged?.call(updated);
    } on ApiException catch (e) {
      if (mounted) showMsg(context, e.message);
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.product;
    final busy = _busy != null;
    if (p.isRejected) {
      return Text('This product was rejected. Rejection is final.', style: TextStyle(fontSize: 13, color: Colors.grey.shade700));
    }
    if (p.isVerified) {
      return AppButton(
        label: 'Revoke Approval',
        icon: Icons.gpp_bad_rounded,
        style: BtnStyle.outline,
        loading: _busy == 'Rejected',
        onPressed: busy ? null : () => _set('Rejected'),
      );
    }
    return Row(children: [
      Expanded(
        child: AppButton(
          label: 'Approve',
          icon: Icons.verified_rounded,
          loading: _busy == 'Verified',
          onPressed: busy ? null : () => _set('Verified'),
        ),
      ),
      const SizedBox(width: 10),
      Expanded(
        child: AppButton(
          label: 'Reject',
          icon: Icons.block_rounded,
          style: BtnStyle.outline,
          loading: _busy == 'Rejected',
          onPressed: busy ? null : () => _set('Rejected'),
        ),
      ),
    ]);
  }
}

/// Kad "Heritage Authority Review" untuk admin (halaman produk / blockchain).
class ReviewCard extends StatelessWidget {
  const ReviewCard({super.key, required this.product, this.onChanged});
  final Product product;
  final ValueChanged<Product>? onChanged;

  @override
  Widget build(BuildContext context) {
    return AppCard(
      color: const Color(0xFFFFFBEB),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          const Icon(Icons.admin_panel_settings_rounded, color: HC.goldDark),
          const SizedBox(width: 8),
          Expanded(child: Text('Heritage Authority Review', style: heading(17, color: HC.emerald))),
        ]),
        const SizedBox(height: 8),
        VerificationBadge(status: product.status),
        const SizedBox(height: 8),
        Text('Your decision is recorded permanently on the HAFA blockchain.',
            style: TextStyle(fontSize: 12.5, color: Colors.grey.shade700)),
        const SizedBox(height: 12),
        ReviewActions(product: product, onChanged: onChanged),
      ]),
    );
  }
}

/// Helaian bawah semakan (Admin Dashboard).
Future<void> showReviewSheet(BuildContext context, Product p) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.white,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(24))),
    builder: (ctx) => Padding(
      padding: EdgeInsets.fromLTRB(20, 20, 20, 20 + MediaQuery.of(ctx).viewInsets.bottom),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(p.name, style: heading(20)),
        const SizedBox(height: 8),
        VerificationBadge(status: p.status),
        const SizedBox(height: 12),
        InfoRow(
            icon: Icons.person_outline_rounded,
            label: 'Artisan',
            value: '${p.artisan.name}${p.artisan.verified ? ' (verified)' : ' (not yet verified)'}'),
        InfoRow(icon: Icons.tag_rounded, label: 'Verification ID', value: p.verificationId, mono: true),
        InfoRow(icon: Icons.calendar_today_outlined, label: 'Registered', value: p.productionDate),
        if (p.blockchainHash.isNotEmpty)
          InfoRow(icon: Icons.link_rounded, label: 'Blockchain Tx', value: shortHash(p.blockchainHash, 22), mono: true),
        const SizedBox(height: 14),
        ReviewActions(product: p, onChanged: (_) => Navigator.of(ctx).pop()),
        const SizedBox(height: 8),
        Text('Decisions are recorded permanently on the HAFA blockchain.',
            style: TextStyle(fontSize: 12, color: Colors.grey.shade600)),
        const SizedBox(height: 6),
        Align(
          alignment: Alignment.center,
          child: TextButton(onPressed: () => Navigator.of(ctx).pop(), child: const Text('Close')),
        ),
      ]),
    ),
  );
}
