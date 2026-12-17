const { expect } = require('chai');
const { ethers } = require('hardhat');
const { loadFixture } = require('@nomicfoundation/hardhat-toolbox/network-helpers');
const { anyValue } = require('@nomicfoundation/hardhat-chai-matchers/withArgs');

const Status = { None: 0n, Pending: 1n, Verified: 2n, Rejected: 3n };
const STAGE = { Registered: 0, RawMaterials: 1, CreationStarted: 2, Completed: 3, QualityInspection: 4, Packaged: 5, Shipped: 6, Listed: 7, Sold: 8 };

// Sama seperti backend nanti: hash SHA-256 bagi metadata & ID pengguna
const sha = (s) => ethers.sha256(ethers.toUtf8Bytes(s));
const ref = (userId) => sha(`hafa-user:${userId}`);

const ID = 'HP005';
const HASH = sha('{"name":"Songket Emas"}');
const CID = 'bafkreiexamplecid';
const ARTISAN = ref('artisan-1');
const BUYER = ref('consumer-1');
const BUYER2 = ref('consumer-2');

async function deploy() {
  const [admin, backend, outsider] = await ethers.getSigners();
  const registry = await ethers.deployContract('HAFARegistry', [admin.address]);
  return { registry, admin, backend, outsider };
}

async function deployWithProduct() {
  const f = await deploy();
  await f.registry.registerProduct(ID, HASH, CID, ARTISAN);
  return f;
}

async function deployVerified() {
  const f = await deployWithProduct();
  await f.registry.setStatus(ID, Status.Verified, 'Approved by Heritage Authority');
  return f;
}

