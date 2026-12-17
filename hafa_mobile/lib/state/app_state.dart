import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../core/config.dart';
import '../core/utils.dart';
import '../models/app_user.dart';
import '../models/product.dart';
import '../services/api_service.dart';

const _kUser = 'hafa-user';
const _kRole = 'hafa-role';
const _kServer = 'hafa-server-url';
const _kCache = 'hafa-products-cache';
const _kToken = 'hafa-auth-token';

/// Ganti AppContext.js (React). Menyimpan pengguna, peranan dan senarai produk.
class AppState extends ChangeNotifier {
  AppState(SharedPreferences prefs)
      : _prefs = prefs,
        api = ApiService(prefs.getString(_kServer) ?? ApiConfig.defaultServerUrl);

  final SharedPreferences _prefs;
  final ApiService api;

  AppUser? user;
  UserRole role = UserRole.consumer;

  List<Product> products = [];
  bool productsLoading = true;
  String? productsError;

  /// true jika senarai dipaparkan daripada cache kerana server tidak dapat dicapai.
  bool usingCache = false;

  bool get isAuthenticated => user != null;
  String get serverUrl => api.serverUrl;

  Future<void> init() async {
    final savedUser = _prefs.getString(_kUser);
    if (savedUser != null) {
      try {
        user = AppUser.fromJson(Map<String, dynamic>.from(jsonDecode(savedUser) as Map));
      } catch (_) {
        user = null;
      }
    }
    role = parseRole(_prefs.getString(_kRole));
    // Sesi "demo" lama (tiada token & bukan tetamu) tidak lagi disokong -> log keluar
    if (user != null && token == null && !user!.isGuest) {
      user = null;
      await _prefs.remove(_kUser);
    }
    if (user?.isGuest ?? false) role = UserRole.consumer;
    unawaited(loadProducts());
    unawaited(_checkSession());
  }

  /// Token JWT akaun server (null untuk tetamu).
  String? get token => _prefs.getString(_kToken);

  /// Log masuk dengan akaun server — peranan ditetapkan oleh server, tidak boleh ditukar dalam aplikasi.
  bool get isServerAccount => user != null && token != null;

  /// Tetamu sentiasa sebagai Consumer.
  Future<void> continueAsGuest() async {
    role = UserRole.consumer;
    await _prefs.setString(_kRole, role.value);
    await login(AppUser(
      name: 'Guest User',
      email: 'guest@hafa.my',
      joinedDate: formatDate(DateTime.now()),
      isGuest: true,
    ));
  }

  /// Jika token sudah tamat atau akaun dipadam, log keluar. Ralat rangkaian diabaikan (kekal log masuk luar talian).
  Future<void> _checkSession() async {
    final t = token;
    if (t == null || user == null) return;
    try {
      final (fresh, freshRole) = await api.me(t);
      user = fresh;
      role = freshRole; // peranan sentiasa ikut server (cth. selepas dinaikkan menjadi admin)
      await _prefs.setString(_kUser, jsonEncode(fresh.toJson()));
      await _prefs.setString(_kRole, freshRole.value);
      notifyListeners();
    } on ApiException catch (e) {
      if (e.isUnauthorized) await logout();
    } catch (_) {}
  }

  /// Tarik semula produk + status akaun (cth. selepas admin mengesahkan artisan).
  Future<void> refreshAll() => Future.wait([loadProducts(), _checkSession()]);

  // ---------- Produk ----------

  Future<void> loadProducts() async {
    productsLoading = true;
    productsError = null;
    notifyListeners();
    try {
      final list = await api.getProducts();
      products = list;
      usingCache = false;
      await _prefs.setString(_kCache, jsonEncode(list.map((p) => p.toJson()).toList()));
    } on ApiException catch (e) {
      productsError = e.message;
      _loadCache();
    } catch (e) {
      productsError = e.toString();
      _loadCache();
    }
    productsLoading = false;
    notifyListeners();
  }

  void _loadCache() {
    final cached = _prefs.getString(_kCache);
    if (cached == null) return;
    try {
      final list = jsonDecode(cached) as List;
      products = list.map((e) => Product.fromJson(Map<String, dynamic>.from(e as Map))).toList();
      usingCache = products.isNotEmpty;
    } catch (_) {}
  }

  Product? findProduct(String key) {
    final k = key.trim().toLowerCase();
    if (k.isEmpty) return null;
    for (final p in products) {
      if (p.id.toLowerCase() == k || p.verificationId.toLowerCase() == k) return p;
    }
    return null;
  }

  /// Cari tempatan dahulu, kemudian tanya server. null = tidak wujud (404).
  Future<Product?> resolveProduct(String key) async {
    final local = findProduct(key);
    if (local != null) return local;
    try {
      return await api.getProduct(key);
    } on ApiException catch (e) {
      if (e.isNotFound) return null;
      rethrow;
    }
  }

  /// Untuk PENGESAHAN: sentiasa ambil data terkini dari server (bukan cache), supaya apa yang
  /// dipaparkan ialah apa yang dibandingkan dengan blockchain. Cache hanya jika luar talian.
  /// null = tidak wujud dalam pangkalan data (404).
  Future<Product?> fetchFreshProduct(String key) async {
    try {
      final p = await api.getProduct(key);
      _replace(p);
      return p;
    } on ApiException catch (e) {
      if (e.isNotFound) return null;
      final local = findProduct(key);
      if (local != null && e.statusCode == null) return local; // tiada sambungan
      rethrow;
    }
  }

