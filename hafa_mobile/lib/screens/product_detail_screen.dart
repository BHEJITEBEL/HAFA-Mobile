import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';

import '../core/constants.dart';
import '../core/theme.dart';
import '../core/utils.dart';
import '../models/product.dart';
import '../services/api_service.dart';
import '../state/app_state.dart';
import '../widgets/common.dart';
import '../widgets/review_actions.dart';

class ProductDetailScreen extends StatelessWidget {
  const ProductDetailScreen({super.key, required this.productKey});
  final String productKey;

  @override
  Widget build(BuildContext context) {
    return ProductLoader(
      productKey: productKey,
      builder: (context, product) => _ProductDetailView(product: product),
    );
  }
}

class _ProductDetailView extends StatefulWidget {
  const _ProductDetailView({required this.product});
  final Product product;

  @override
  State<_ProductDetailView> createState() => _ProductDetailViewState();
}

class _ProductDetailViewState extends State<_ProductDetailView> {
  int _page = 0;

  bool _busy = false;

  Future<void> _addStage(Product p) async {
    final options = SupplyStages.nextAfter(p.supplyStage);
    if (options.isEmpty) {
      showMsg(context, 'All manual stages are recorded. Transfer ownership to record the sale.');
      return;
    }
    final result = await showDialog<(String, String)>(
      context: context,
      builder: (_) => _AddStageDialog(options: options),
    );
    if (result == null || !mounted) return;
    setState(() => _busy = true);
    try {
      await context.read<AppState>().addStage(p, result.$1, result.$2);
      if (mounted) showMsg(context, 'Stage "${result.$1}" recorded');
    } on ApiException catch (e) {
      if (mounted) showMsg(context, e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _transfer(Product p) async {
    final email = await showDialog<String>(context: context, builder: (_) => _TransferDialog(product: p));
    if (email == null || !mounted) return;
    setState(() => _busy = true);
    try {
      final updated = await context.read<AppState>().transferProduct(p, email);
      if (mounted) showMsg(context, 'Ownership transferred to ${updated.ownerName}');
    } on ApiException catch (e) {
      if (mounted) showMsg(context, e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final app = context.watch<AppState>();
    // Guna versi terkini dari AppState (selepas tambah peringkat / pindah milik)
    final p = app.findProduct(widget.product.id) ?? widget.product;
    final images = p.images;
    return Scaffold(
      body: CustomScrollView(slivers: [
        SliverAppBar(
          pinned: true,
          expandedHeight: 320,
          backgroundColor: HC.emerald,
          foregroundColor: Colors.white,
          leading: Container(
            margin: const EdgeInsets.all(8),
            decoration: BoxDecoration(color: Colors.black.o(0.4), shape: BoxShape.circle),
            child: IconButton(
              padding: EdgeInsets.zero,
              constraints: const BoxConstraints(),
              icon: const Icon(Icons.arrow_back_rounded, color: Colors.white),
              onPressed: () => goBack(context, fallback: '/explore'),
            ),
          ),
          flexibleSpace: FlexibleSpaceBar(
            background: Stack(fit: StackFit.expand, children: [
              if (images.isEmpty)
                const AppNetworkImage(null)
              else
                PageView.builder(
                  itemCount: images.length,
                  onPageChanged: (i) => setState(() => _page = i),
                  itemBuilder: (_, i) => AppNetworkImage(images[i]),
                ),
              if (images.length > 1)
                Positioned(
                  bottom: 12,
                  left: 0,
                  right: 0,
                  child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                    for (var i = 0; i < images.length; i++)
                      AnimatedContainer(
                        duration: const Duration(milliseconds: 200),
                        margin: const EdgeInsets.symmetric(horizontal: 3),
                        width: i == _page ? 20 : 7,
                        height: 7,
                        decoration: BoxDecoration(
                          color: i == _page ? HC.gold : Colors.white.o(0.7),
                          borderRadius: BorderRadius.circular(4),
                        ),
                      ),
                  ]),
                ),
            ]),
          ),
        ),
        SliverToBoxAdapter(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              VerificationBadge(status: p.status, large: true),
              const SizedBox(height: 12),
              Text(p.name, style: heading(26, height: 1.2)),
              const SizedBox(height: 6),
              Text(p.price, style: heading(24, color: HC.goldDark)),
              const SizedBox(height: 12),
              Text(p.description, style: TextStyle(fontSize: 14.5, color: Colors.grey.shade800, height: 1.55)),
              const SizedBox(height: 14),
              AppCard(
                child: Column(children: [
                  InfoRow(icon: Icons.person_outline_rounded, label: 'Artisan', value: '${p.artisan.name}\n${p.artisan.experience} experience'),
                  InfoRow(icon: Icons.place_outlined, label: 'Location', value: p.artisan.location),
                  InfoRow(icon: Icons.calendar_today_outlined, label: 'Production Date', value: p.productionDate),
                  InfoRow(icon: Icons.inventory_2_outlined, label: 'Materials', value: p.materials.join(', ')),
                ]),
              ),
              const SizedBox(height: 16),
              AppButton(
                label: 'View Heritage Passport',
                icon: Icons.description_rounded,
                onPressed: () => context.push('/heritage-passport/${Uri.encodeComponent(p.id)}'),
              ),
              const SizedBox(height: 10),
              AppButton(
                label: 'Verify Product',
                icon: Icons.qr_code_2_rounded,
                style: BtnStyle.gold,
                onPressed: () => context.push('/qr-verify/${Uri.encodeComponent(p.id)}'),
              ),
              const SizedBox(height: 10),
              AppButton(
                label: 'Blockchain Record & Tamper Check',
                icon: Icons.link_rounded,
                style: BtnStyle.outline,
                onPressed: () => context.push('/blockchain/${Uri.encodeComponent(p.id)}'),
              ),
              // ---- Admin: Lulus / Tolak (ditulis ke blockchain) ----
              if (app.isAdmin && !p.isRejected) ...[
                const SizedBox(height: 14),
                ReviewCard(product: p),
              ],

              // ---- Cerita ----
              const SizedBox(height: 28),
              Text('The Story Behind This Craft', style: heading(21)),
              const SizedBox(height: 10),
              AppCard(
                color: HC.cream,
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(p.culturalSignificance, style: const TextStyle(fontSize: 14.5, height: 1.6, color: HC.teak)),
                  const SizedBox(height: 14),
                  Text('Production Method', style: heading(16, color: HC.emerald)),
                  const SizedBox(height: 4),
                  Text(p.productionMethod, style: TextStyle(fontSize: 14, height: 1.5, color: Colors.grey.shade800)),
                ]),
              ),

              // ---- Artisan ----
              const SizedBox(height: 28),
              Text('Meet the Artisan', style: heading(21)),
              const SizedBox(height: 10),
              AppCard(
                child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Container(
                    width: 64,
                    height: 64,
                    decoration: const BoxDecoration(gradient: HC.gradient, shape: BoxShape.circle),
                    child: const Icon(Icons.person_rounded, color: HC.gold, size: 34),
                  ),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(p.artisan.name, style: heading(17)),
                      const SizedBox(height: 4),
                      Text(p.artisan.bio, style: TextStyle(fontSize: 13.5, color: Colors.grey.shade700, height: 1.45)),
                      const SizedBox(height: 10),
                      Wrap(spacing: 14, runSpacing: 6, children: [
                        p.artisan.verified
                            ? _tag(Icons.check_circle_rounded, 'Verified Artisan', const Color(0xFF16A34A))
                            : _tag(Icons.hourglass_top_rounded, 'Artisan Not Yet Verified', const Color(0xFFCA8A04)),
                        _tag(Icons.schedule_rounded, '${p.artisan.experience} Experience', HC.emerald),
                      ]),
                    ]),
                  ),
                ]),
              ),

              // ---- Pemilikan & rantaian bekalan ----
              const SizedBox(height: 28),
              Text('Ownership & Supply Chain', style: heading(21)),
              const SizedBox(height: 10),
              _SupplyChainCard(product: p),
              if (app.canAddStage(p) && !p.isRejected && p.supplyStage != 'Sold') ...[
                const SizedBox(height: 10),
                AppButton(
                  label: 'Add Supply Chain Stage',
                  icon: Icons.add_road_rounded,
                  style: BtnStyle.outline,
                  loading: _busy,
                  onPressed: _busy ? null : () => _addStage(p),
                ),
              ],
              if (app.canTransfer(p)) ...[
                const SizedBox(height: 10),
                AppButton(
                  label: p.supplyStage == 'Sold' ? 'Transfer Ownership' : 'Sell / Transfer Ownership',
                  icon: Icons.swap_horiz_rounded,
                  style: BtnStyle.gold,
                  loading: _busy,
                  onPressed: _busy ? null : () => _transfer(p),
                ),
              ] else if (app.isOwner(p) && !p.isVerified) ...[
                const SizedBox(height: 8),
                Text('Ownership can be transferred once the Heritage Authority verifies this product.',
                    style: TextStyle(fontSize: 12.5, color: Colors.grey.shade600)),
              ],

              // ---- Provenance ----
              const SizedBox(height: 28),
              Text('Provenance Timeline', style: heading(21)),
              const SizedBox(height: 14),
              for (var i = 0; i < p.provenanceTimeline.length; i++)
                _TimelineTile(event: p.provenanceTimeline[i], isLast: i == p.provenanceTimeline.length - 1),
              const SizedBox(height: 20),
            ]),
          ),
        ),
      ]),
    );
  }

  Widget _tag(IconData icon, String text, Color color) => Row(mainAxisSize: MainAxisSize.min, children: [
        Icon(icon, size: 16, color: color),
        const SizedBox(width: 5),
        Text(text, style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: color)),
      ]);
}

