import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import '../core/config.dart';
import '../models/app_user.dart';
import '../models/chain_report.dart';
import '../models/product.dart';

/// Hasil log masuk / daftar: token JWT + pengguna.
class AuthResult {
  const AuthResult(this.token, this.user, this.role);
  final String token;
  final AppUser user;
  final UserRole role;
}

class ApiException implements Exception {
  ApiException(this.message, {this.statusCode});
  final String message;
  final int? statusCode;

  bool get isNotFound => statusCode == 404;
  bool get isUnauthorized => statusCode == 401;

  @override
  String toString() => message;
}

/// Klien REST untuk backend HAFA (Express + MongoDB).
class ApiService {
  ApiService(String serverUrl) : _serverUrl = normalize(serverUrl);

  String _serverUrl;
  String get serverUrl => _serverUrl;

  void setServerUrl(String url) => _serverUrl = normalize(url);

  /// "192.168.1.10:8001/" -> "http://192.168.1.10:8001"
  static String normalize(String url) {
    var u = url.trim();
    if (u.isEmpty) return ApiConfig.defaultServerUrl;
    if (!u.startsWith('http://') && !u.startsWith('https://')) u = 'http://$u';
    while (u.endsWith('/')) {
      u = u.substring(0, u.length - 1);
    }
    if (u.endsWith('/api')) u = u.substring(0, u.length - 4);
    return u;
  }

  /// Gambar produk disimpan sebagai laluan relatif (/uploads/x.jpg) atau URL penuh.
  String resolveUrl(String path) {
    if (path.startsWith('http://') || path.startsWith('https://')) return path;
    return '$_serverUrl${path.startsWith('/') ? '' : '/'}$path';
  }

  Uri _uri(String path) => Uri.parse('$_serverUrl/api$path');

  Future<http.Response> _send(Future<http.Response> Function() call) async {
    try {
      // 60 s: server percuma Render "tidur" dan perlukan ~30-50 s untuk bangun
      return await call().timeout(const Duration(seconds: 60));
    } on TimeoutException {
      throw ApiException('The server did not respond in time ($_serverUrl). It may be waking up — please try again.');
    } on SocketException {
      throw ApiException(
          'Cannot reach the HAFA server at $_serverUrl. Check your internet connection and the Server URL.');
    } on http.ClientException {
      throw ApiException('Cannot reach the HAFA server at $_serverUrl.');
    } on HandshakeException {
      throw ApiException('Secure connection to $_serverUrl failed.');
    }
  }

  dynamic _decode(http.Response res) {
    dynamic body;
    try {
      body = res.body.isEmpty ? null : jsonDecode(utf8.decode(res.bodyBytes));
    } catch (_) {
      body = null;
    }
    if (res.statusCode >= 200 && res.statusCode < 300) return body;
    final msg = body is Map && body['error'] != null ? body['error'].toString() : 'Server error (${res.statusCode})';
    throw ApiException(msg, statusCode: res.statusCode);
  }

  static const _json = {'Content-Type': 'application/json'};

  static Map<String, String> _bearer(String? token, {bool json = true}) => {
        if (json) 'Content-Type': 'application/json',
        if (token != null) 'Authorization': 'Bearer $token',
      };

  Product _product(dynamic data) {
    if (data is! Map) throw ApiException('Unexpected response from server');
    return Product.fromJson(Map<String, dynamic>.from(data));
  }

  AuthResult _authResult(dynamic data) {
    if (data is! Map || data['token'] is! String || data['user'] is! Map) {
      throw ApiException('Unexpected response from server');
    }
    final u = Map<String, dynamic>.from(data['user'] as Map);
    return AuthResult(data['token'] as String, AppUser.fromJson(u), parseRole(u['role']?.toString()));
  }

  Future<AuthResult> login(String email, String password) async {
    final res = await _send(() => http.post(
          _uri('/auth/login'),
          headers: _json,
          body: jsonEncode({'email': email, 'password': password}),
        ));
    return _authResult(_decode(res));
  }

  Future<AuthResult> register({
    required String name,
    required String email,
    required String password,
    required UserRole role,
  }) async {
    final res = await _send(() => http.post(
          _uri('/auth/register'),
          headers: _json,
          body: jsonEncode({'name': name, 'email': email, 'password': password, 'role': role.value}),
        ));
    return _authResult(_decode(res));
  }

  /// Semak token masih sah; pulangkan pengguna + peranan terkini dari server.
  /// Melempar [ApiException] (401) jika tamat tempoh.
  Future<(AppUser, UserRole)> me(String token) async {
    final res = await _send(() => http.get(_uri('/auth/me'), headers: {'Authorization': 'Bearer $token'}));
    final data = _decode(res);
    if (data is! Map || data['user'] is! Map) throw ApiException('Unexpected response from server');
    final u = Map<String, dynamic>.from(data['user'] as Map);
    return (AppUser.fromJson(u), parseRole(u['role']?.toString()));
  }

  Future<bool> ping() async {
    try {
      final res = await _send(() => http.get(_uri('/health')));
      return res.statusCode == 200;
    } on ApiException {
      return false;
    }
  }

  Future<List<Product>> getProducts() async {
    final res = await _send(() => http.get(_uri('/products')));
    final data = _decode(res);
    if (data is! List) throw ApiException('Unexpected response from server');
    return data.map((e) => Product.fromJson(Map<String, dynamic>.from(e as Map))).toList();
  }