  /// Admin akaun server (Pihak Berkuasa Warisan).
  bool get isAdmin => isServerAccount && role == UserRole.administrator;

  /// Carian longgar (nama / ID / nombor passport) untuk "Manual Lookup".
  Product? searchProduct(String q) {
    final k = q.trim().toLowerCase();
    if (k.isEmpty) return null;
    final exact = findProduct(k);
    if (exact != null) return exact;
    for (final p in products) {
      if (p.heritagePassportNumber.toLowerCase() == k ||
          p.id.toLowerCase().contains(k) ||
          p.verificationId.toLowerCase().contains(k) ||
          p.heritagePassportNumber.toLowerCase().contains(k) ||
          p.name.toLowerCase().contains(k)) {
        return p;
      }
    }
    return null;
  }

  /// Token akaun server, atau ralat jelas jika pengguna tetamu.
  String _requireToken() {
    final t = token;
    if (t == null) throw ApiException('Please log in with a HAFA account first.', statusCode: 401);
    return t;
  }

  /// Muat naik gambar ke server (akaun artisan / admin sahaja).
  Future<String> uploadImage(Uint8List bytes, String mime) => api.uploadImage(_requireToken(), bytes, mime);

  /// Daftar produk di server, kemudian masukkan ke senarai tempatan.
  Future<Product> registerProduct(Map<String, dynamic> body) async {
    final created = await api.createProduct(_requireToken(), body);
    _replace(created);
    return created;
  }

  /// Ganti (atau tambah) produk dalam senarai tempatan selepas server mengemas kininya.
  void _replace(Product p) {
    final i = products.indexWhere((e) => e.id == p.id);
    products = i < 0 ? [...products, p] : ([...products]..[i] = p);
    notifyListeners();
  }

  /// ID akaun server semasa ('' untuk tetamu).
  String get userId => isServerAccount ? user!.id : '';

  /// Produk yang didaftar oleh akaun ini (artisan).
  List<Product> get myRegisteredProducts =>
      userId.isEmpty ? const [] : products.where((p) => p.artisanUserId == userId).toList();

  /// Produk yang dimiliki sekarang oleh akaun ini.
  List<Product> get myOwnedProducts =>
      userId.isEmpty ? const [] : products.where((p) => p.currentOwnerId == userId).toList();

  bool isOwner(Product p) => userId.isNotEmpty && p.currentOwnerId == userId;

  /// Artisan pendaftar atau admin boleh menambah peringkat rantaian bekalan.
  bool canAddStage(Product p) =>
      isServerAccount && (role == UserRole.administrator || (userId.isNotEmpty && p.artisanUserId == userId));

  /// Pemilik semasa (atau admin) boleh pindah milik produk yang telah disahkan.
  bool canTransfer(Product p) => isServerAccount && p.isVerified && (isOwner(p) || role == UserRole.administrator);

  Future<Product> addStage(Product p, String stage, String note) async {
    final updated = await api.addStage(_requireToken(), p.id, stage, note);
    _replace(updated);
    return updated;
  }

  /// Admin: luluskan / tolak produk (ditulis ke blockchain oleh backend).
  Future<Product> setProductStatus(Product p, String status, String reason) async {
    final updated = await api.adminSetProductStatus(_requireToken(), p.id, status, reason);
    _replace(updated);
    return updated;
  }

  Future<Product> transferProduct(Product p, String toEmail) async {
    final updated = await api.transferProduct(_requireToken(), p.id, toEmail);
    _replace(updated);
    return updated;
  }

  // ---------- Sesi ----------

  /// Log masuk tempatan sahaja (tetamu) — tiada akaun server.
  Future<void> login(AppUser u) async {
    user = u;
    await _prefs.remove(_kToken);
    await _prefs.setString(_kUser, jsonEncode(u.toJson()));
    notifyListeners();
  }

  Future<void> _startSession(AuthResult r) async {
    user = r.user;
    role = r.role;
    await _prefs.setString(_kToken, r.token);
    await _prefs.setString(_kUser, jsonEncode(r.user.toJson()));
    await _prefs.setString(_kRole, r.role.value);
    notifyListeners();
  }

  /// Log masuk dengan akaun di server. Melempar [ApiException] jika gagal.
  Future<void> signIn(String email, String password) async => _startSession(await api.login(email, password));

  /// Daftar akaun baharu di server. Melempar [ApiException] jika gagal (cth. emel sudah wujud).
  Future<void> signUp({
    required String name,
    required String email,
    required String password,
    required UserRole role,
  }) async =>
      _startSession(await api.register(name: name, email: email, password: password, role: role));

  Future<void> logout() async {
    user = null;
    role = UserRole.consumer;
    await _prefs.remove(_kUser);
    await _prefs.remove(_kToken);
    await _prefs.setString(_kRole, role.value);
    notifyListeners();
  }

  Future<void> setServerUrl(String url) async {
    api.setServerUrl(url);
    await _prefs.setString(_kServer, api.serverUrl);
    notifyListeners();
    unawaited(loadProducts());
  }
}