describe('HAFARegistry', () => {
  describe('Peranan (access control)', () => {
    it('memberi semua peranan kepada admin semasa deploy', async () => {
      const { registry, admin } = await loadFixture(deploy);
      expect(await registry.hasRole(await registry.DEFAULT_ADMIN_ROLE(), admin.address)).to.equal(true);
      expect(await registry.hasRole(await registry.REGISTRAR_ROLE(), admin.address)).to.equal(true);
      expect(await registry.hasRole(await registry.AUTHORITY_ROLE(), admin.address)).to.equal(true);
    });

    it('menolak deploy dengan alamat sifar', async () => {
      const F = await ethers.getContractFactory('HAFARegistry');
      await expect(F.deploy(ethers.ZeroAddress)).to.be.revertedWithCustomError(F, 'InvalidRef');
    });

    it('akaun luar tidak boleh mendaftar, meluluskan, menambah peringkat atau pindah milik', async () => {
      const { registry, outsider } = await loadFixture(deployVerified);
      const r = registry.connect(outsider);
      await expect(r.registerProduct('HP999', HASH, CID, ARTISAN)).to.be.revertedWithCustomError(registry, 'AccessControlUnauthorizedAccount');
      await expect(r.setStatus(ID, Status.Rejected, 'x')).to.be.revertedWithCustomError(registry, 'AccessControlUnauthorizedAccount');
      await expect(r.addStage(ID, STAGE.Packaged, ARTISAN, ethers.ZeroHash)).to.be.revertedWithCustomError(registry, 'AccessControlUnauthorizedAccount');
      await expect(r.transferOwnership(ID, BUYER)).to.be.revertedWithCustomError(registry, 'AccessControlUnauthorizedAccount');
    });

    it('peranan boleh diasingkan: REGISTRAR sahaja tidak boleh meluluskan', async () => {
      const { registry, backend } = await loadFixture(deployWithProduct);
      await registry.grantRole(await registry.REGISTRAR_ROLE(), backend.address);
      await expect(registry.connect(backend).registerProduct('HP006', HASH, CID, ARTISAN)).to.not.be.reverted;
      await expect(registry.connect(backend).setStatus(ID, Status.Verified, '')).to.be.revertedWithCustomError(registry, 'AccessControlUnauthorizedAccount');
    });
  });

  describe('Pendaftaran', () => {
    it('mendaftar produk dengan status Pending, peringkat 0, pemilik = artisan', async () => {
      const { registry } = await loadFixture(deploy);
      await expect(registry.registerProduct(ID, HASH, CID, ARTISAN))
        .to.emit(registry, 'ProductRegistered')
        .withArgs(anyValue, ID, ARTISAN, HASH, CID);
      const p = await registry.getProduct(ID);
      expect(p.status).to.equal(Status.Pending);
      expect(p.stage).to.equal(0n);
      expect(p.ownerRef).to.equal(ARTISAN);
      expect(p.metadataCid).to.equal(CID);
      expect(await registry.productCount()).to.equal(1n);
      expect(await registry.isRegistered(ID)).to.equal(true);
    });

    it('menolak pendaftaran berganda (ID sama)', async () => {
      const { registry } = await loadFixture(deployWithProduct);
      await expect(registry.registerProduct(ID, HASH, CID, ARTISAN))
        .to.be.revertedWithCustomError(registry, 'ProductAlreadyRegistered').withArgs(ID);
    });

    it('menolak ID kosong / terlalu panjang, hash sifar dan artisan sifar', async () => {
      const { registry } = await loadFixture(deploy);
      await expect(registry.registerProduct('', HASH, CID, ARTISAN)).to.be.revertedWithCustomError(registry, 'InvalidProductId');
      await expect(registry.registerProduct('X'.repeat(65), HASH, CID, ARTISAN)).to.be.revertedWithCustomError(registry, 'InvalidProductId');
      await expect(registry.registerProduct(ID, ethers.ZeroHash, CID, ARTISAN)).to.be.revertedWithCustomError(registry, 'InvalidHash');
      await expect(registry.registerProduct(ID, HASH, CID, ethers.ZeroHash)).to.be.revertedWithCustomError(registry, 'InvalidRef');
    });

    it('getProduct untuk produk tiada -> ProductNotFound', async () => {
      const { registry } = await loadFixture(deploy);
      await expect(registry.getProduct('NOPE')).to.be.revertedWithCustomError(registry, 'ProductNotFound').withArgs('NOPE');
    });
  });

  describe('Kemas kini metadata', () => {
    it('dibenarkan semasa Pending dan merekod hash lama & baharu', async () => {
      const { registry } = await loadFixture(deployWithProduct);
      const newHash = sha('{"name":"Songket Emas v2"}');
      await expect(registry.updateMetadata(ID, newHash, 'bafkreinew'))
        .to.emit(registry, 'MetadataUpdated').withArgs(anyValue, ID, HASH, newHash, 'bafkreinew');
      expect((await registry.getProduct(ID)).dataHash).to.equal(newHash);
    });

    it('DIKUNCI selepas diluluskan', async () => {
      const { registry } = await loadFixture(deployVerified);
      await expect(registry.updateMetadata(ID, sha('changed'), CID))
        .to.be.revertedWithCustomError(registry, 'NotPending').withArgs(Status.Verified);
    });
  });

  describe('Kelulusan Pihak Berkuasa Warisan', () => {
    it('Pending -> Verified', async () => {
      const { registry } = await loadFixture(deployWithProduct);
      await expect(registry.setStatus(ID, Status.Verified, 'Approved'))
        .to.emit(registry, 'StatusChanged').withArgs(anyValue, ID, Status.Pending, Status.Verified, 'Approved');
    });

    it('Pending -> Rejected, dan Rejected adalah muktamad', async () => {
      const { registry } = await loadFixture(deployWithProduct);
      await registry.setStatus(ID, Status.Rejected, 'Counterfeit');
      await expect(registry.setStatus(ID, Status.Verified, ''))
        .to.be.revertedWithCustomError(registry, 'InvalidStatusChange').withArgs(Status.Rejected, Status.Verified);
    });

    it('Verified boleh dibatalkan -> Rejected', async () => {
      const { registry } = await loadFixture(deployVerified);
      await expect(registry.setStatus(ID, Status.Rejected, 'Fraud report confirmed')).to.not.be.reverted;
    });

    it('menolak peralihan tidak sah (ke None / Pending / sama)', async () => {
      const { registry } = await loadFixture(deployVerified);
      await expect(registry.setStatus(ID, Status.Pending, '')).to.be.revertedWithCustomError(registry, 'InvalidStatusChange');
      await expect(registry.setStatus(ID, Status.None, '')).to.be.revertedWithCustomError(registry, 'InvalidStatusChange');
      await expect(registry.setStatus(ID, Status.Verified, '')).to.be.revertedWithCustomError(registry, 'InvalidStatusChange');
    });
  });

  describe('Peringkat rantaian bekalan', () => {
    it('bergerak ke hadapan dan mengeluarkan event dengan pelaku & hash nota', async () => {
      const { registry } = await loadFixture(deployWithProduct);
      const note = sha('Silk thread from Kuala Terengganu');
      await expect(registry.addStage(ID, STAGE.RawMaterials, ARTISAN, note))
        .to.emit(registry, 'StageRecorded').withArgs(anyValue, ID, STAGE.RawMaterials, ARTISAN, note);
      await registry.addStage(ID, STAGE.Listed, ARTISAN, ethers.ZeroHash); // boleh langkau ke hadapan
      expect((await registry.getProduct(ID)).stage).to.equal(BigInt(STAGE.Listed));
    });

    it('tidak boleh berundur atau mengulang peringkat', async () => {
      const { registry } = await loadFixture(deployWithProduct);
      await registry.addStage(ID, STAGE.Completed, ARTISAN, ethers.ZeroHash);
      await expect(registry.addStage(ID, STAGE.RawMaterials, ARTISAN, ethers.ZeroHash))
        .to.be.revertedWithCustomError(registry, 'InvalidStage').withArgs(STAGE.Completed, STAGE.RawMaterials);
      await expect(registry.addStage(ID, STAGE.Completed, ARTISAN, ethers.ZeroHash)).to.be.revertedWithCustomError(registry, 'InvalidStage');
    });

    it('"Sold" dan nombor di luar julat tidak boleh ditambah secara manual', async () => {
      const { registry } = await loadFixture(deployWithProduct);
      await expect(registry.addStage(ID, STAGE.Sold, ARTISAN, ethers.ZeroHash)).to.be.revertedWithCustomError(registry, 'InvalidStage');
      await expect(registry.addStage(ID, 200, ARTISAN, ethers.ZeroHash)).to.be.revertedWithCustomError(registry, 'InvalidStage');
    });

    it('ditolak untuk produk Rejected atau pelaku sifar', async () => {
      const { registry } = await loadFixture(deployWithProduct);
      await expect(registry.addStage(ID, STAGE.RawMaterials, ethers.ZeroHash, ethers.ZeroHash)).to.be.revertedWithCustomError(registry, 'InvalidRef');
      await registry.setStatus(ID, Status.Rejected, 'x');
      await expect(registry.addStage(ID, STAGE.RawMaterials, ARTISAN, ethers.ZeroHash)).to.be.revertedWithCustomError(registry, 'ProductIsRejected');
    });
  });

  describe('Pindah milik', () => {
    it('ditolak jika produk belum disahkan', async () => {
      const { registry } = await loadFixture(deployWithProduct);
      await expect(registry.transferOwnership(ID, BUYER))
        .to.be.revertedWithCustomError(registry, 'ProductNotVerified').withArgs(Status.Pending);
    });

    it('jualan pertama: pemilik bertukar, peringkat -> Sold, isSale = true', async () => {
      const { registry } = await loadFixture(deployVerified);
      await registry.addStage(ID, STAGE.Listed, ARTISAN, ethers.ZeroHash);
      await expect(registry.transferOwnership(ID, BUYER))
        .to.emit(registry, 'OwnershipTransferred').withArgs(anyValue, ID, ARTISAN, BUYER, true);
      const p = await registry.getProduct(ID);
      expect(p.ownerRef).to.equal(BUYER);
      expect(p.stage).to.equal(BigInt(STAGE.Sold));
      expect(p.transferCount).to.equal(1n);
    });

    it('jualan semula: isSale = false, tiada peringkat selepas Sold', async () => {
      const { registry } = await loadFixture(deployVerified);
      await registry.transferOwnership(ID, BUYER);
      await expect(registry.transferOwnership(ID, BUYER2))
        .to.emit(registry, 'OwnershipTransferred').withArgs(anyValue, ID, BUYER, BUYER2, false);
      expect((await registry.getProduct(ID)).transferCount).to.equal(2n);
      await expect(registry.addStage(ID, STAGE.Packaged, ARTISAN, ethers.ZeroHash)).to.be.revertedWithCustomError(registry, 'InvalidStage');
    });

    it('menolak pemilik sama, pemilik sifar, dan produk yang dibatalkan', async () => {
      const { registry } = await loadFixture(deployVerified);
      await expect(registry.transferOwnership(ID, ARTISAN)).to.be.revertedWithCustomError(registry, 'SameOwner');
      await expect(registry.transferOwnership(ID, ethers.ZeroHash)).to.be.revertedWithCustomError(registry, 'InvalidRef');
      await registry.setStatus(ID, Status.Rejected, 'revoked');
      await expect(registry.transferOwnership(ID, BUYER)).to.be.revertedWithCustomError(registry, 'ProductNotVerified');
    });
  });

  describe('Pengesahan & semakan tampering', () => {
    it('hash sepadan -> hashMatches = true', async () => {
      const { registry } = await loadFixture(deployVerified);
      const v = await registry.verify(ID, HASH);
      expect(v.registered).to.equal(true);
      expect(v.hashMatches).to.equal(true);
      expect(v.status).to.equal(Status.Verified);
      expect(v.ownerRef).to.equal(ARTISAN);
    });

    it('data dalam pangkalan data diubah (hash lain) -> hashMatches = false (TAMPERED)', async () => {
      const { registry } = await loadFixture(deployVerified);
      const tampered = sha('{"name":"Songket Emas","price":"RM 1"}');
      const v = await registry.verify(ID, tampered);
      expect(v.registered).to.equal(true);
      expect(v.hashMatches).to.equal(false);
    });

    it('produk tidak berdaftar -> registered = false (tidak revert)', async () => {
      const { registry } = await loadFixture(deploy);
      const v = await registry.verify('FAKE-001', HASH);
      expect(v.registered).to.equal(false);
      expect(v.hashMatches).to.equal(false);
      expect(v.status).to.equal(Status.None);
    });
  });
});