class _TimelineTile extends StatelessWidget {
  const _TimelineTile({required this.event, required this.isLast});
  final ProvenanceEvent event;
  final bool isLast;

  @override
  Widget build(BuildContext context) {
    final ok = event.verified;
    return IntrinsicHeight(
      child: Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        SizedBox(
          width: 44,
          child: Column(children: [
            Container(
              width: 38,
              height: 38,
              decoration: BoxDecoration(color: ok ? const Color(0xFFDCFCE7) : Colors.grey.shade200, shape: BoxShape.circle),
              child: Icon(Icons.check_circle_rounded, size: 22, color: ok ? const Color(0xFF22C55E) : Colors.grey.shade400),
            ),
            if (!isLast) Expanded(child: Container(width: 2, color: HC.gold.o(0.45))),
          ]),
        ),
        const SizedBox(width: 10),
        Expanded(
          child: Padding(
            padding: const EdgeInsets.only(bottom: 18),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(event.event, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15, color: HC.emeraldDark)),
              const SizedBox(height: 2),
              Text('${event.date} at ${event.timestamp}', style: TextStyle(fontSize: 12.5, color: Colors.grey.shade600)),
              const SizedBox(height: 2),
              Text.rich(TextSpan(style: TextStyle(fontSize: 12.5, color: Colors.grey.shade700), children: [
                const TextSpan(text: 'Responsible: '),
                TextSpan(text: event.responsible, style: const TextStyle(fontWeight: FontWeight.w600, color: HC.emerald)),
              ])),
              if (event.note.isNotEmpty) ...[
                const SizedBox(height: 2),
                Text(event.note, style: TextStyle(fontSize: 12.5, color: Colors.grey.shade700, fontStyle: FontStyle.italic)),
              ],
            ]),
          ),
        ),
      ]),
    );
  }
}

