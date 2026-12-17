enum UserRole { consumer, artisan, administrator }

extension UserRoleX on UserRole {
  String get value => name;
  String get label {
    switch (this) {
      case UserRole.consumer:
        return 'Consumer';
      case UserRole.artisan:
        return 'Artisan';
      case UserRole.administrator:
        return 'Administrator';
    }
  }
}

UserRole parseRole(String? v) =>
    UserRole.values.firstWhere((r) => r.name == v, orElse: () => UserRole.consumer);

class AppUser {
  const AppUser({
    this.id = '',
    required this.name,
    required this.email,
    required this.joinedDate,
    this.isGuest = false,
    this.role = UserRole.consumer,
    this.active = true,
    this.artisanVerified = false,
    this.productCount = 0,
  });

  /// ID akaun di server ('' untuk tetamu).
  final String id;
  final String name;
  final String email;
  final String joinedDate;
  final bool isGuest;
  final UserRole role;
  final bool active;
  final bool artisanVerified;

  /// Hanya diisi dalam senarai admin.
  final int productCount;

  factory AppUser.fromJson(Map<String, dynamic> j) => AppUser(
        id: (j['id'] ?? '').toString(),
        name: (j['name'] ?? '').toString(),
        email: (j['email'] ?? '').toString(),
        joinedDate: (j['joinedDate'] ?? '').toString(),
        isGuest: j['isGuest'] == true,
        role: parseRole(j['role']?.toString()),
        active: j['active'] != false,
        artisanVerified: j['artisanVerified'] == true,
        productCount: j['productCount'] is num ? (j['productCount'] as num).toInt() : 0,
      );

  Map<String, dynamic> toJson() => {
        'id': id,
        'name': name,
        'email': email,
        'joinedDate': joinedDate,
        'isGuest': isGuest,
        'role': role.value,
        'active': active,
        'artisanVerified': artisanVerified,
      };
}