  /// [key] = id (HP001) atau verificationId. Melempar [ApiException] (404) jika tiada.
  Future<Product> getProduct(String key) async {
    final res = await _send(() => http.get(_uri('/products/${Uri.encodeComponent(key)}')));
    final data = _decode(res);
    if (data is! Map) throw ApiException('Unexpected response from server');
    return Product.fromJson(Map<String, dynamic>.from(data));
  }

  /// Rekod blockchain sebenar + semakan tampering (awam). Melempar [ApiException]
  /// (404 tiada produk, 503 rangkaian blockchain tidak dapat dicapai).
  Future<ChainReport> getChainReport(String key) async {
    final res = await _send(() => http.get(_uri('/products/${Uri.encodeComponent(key)}/chain')));
    final data = _decode(res);
    if (data is! Map) throw ApiException('Unexpected response from server');
    return ChainReport.fromJson(Map<String, dynamic>.from(data));
  }

  /// Daftar produk (perlu token akaun artisan / admin).
  Future<Product> createProduct(String? token, Map<String, dynamic> body) async {
    final res = await _send(() => http.post(_uri('/products'), headers: _bearer(token), body: jsonEncode(body)));
    return _product(_decode(res));
  }

  /// Produk yang saya daftar atau miliki.
  Future<List<Product>> getMyProducts(String token) async {
    final res = await _send(() => http.get(_uri('/products/mine'), headers: _bearer(token, json: false)));
    final data = _decode(res);
    if (data is! List) throw ApiException('Unexpected response from server');
    return data.map((e) => Product.fromJson(Map<String, dynamic>.from(e as Map))).toList();
  }

  /// Rekod peringkat rantaian bekalan seterusnya.
  Future<Product> addStage(String token, String key, String stage, String note) async {
    final res = await _send(() => http.post(
          _uri('/products/${Uri.encodeComponent(key)}/stages'),
          headers: _bearer(token),
          body: jsonEncode({'stage': stage, 'note': note}),
        ));
    return _product(_decode(res));
  }

  /// Pindah milik produk kepada akaun lain (emel).
  Future<Product> transferProduct(String token, String key, String toEmail) async {
    final res = await _send(() => http.post(
          _uri('/products/${Uri.encodeComponent(key)}/transfer'),
          headers: _bearer(token),
          body: jsonEncode({'toEmail': toEmail}),
        ));
    return _product(_decode(res));
  }

  // ---------- Admin ----------

  Future<List<AppUser>> adminUsers(String token, {UserRole? role, String q = ''}) async {
    final params = {if (role != null) 'role': role.value, if (q.trim().isNotEmpty) 'q': q.trim()};
    final uri = _uri('/admin/users').replace(queryParameters: params.isEmpty ? null : params);
    final res = await _send(() => http.get(uri, headers: _bearer(token, json: false)));
    final data = _decode(res);
    if (data is! List) throw ApiException('Unexpected response from server');
    return data.map((e) => AppUser.fromJson(Map<String, dynamic>.from(e as Map))).toList();
  }

  /// Pihak Berkuasa Warisan: luluskan ("Verified") atau tolak ("Rejected", perlu sebab). Ditulis ke blockchain.
  Future<Product> adminSetProductStatus(String token, String key, String status, String reason) async {
    final res = await _send(() => http.patch(
          _uri('/admin/products/${Uri.encodeComponent(key)}/status'),
          headers: _bearer(token),
          body: jsonEncode({'status': status, 'reason': reason}),
        ));
    return _product(_decode(res));
  }

  /// Kemas kini akaun: [artisanVerified], [active], [role] (hanya yang diberi dihantar).
  Future<AppUser> adminUpdateUser(String token, String id,
      {bool? artisanVerified, bool? active, UserRole? role}) async {
    final res = await _send(() => http.patch(
          _uri('/admin/users/${Uri.encodeComponent(id)}'),
          headers: _bearer(token),
          body: jsonEncode({
            if (artisanVerified != null) 'artisanVerified': artisanVerified,
            if (active != null) 'active': active,
            if (role != null) 'role': role.value,
          }),
        ));
    final data = _decode(res);
    if (data is! Map || data['user'] is! Map) throw ApiException('Unexpected response from server');
    return AppUser.fromJson(Map<String, dynamic>.from(data['user'] as Map));
  }

  /// Muat naik imej mentah; pulangkan laluan (/uploads/...). Perlu token artisan / admin.
  Future<String> uploadImage(String? token, Uint8List bytes, String contentType) async {
    final res = await _send(() => http.post(
          _uri('/uploads'),
          headers: {'Content-Type': contentType, if (token != null) 'Authorization': 'Bearer $token'},
          body: bytes,
        ));
    final data = _decode(res);
    if (data is Map && data['path'] is String) return data['path'] as String;
    throw ApiException('Upload failed');
  }

  /// Rekod imbasan (method: qr | nfc | manual). Gagal senyap-senyap — tidak kritikal.
  Future<void> recordScan(String key, String method) async {
    try {
      await _send(() => http.post(
            _uri('/products/${Uri.encodeComponent(key)}/scan'),
            headers: {'Content-Type': 'application/json'},
            body: jsonEncode({'method': method}),
          ));
    } catch (_) {}
  }
}