/// Kad kemajuan rantaian bekalan + pemilik semasa.
class _SupplyChainCard extends StatelessWidget {
  const _SupplyChainCard({required this.product});
  final Product product;

  @override
  Widget build(BuildContext context) {
    final p = product;
    final current = SupplyStages.indexOf(p.supplyStage);
    return AppCard(
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        InfoRow(icon: Icons.person_pin_rounded, label: 'Current Owner', value: p.ownerName),
        InfoRow(icon: Icons.route_rounded, label: 'Current Stage', value: p.supplyStage),
        const SizedBox(height: 10),
        ClipRRect(
          borderRadius: BorderRadius.circular(6),
          child: LinearProgressIndicator(
            value: current / (SupplyStages.all.length - 1),
            minHeight: 8,
            color: HC.emerald,
            backgroundColor: HC.creamDark,
          ),
        ),
        const SizedBox(height: 10),
        Wrap(spacing: 6, runSpacing: 6, children: [
          for (var i = 1; i < SupplyStages.all.length; i++)
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
              decoration: BoxDecoration(
                color: i <= current ? HC.emerald.o(0.12) : Colors.grey.shade100,
                borderRadius: BorderRadius.circular(20),
              ),
              child: Text(SupplyStages.all[i],
                  style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w600,
                      color: i <= current ? HC.emerald : Colors.grey.shade500)),
            ),
        ]),
      ]),
    );
  }
}

