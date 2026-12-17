// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";

/// @title HAFA Registry — rekod asal-usul (provenance) kraf warisan Malaysia
/// @notice Disebarkan pada rangkaian Hyperledger Besu persendirian (QBFT, gas percuma).
///
/// Reka bentuk:
///  - Data penuh produk (nama, gambar, bahan, cerita) disimpan di IPFS + MongoDB.
///    Di rantaian hanya disimpan CAP JARI kriptografi (SHA-256) metadata teras + CID IPFS,
///    status kelulusan, peringkat rantaian bekalan dan pemilik semasa.
///  - Pengguna tidak memerlukan dompet kripto: backend HAFA menandatangani transaksi
///    (peranan REGISTRAR / AUTHORITY). Identiti pengguna disimpan sebagai hash (bytes32),
///    bukan nama / emel, untuk privasi.
///  - Semak tampering: backend mengira semula SHA-256 data dalam MongoDB dan
///    membandingkannya dengan dataHash di sini melalui verify().
contract HAFARegistry is AccessControl {
    /// Backend yang mendaftar produk, merekod peringkat & pindah milik bagi pihak pengguna.
    bytes32 public constant REGISTRAR_ROLE = keccak256("REGISTRAR_ROLE");
    /// Pihak Berkuasa Warisan (admin) yang meluluskan / menolak produk.
    bytes32 public constant AUTHORITY_ROLE = keccak256("AUTHORITY_ROLE");

    enum Status {
        None, // belum didaftar
        Pending, // menunggu kelulusan Pihak Berkuasa Warisan
        Verified, // diluluskan
        Rejected // ditolak / dibatalkan (muktamad)
    }

    // Peringkat rantaian bekalan — SAMA susunan dengan hafa-backend/models/supplyStages.js:
    // 0 Registered, 1 Raw Materials Sourced, 2 Craft Creation Started, 3 Craft Completed,
    // 4 Quality Inspection, 5 Packaged, 6 Shipped to Retailer, 7 Listed for Sale, 8 Sold
    uint8 public constant STAGE_REGISTERED = 0;
    uint8 public constant STAGE_SOLD = 8;

    struct Product {
        bytes32 dataHash; // SHA-256 metadata teras (JSON kanonik)
        string metadataCid; // CID IPFS bagi metadata JSON
        bytes32 artisanRef; // hash ID akaun artisan
        bytes32 ownerRef; // hash ID akaun pemilik semasa
        Status status;
        uint8 stage;
        uint32 transferCount;
        uint64 registeredAt;
        uint64 updatedAt;
    }

    mapping(bytes32 => Product) private _products;
    uint256 public productCount;

    // ---------------- Events (log yang boleh diaudit) ----------------
    event ProductRegistered(
        bytes32 indexed key, string productId, bytes32 indexed artisanRef, bytes32 dataHash, string metadataCid
    );
    event MetadataUpdated(bytes32 indexed key, string productId, bytes32 oldHash, bytes32 newHash, string metadataCid);
    event StatusChanged(bytes32 indexed key, string productId, Status oldStatus, Status newStatus, string reason);
    event StageRecorded(bytes32 indexed key, string productId, uint8 stage, bytes32 indexed actorRef, bytes32 noteHash);
    event OwnershipTransferred(
        bytes32 indexed key, string productId, bytes32 indexed fromRef, bytes32 indexed toRef, bool isSale
    );

    // ---------------- Ralat ----------------
    error InvalidProductId();
    error InvalidHash();
    error InvalidRef();
    error ProductAlreadyRegistered(string productId);
    error ProductNotFound(string productId);
    error NotPending(Status status);
    error InvalidStatusChange(Status from, Status to);
    error InvalidStage(uint8 current, uint8 requested);
    error ProductIsRejected();
    error ProductNotVerified(Status status);
    error SameOwner();

    /// @param admin akaun yang menerima semua peranan (backend HAFA). Boleh diasingkan kemudian.
    constructor(address admin) {
        if (admin == address(0)) revert InvalidRef();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(REGISTRAR_ROLE, admin);
        _grantRole(AUTHORITY_ROLE, admin);
    }

    // ---------------- Tulis ----------------

    /// Daftar produk baharu (status Pending, peringkat Registered, pemilik = artisan).
    function registerProduct(string calldata productId, bytes32 dataHash, string calldata metadataCid, bytes32 artisanRef)
        external
        onlyRole(REGISTRAR_ROLE)
    {
        bytes32 key = _key(productId);
        if (dataHash == bytes32(0)) revert InvalidHash();
        if (artisanRef == bytes32(0)) revert InvalidRef();
        Product storage p = _products[key];
        if (p.status != Status.None) revert ProductAlreadyRegistered(productId);

        p.dataHash = dataHash;
        p.metadataCid = metadataCid;
        p.artisanRef = artisanRef;
        p.ownerRef = artisanRef;
        p.status = Status.Pending;
        p.stage = STAGE_REGISTERED;
        p.registeredAt = uint64(block.timestamp);
        p.updatedAt = uint64(block.timestamp);
        productCount += 1;

        emit ProductRegistered(key, productId, artisanRef, dataHash, metadataCid);
    }

    /// Betulkan metadata SEBELUM kelulusan sahaja (selepas diluluskan, data teras terkunci).
    function updateMetadata(string calldata productId, bytes32 newHash, string calldata metadataCid)
        external
        onlyRole(REGISTRAR_ROLE)
    {
        (bytes32 key, Product storage p) = _get(productId);
        if (p.status != Status.Pending) revert NotPending(p.status);
        if (newHash == bytes32(0)) revert InvalidHash();

        bytes32 oldHash = p.dataHash;
        p.dataHash = newHash;
        p.metadataCid = metadataCid;
        p.updatedAt = uint64(block.timestamp);
        emit MetadataUpdated(key, productId, oldHash, newHash, metadataCid);
    }

    /// Pihak Berkuasa Warisan: Pending -> Verified / Rejected, atau batalkan Verified -> Rejected.
    function setStatus(string calldata productId, Status newStatus, string calldata reason)
        external
        onlyRole(AUTHORITY_ROLE)
    {
        (bytes32 key, Product storage p) = _get(productId);
        Status old = p.status;
        bool ok = (old == Status.Pending && (newStatus == Status.Verified || newStatus == Status.Rejected))
            || (old == Status.Verified && newStatus == Status.Rejected);
        if (!ok) revert InvalidStatusChange(old, newStatus);

        p.status = newStatus;
        p.updatedAt = uint64(block.timestamp);
        emit StatusChanged(key, productId, old, newStatus, reason);
    }

    /// Rekod peringkat rantaian bekalan seterusnya. Hanya boleh bergerak KE HADAPAN;
    /// "Sold" (8) direkod oleh transferOwnership, bukan di sini.
    /// @param actorRef hash ID akaun yang merekod (artisan / admin)
    /// @param noteHash SHA-256 nota (atau 0 jika tiada nota)
    function addStage(string calldata productId, uint8 stage, bytes32 actorRef, bytes32 noteHash)
        external
        onlyRole(REGISTRAR_ROLE)
    {
        (bytes32 key, Product storage p) = _get(productId);
        if (p.status == Status.Rejected) revert ProductIsRejected();
        if (stage <= p.stage || stage >= STAGE_SOLD) revert InvalidStage(p.stage, stage);
        if (actorRef == bytes32(0)) revert InvalidRef();

        p.stage = stage;
        p.updatedAt = uint64(block.timestamp);
        emit StageRecorded(key, productId, stage, actorRef, noteHash);
    }

    /// Pindah milik produk yang telah DISAHKAN. Pindahan pertama sebelum "Sold" = jualan akhir.
    function transferOwnership(string calldata productId, bytes32 toRef) external onlyRole(REGISTRAR_ROLE) {
        (bytes32 key, Product storage p) = _get(productId);
        if (p.status != Status.Verified) revert ProductNotVerified(p.status);
        if (toRef == bytes32(0)) revert InvalidRef();
        if (toRef == p.ownerRef) revert SameOwner();

        bytes32 fromRef = p.ownerRef;
        bool isSale = p.stage < STAGE_SOLD;
        if (isSale) p.stage = STAGE_SOLD;
        p.ownerRef = toRef;
        p.transferCount += 1;
        p.updatedAt = uint64(block.timestamp);
        emit OwnershipTransferred(key, productId, fromRef, toRef, isSale);
    }

    // ---------------- Baca ----------------

    function isRegistered(string calldata productId) external view returns (bool) {
        return _products[keccak256(bytes(productId))].status != Status.None;
    }

    function getProduct(string calldata productId) external view returns (Product memory) {
        (, Product storage p) = _get(productId);
        return p;
    }

    /// Semakan pengesahan + tampering untuk aplikasi.
    /// @param dataHash SHA-256 yang dikira semula daripada data dalam MongoDB
    function verify(string calldata productId, bytes32 dataHash)
        external
        view
        returns (bool registered, bool hashMatches, Status status, uint8 stage, bytes32 ownerRef)
    {
        Product storage p = _products[keccak256(bytes(productId))];
        registered = p.status != Status.None;
        hashMatches = registered && p.dataHash == dataHash;
        return (registered, hashMatches, p.status, p.stage, p.ownerRef);
    }

    // ---------------- Dalaman ----------------

    function _key(string calldata productId) private pure returns (bytes32) {
        uint256 len = bytes(productId).length;
        if (len == 0 || len > 64) revert InvalidProductId();
        return keccak256(bytes(productId));
    }

    function _get(string calldata productId) private view returns (bytes32 key, Product storage p) {
        key = keccak256(bytes(productId));
        p = _products[key];
        if (p.status == Status.None) revert ProductNotFound(productId);
    }
}
