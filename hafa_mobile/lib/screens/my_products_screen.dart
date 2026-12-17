import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';

import '../core/theme.dart';
import '../state/app_state.dart';
import '../widgets/common.dart';

/// Produk yang dimiliki sekarang oleh akaun ini (selepas dibeli / dipindah milik).
class MyProductsScreen extends StatelessWidget {
  const MyProductsScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final app = context.watch<AppState>();
    final owned = app.myOwnedProducts;
    return Scaffold(
      appBar: AppBar(title: const Text('My Collection')),
      body: RefreshIndicator(
        color: HC.emerald,
        onRefresh: app.loadProducts,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.all(16),
          children: [
            if (!app.isServerAccount)
              AppCard(child: Text('Log in with a HAFA account to own and receive heritage products.',
                  style: TextStyle(color: Colors.grey.shade700)))
            else if (owned.isEmpty)
              AppCard(child: Text('You do not own any products yet. When an artisan sells you a product, '
                  'they transfer it to your account email and it appears here.',
                  style: TextStyle(color: Colors.grey.shade700, height: 1.4)))
            else
              for (final p in owned)
                Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: AppCard(
                    padding: const EdgeInsets.all(10),
                    onTap: () => context.push('/product/${Uri.encodeComponent(p.id)}'),
                    child: Row(children: [
                      SizedBox(
                        width: 64,
                        height: 64,
                        child: ClipRRect(
                            borderRadius: BorderRadius.circular(10),
                            child: AppNetworkImage(p.images.isNotEmpty ? p.images.first : null)),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text(p.name, maxLines: 1, overflow: TextOverflow.ellipsis,
                              style: const TextStyle(fontWeight: FontWeight.w700, color: HC.emeraldDark)),
                          const SizedBox(height: 2),
                          Text('${p.heritagePassportNumber}  -  ${p.supplyStage}', maxLines: 1, overflow: TextOverflow.ellipsis,
                              style: TextStyle(fontSize: 12.5, color: Colors.grey.shade700)),
                          const SizedBox(height: 6),
                          VerificationBadge(status: p.status),
                        ]),
                      ),
                      const Icon(Icons.chevron_right_rounded, color: HC.emerald),
                    ]),
                  ),
                ),
          ],
        ),
      ),
    );
  }
}