class _AddStageDialog extends StatefulWidget {
  const _AddStageDialog({required this.options});
  final List<String> options;

  @override
  State<_AddStageDialog> createState() => _AddStageDialogState();
}

class _AddStageDialogState extends State<_AddStageDialog> {
  late String _stage = widget.options.first;
  final _note = TextEditingController();

  @override
  void dispose() {
    _note.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Add Supply Chain Stage'),
      content: Column(mainAxisSize: MainAxisSize.min, children: [
        DropdownButtonFormField<String>(
          initialValue: _stage,
          isExpanded: true,
          decoration: const InputDecoration(labelText: 'Stage'),
          items: [for (final s in widget.options) DropdownMenuItem(value: s, child: Text(s))],
          onChanged: (v) => setState(() => _stage = v ?? _stage),
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _note,
          maxLength: 300,
          maxLines: 2,
          decoration: const InputDecoration(labelText: 'Note (optional)', hintText: 'e.g. Silk thread from Kuala Terengganu'),
        ),
        Text('Stages can only move forward and cannot be edited later.',
            style: TextStyle(fontSize: 12, color: Colors.grey.shade600)),
      ]),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        FilledButton(onPressed: () => Navigator.pop(context, (_stage, _note.text.trim())), child: const Text('Record')),
      ],
    );
  }
}

class _TransferDialog extends StatefulWidget {
  const _TransferDialog({required this.product});
  final Product product;

  @override
  State<_TransferDialog> createState() => _TransferDialogState();
}

class _TransferDialogState extends State<_TransferDialog> {
  final _email = TextEditingController();
  String? _error;

  @override
  void dispose() {
    _email.dispose();
    super.dispose();
  }

  void _submit() {
    final e = _email.text.trim().toLowerCase();
    if (!RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$').hasMatch(e)) {
      setState(() => _error = 'Enter a valid email');
      return;
    }
    Navigator.pop(context, e);
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Transfer Ownership'),
      content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text('Enter the email of the new owner\'s HAFA account. This is recorded permanently in the ownership history of "${widget.product.name}".',
            style: const TextStyle(fontSize: 13.5, height: 1.4)),
        const SizedBox(height: 10),
        TextField(
          controller: _email,
          keyboardType: TextInputType.emailAddress,
          autofocus: true,
          onSubmitted: (_) => _submit(),
          decoration: InputDecoration(labelText: 'New owner email', errorText: _error),
        ),
      ]),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        FilledButton(onPressed: _submit, child: const Text('Transfer')),
      ],
    );
  }
}
