import 'package:flutter/material.dart';

import '../core/theme.dart';
import '../models/chain_report.dart';
import 'common.dart';

const _green = Color(0xFF16A34A);
const _red = Color(0xFFDC2626);
const _amber = Color(0xFFCA8A04);

/// Warna, ikon dan teks bagi keputusan semakan tampering.
({Color color, Color bg, IconData icon, String title, String subtitle}) verdictStyle(ChainReport? r, {String? error}) {
  if (r == null) {
    return (
      color: Colors.grey.shade700,
      bg: Colors.grey.shade100,
      icon: Icons.cloud_off_rounded,
      title: 'Blockchain check unavailable',
      subtitle: error ?? 'The blockchain network could not be reached. Try again later.',
    );
  }
  if (r.tampered) {
    return (
      color: _red,
      bg: const Color(0xFFFEF2F2),
      icon: Icons.gpp_bad_rounded,
      title: 'TAMPERED',
      subtitle: 'The database no longer matches the blockchain record. Do not trust these details.',
    );
  }
  if (r.passed) {
    return (
      color: _green,
      bg: const Color(0xFFF0FDF4),
      icon: Icons.verified_user_rounded,
      title: 'Tamper check passed',
      subtitle: 'Every detail matches the record on the HAFA blockchain.',
    );
  }
  if (r.notOnChain) {
    return (
      color: _amber,
      bg: const Color(0xFFFEFCE8),
      icon: Icons.hourglass_empty_rounded,
      title: 'Not on the blockchain yet',
      subtitle: r.message,
    );
  }
  return (
    color: Colors.grey.shade700,
    bg: Colors.grey.shade100,
    icon: Icons.link_off_rounded,
    title: 'Blockchain not enabled',
    subtitle: r.message.isEmpty ? 'This server does not use the blockchain.' : r.message,
  );
}

/// Kad keputusan semakan tampering: keputusan, senarai semakan dan medan yang diubah.
class TamperCheckCard extends StatelessWidget {
  const TamperCheckCard({super.key, required this.report, this.error, this.onRetry, this.showChecks = true});
  final ChainReport? report;
  final String? error;
  final VoidCallback? onRetry;

  /// false = papar semakan yang GAGAL sahaja (paparan ringkas).
  final bool showChecks;

  @override
  Widget build(BuildContext context) {
    final r = report;
    final v = verdictStyle(r, error: error);
    final checks = r == null ? const <ChainCheck>[] : (showChecks ? r.checks : r.failedChecks);
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: v.bg,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: v.color.o(0.45), width: r?.tampered == true ? 2 : 1),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Icon(v.icon, size: 34, color: v.color),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(v.title,
                  style: TextStyle(
                    fontWeight: FontWeight.w800,
                    fontSize: r?.tampered == true ? 20 : 16,
                    letterSpacing: r?.tampered == true ? 1.2 : 0,
                    color: v.color,
                  )),
              const SizedBox(height: 2),
              Text(v.subtitle, style: TextStyle(fontSize: 12.5, height: 1.4, color: Colors.grey.shade800)),
            ]),
          ),
        ]),
        if (r != null && r.registration != null && !r.tampered) ...[
          const SizedBox(height: 8),
          Text('Checked against block #${r.checkedAtBlock} · ${r.events.length} blockchain transaction(s)',
              style: TextStyle(fontSize: 11.5, color: Colors.grey.shade600)),
        ],
        if (r != null && r.changedFields.isNotEmpty) ...[
          const SizedBox(height: 14),
          Text('CHANGED AFTER BLOCKCHAIN REGISTRATION',
              style: TextStyle(fontSize: 10.5, letterSpacing: 1.1, fontWeight: FontWeight.w700, color: v.color)),
          const SizedBox(height: 6),
          for (final f in r.changedFields) _ChangedFieldTile(field: f),
        ],
        if (checks.isNotEmpty) ...[
          const SizedBox(height: 10),
          for (final c in checks) _CheckTile(check: c),
        ],
        if (r == null && onRetry != null) ...[
          const SizedBox(height: 10),
          SizedBox(
            width: 160,
            child: AppButton(label: 'Try again', icon: Icons.refresh_rounded, style: BtnStyle.outline, onPressed: onRetry),
          ),
        ],
      ]),
    );
  }
}

class _CheckTile extends StatelessWidget {
  const _CheckTile({required this.check});
  final ChainCheck check;

  @override
  Widget build(BuildContext context) {
    final ok = check.ok;
    final color = ok == true ? _green : ok == false ? _red : Colors.grey.shade500;
    final icon = ok == true ? Icons.check_circle_rounded : ok == false ? Icons.cancel_rounded : Icons.remove_circle_outline_rounded;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Icon(icon, size: 19, color: color),
        const SizedBox(width: 9),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(check.label, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13.5, color: HC.teak)),
            if (check.detail.isNotEmpty)
              Text(check.detail, style: TextStyle(fontSize: 11.5, height: 1.35, color: Colors.grey.shade700)),
          ]),
        ),
      ]),
    );
  }
}

class _ChangedFieldTile extends StatelessWidget {
  const _ChangedFieldTile({required this.field});
  final ChangedField field;

  @override
  Widget build(BuildContext context) {
    TextStyle label(Color c) => TextStyle(fontSize: 10.5, fontWeight: FontWeight.w700, color: c, letterSpacing: 0.6);
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(10), border: Border.all(color: _red.o(0.25))),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(field.label, style: const TextStyle(fontWeight: FontWeight.w800, color: HC.teak)),
        const SizedBox(height: 6),
        Text('ORIGINAL (BLOCKCHAIN)', style: label(_green)),
        Text(field.blockchain.isEmpty ? '(empty)' : field.blockchain, style: const TextStyle(fontSize: 13, color: HC.teak)),
        const SizedBox(height: 6),
        Text('DATABASE NOW', style: label(_red)),
        Text(field.database.isEmpty ? '(empty)' : field.database,
            style: const TextStyle(fontSize: 13, color: _red, fontWeight: FontWeight.w600)),
      ]),
    );
  }
}
