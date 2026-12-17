import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../core/theme.dart';
import '../core/utils.dart';
import '../models/app_user.dart';
import '../services/api_service.dart';
import '../state/app_state.dart';
import '../widgets/common.dart';

/// Admin: urus akaun pengguna — sahkan artisan, aktif/nyahaktif akaun, tukar peranan.
class AdminUsersScreen extends StatefulWidget {
  const AdminUsersScreen({super.key});

  @override
  State<AdminUsersScreen> createState() => _AdminUsersScreenState();
}

class _AdminUsersScreenState extends State<AdminUsersScreen> {
  UserRole? _filter = UserRole.artisan;
  final _search = TextEditingController();
  List<AppUser> _users = [];
  bool _loading = true;
  String? _error;
  final Set<String> _busy = {};

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    final app = context.read<AppState>();
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final token = app.token;
      if (token == null) throw ApiException('Please log in with an administrator account.');
      final users = await app.api.adminUsers(token, role: _filter, q: _search.text);
      if (!mounted) return;
      setState(() => _users = users);
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _update(AppUser u, {bool? artisanVerified, bool? active, UserRole? role}) async {
    final app = context.read<AppState>();
    final token = app.token;
    if (token == null) return;
    setState(() => _busy.add(u.id));
    try {
      final fresh = await app.api.adminUpdateUser(token, u.id, artisanVerified: artisanVerified, active: active, role: role);
      if (!mounted) return;
      setState(() {
        final i = _users.indexWhere((e) => e.id == u.id);
        // Kekalkan productCount (PATCH tidak memulangkannya)
        if (i >= 0) {
          _users[i] = AppUser(
            id: fresh.id,
            name: fresh.name,
            email: fresh.email,
            joinedDate: fresh.joinedDate,
            role: fresh.role,
            active: fresh.active,
            artisanVerified: fresh.artisanVerified,
            productCount: u.productCount,
          );
        }
      });
      // Lencana "Verified Artisan" pada produk berubah -> muat semula senarai produk
      if (artisanVerified != null) await app.loadProducts();
      if (mounted) showMsg(context, 'Updated ${fresh.name}');
    } catch (e) {
      if (mounted) showMsg(context, e.toString());
    } finally {
      if (mounted) setState(() => _busy.remove(u.id));
    }
  }

  Future<void> _confirmDeactivate(AppUser u) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(u.active ? 'Deactivate account?' : 'Reactivate account?'),
        content: Text(u.active
            ? '${u.name} will be logged out and will not be able to sign in until reactivated.'
            : '${u.name} will be able to sign in again.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text(u.active ? 'Deactivate' : 'Reactivate')),
        ],
      ),
    );
    if (ok == true) await _update(u, active: !u.active);
  }

  Future<void> _changeRole(AppUser u) async {
    final role = await showDialog<UserRole>(
      context: context,
      builder: (ctx) => SimpleDialog(
        title: Text('Role for ${u.name}'),
        children: [
          for (final r in UserRole.values)
            SimpleDialogOption(
              onPressed: () => Navigator.pop(ctx, r),
              child: Row(children: [
                Icon(r == u.role ? Icons.radio_button_checked : Icons.radio_button_off, color: HC.emerald, size: 20),
                const SizedBox(width: 10),
                Text(r.label),
              ]),
            ),
        ],
      ),
    );
    if (role != null && role != u.role) await _update(u, role: role);
  }

  @override
  Widget build(BuildContext context) {
    final me = context.watch<AppState>().userId;
    return Scaffold(
      appBar: AppBar(title: const Text('Manage Users')),
      body: RefreshIndicator(
        color: HC.emerald,
        onRefresh: _load,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.all(16),
          children: [
            TextField(
              controller: _search,
              textInputAction: TextInputAction.search,
              onSubmitted: (_) => _load(),
              decoration: InputDecoration(
                hintText: 'Search name or email',
                prefixIcon: const Icon(Icons.search_rounded, color: HC.emerald),
                filled: true,
                fillColor: Colors.white,
                border: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: const BorderSide(color: HC.creamDark)),
                enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: const BorderSide(color: HC.creamDark)),
              ),
            ),
            const SizedBox(height: 10),
            Wrap(spacing: 8, children: [
              for (final f in <UserRole?>[UserRole.artisan, UserRole.consumer, UserRole.administrator, null])
                ChoiceChip(
                  label: Text(f == null ? 'All' : f.label),
                  selected: _filter == f,
                  onSelected: (_) {
                    setState(() => _filter = f);
                    _load();
                  },
                ),
            ]),
            const SizedBox(height: 14),
            if (_loading)
              const Padding(padding: EdgeInsets.all(40), child: Center(child: CircularProgressIndicator()))
            else if (_error != null)
              AppCard(child: Text(_error!, style: const TextStyle(color: Color(0xFFDC2626))))
            else if (_users.isEmpty)
              AppCard(child: Text('No accounts found.', style: TextStyle(color: Colors.grey.shade700)))
            else
              for (final u in _users) _userCard(u, isMe: u.id == me),
          ],
        ),
      ),
    );
  }

  Widget _userCard(AppUser u, {required bool isMe}) {
    final busy = _busy.contains(u.id);
    final isArtisan = u.role == UserRole.artisan;
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: AppCard(
        color: u.active ? null : Colors.grey.shade200,
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(isMe ? '${u.name} (you)' : u.name,
                    style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15, color: HC.emeraldDark)),
                const SizedBox(height: 2),
                Text(u.email, style: TextStyle(fontSize: 12.5, color: Colors.grey.shade700)),
                const SizedBox(height: 2),
                Text('Joined ${u.joinedDate}${isArtisan ? '  -  ${u.productCount} product(s)' : ''}',
                    style: TextStyle(fontSize: 12, color: Colors.grey.shade600)),
              ]),
            ),
            if (busy) const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)),
          ]),
          const SizedBox(height: 8),
          Wrap(spacing: 6, runSpacing: 6, children: [
            _pill(u.role.label, HC.emerald),
            if (isArtisan)
              u.artisanVerified
                  ? _pill('Verified Artisan', const Color(0xFF16A34A))
                  : _pill('Awaiting Verification', const Color(0xFFCA8A04)),
            if (!u.active) _pill('Deactivated', const Color(0xFFDC2626)),
          ]),
          const SizedBox(height: 6),
          Wrap(spacing: 4, children: [
            if (isArtisan)
              TextButton.icon(
                onPressed: busy ? null : () => _update(u, artisanVerified: !u.artisanVerified),
                icon: Icon(u.artisanVerified ? Icons.remove_moderator_outlined : Icons.verified_rounded, size: 18),
                label: Text(u.artisanVerified ? 'Revoke verification' : 'Verify artisan'),
              ),
            if (!isMe)
              TextButton.icon(
                onPressed: busy ? null : () => _changeRole(u),
                icon: const Icon(Icons.manage_accounts_rounded, size: 18),
                label: const Text('Change role'),
              ),
            if (!isMe)
              TextButton.icon(
                onPressed: busy ? null : () => _confirmDeactivate(u),
                style: TextButton.styleFrom(foregroundColor: u.active ? const Color(0xFFDC2626) : HC.emerald),
                icon: Icon(u.active ? Icons.block_rounded : Icons.check_circle_outline_rounded, size: 18),
                label: Text(u.active ? 'Deactivate' : 'Reactivate'),
              ),
          ]),
        ]),
      ),
    );
  }

  Widget _pill(String text, Color c) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
        decoration: BoxDecoration(color: c.o(0.12), borderRadius: BorderRadius.circular(20)),
        child: Text(text, style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, color: c)),
      );
}
