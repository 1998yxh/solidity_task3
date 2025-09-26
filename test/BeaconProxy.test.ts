import { expect } from "chai";
import { ethers ,upgrades} from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

describe("信标代理模式测试", function () {
  let owner: HardhatEthersSigner;
  let seller: HardhatEthersSigner;
  let bidder1: HardhatEthersSigner;
  let bidder2: HardhatEthersSigner;
  
  let factory: any;
  let beacon: any;
  let testNFT: any;
  let testERC20: any;
  let auctionImplV1: any;
  let auctionImplV2: any;

  async function deployBeaconFixture() {
    const [deployer, seller, bidder1, bidder2] = await ethers.getSigners();

    // 部署测试 NFT 和 ERC20
    const TestNFT = await ethers.getContractFactory("TestNFT");
    const testNFT = await TestNFT.deploy("Test NFT", "TNFT");

    const TestERC20 = await ethers.getContractFactory("TestERC20");
    const testERC20 = await TestERC20.deploy("Test Token", "TTOKEN", 18);

    // 部署价格预言机
    const MockPriceFeed = await ethers.getContractFactory("MockPriceFeed");
    const ethPriceFeed = await MockPriceFeed.deploy(8, 2000 * 1e8);
    const erc20PriceFeed = await MockPriceFeed.deploy(8, 1 * 1e8);

    // 部署 Auction V1 实现
    const AuctionV1 = await ethers.getContractFactory("Auction");
    const auctionImplV1 = await AuctionV1.deploy();

    // 部署工厂和信标
    const AuctionFactoryBeacon = await ethers.getContractFactory("AuctionFactoryBeacon");
    const factory = await upgrades.deployProxy(
      AuctionFactoryBeacon,
      [await auctionImplV1.getAddress()],
      { initializer: "initialize" }
    );

    // 获取信标地址
    const beaconAddress = await factory.beacon();
    const Beacon = await ethers.getContractFactory("UpgradeableBeacon");
    const beacon = Beacon.attach(beaconAddress);

    // 设置价格预言机
    await factory.setPriceFeed(ethers.ZeroAddress, await ethPriceFeed.getAddress());
    await factory.setPriceFeed(await testERC20.getAddress(), await erc20PriceFeed.getAddress());

    // 给竞拍者分配代币
    await testERC20.transfer(bidder1.address, ethers.parseEther("10000"));
    await testERC20.transfer(bidder2.address, ethers.parseEther("10000"));

    return {
      factory,
      beacon,
      testNFT,
      testERC20,
      auctionImplV1,
      deployer,
      seller,
      bidder1,
      bidder2,
    };
  }

  beforeEach(async function () {
    const fixture = await loadFixture(deployBeaconFixture);
    factory = fixture.factory;
    beacon = fixture.beacon;
    testNFT = fixture.testNFT;
    testERC20 = fixture.testERC20;
    auctionImplV1 = fixture.auctionImplV1;
    owner = fixture.deployer;
    seller = fixture.seller;
    bidder1 = fixture.bidder1;
    bidder2 = fixture.bidder2;
  });

  describe("信标基础测试", function () {
    it("应该正确部署信标合约", async function () {
      // 检查信标合约地址
      const beaconAddress = await factory.beacon();
      expect(beaconAddress).to.be.properAddress;
      
      // 检查信标的实现地址
      const implementation = await beacon.implementation();
      expect(implementation).to.equal(await auctionImplV1.getAddress());
      
      // 检查信标的所有者
      const beaconOwner = await beacon.owner();
      expect(beaconOwner).to.equal(await factory.getAddress());
    });

    it("工厂应该是信标的所有者", async function () {
      const beaconOwner = await beacon.owner();
      console.log("信标所有者:", beaconOwner);
      console.log("工厂地址:", await factory.getAddress());
      expect(beaconOwner).to.equal(await factory.getAddress());
    });

    it("信标应该指向正确的实现合约", async function () {
      const implementation = await beacon.implementation();
      expect(implementation).to.equal(await auctionImplV1.getAddress());
    });
  });

  describe("信标代理创建测试", function () {
    it("应该创建 BeaconProxy 合约", async function () {
      // 准备 NFT
      await testNFT.connect(seller).mint(seller.address, 1);
      await testNFT.connect(seller).approve(await factory.getAddress(), 1);

      // 创建拍卖
      const tx = await factory.connect(seller).createAuction(
        await testNFT.getAddress(),
        1,
        ethers.ZeroAddress,
        24 * 60 * 60, // 24小时
        100 * 1e8 // 100 USD
      );

      const receipt = await tx.wait();
      
      // 查找 AuctionCreated 事件获取拍卖地址
      let auctionAddress: string;
      for (const log of receipt.logs) {
        try {
          const parsedLog = factory.interface.parseLog(log);
          if (parsedLog && parsedLog.name === "AuctionCreated") {
            auctionAddress = parsedLog.args.auction;
            break;
          }
        } catch (e) {}
      }

      expect(auctionAddress!).to.be.properAddress;

      // 检查拍卖合约的字节码是否包含信标代理模式的特征
      const code = await ethers.provider.getCode(auctionAddress!);
      expect(code.length).to.be.greaterThan(0);

      // 验证拍卖合约可以正常使用
      const Auction = await ethers.getContractFactory("Auction");
      const auction = Auction.attach(auctionAddress!);
      
      expect(await auction.seller()).to.equal(seller.address);
      expect(await auction.nftAddress()).to.equal(await testNFT.getAddress());
      expect(await auction.tokenId()).to.equal(1);
    });

    it("应该创建多个独立的 BeaconProxy 实例", async function () {
      // 创建两个拍卖
      await testNFT.connect(seller).mint(seller.address, 1);
      await testNFT.connect(seller).mint(seller.address, 2);
      await testNFT.connect(seller).approve(await factory.getAddress(), 1);
      await testNFT.connect(seller).approve(await factory.getAddress(), 2);

      // 创建第一个拍卖
      const tx1 = await factory.connect(seller).createAuction(
        await testNFT.getAddress(),
        1,
        ethers.ZeroAddress,
        24 * 60 * 60,
        100 * 1e8
      );
      const receipt1 = await tx1.wait();
      
      // 创建第二个拍卖
      const tx2 = await factory.connect(seller).createAuction(
        await testNFT.getAddress(),
        2,
        await testERC20.getAddress(),
        48 * 60 * 60,
        200 * 1e8
      );
      const receipt2 = await tx2.wait();

      // 获取两个拍卖地址
      let auctionAddress1: string, auctionAddress2: string;
      for (const log of receipt1.logs) {
        try {
          const parsedLog = factory.interface.parseLog(log);
          if (parsedLog && parsedLog.name === "AuctionCreated") {
            auctionAddress1 = parsedLog.args.auction;
            break;
          }
        } catch (e) {}
      }
      for (const log of receipt2.logs) {
        try {
          const parsedLog = factory.interface.parseLog(log);
          if (parsedLog && parsedLog.name === "AuctionCreated") {
            auctionAddress2 = parsedLog.args.auction;
            break;
          }
        } catch (e) {}
      }

      // 验证两个地址不同
      expect(auctionAddress1!).to.not.equal(auctionAddress2!);
      
      // 验证两个拍卖都是独立的
      const Auction = await ethers.getContractFactory("Auction");
      const auction1 = Auction.attach(auctionAddress1!);
      const auction2 = Auction.attach(auctionAddress2!);

      expect(await auction1.tokenId()).to.equal(1);
      expect(await auction2.tokenId()).to.equal(2);
      expect(await auction1.startPriceUSD()).to.equal(100 * 1e8);
      expect(await auction2.startPriceUSD()).to.equal(200 * 1e8);
    });
  });

  describe("信标升级测试", function () {
    let auctionAddress: string;
    let auctionV2Impl: any;

    beforeEach(async function () {
      // 部署 AuctionV2 实现
      const AuctionV2 = await ethers.getContractFactory("AuctionV2");
      auctionV2Impl = await AuctionV2.deploy();

      // 创建测试拍卖
      await testNFT.connect(seller).mint(seller.address, 1);
      await testNFT.connect(seller).approve(await factory.getAddress(), 1);

      const tx = await factory.connect(seller).createAuction(
        await testNFT.getAddress(),
        1,
        ethers.ZeroAddress,
        24 * 60 * 60,
        100 * 1e8
      );
      
      const receipt = await tx.wait();
      for (const log of receipt.logs) {
        try {
          const parsedLog = factory.interface.parseLog(log);
          if (parsedLog && parsedLog.name === "AuctionCreated") {
            auctionAddress = parsedLog.args.auction;
            break;
          }
        } catch (e) {}
      }
    });

    it("应该升级信标实现到 V2", async function () {
      // 升级前检查当前实现
      const oldImplementation = await beacon.implementation();
      expect(oldImplementation).to.equal(await auctionImplV1.getAddress());

      // 执行升级
      await expect(factory.connect(owner).upgradAuctionImpl(await auctionV2Impl.getAddress()))
        .to.emit(factory, "BeaconUpgraded")
        .withArgs(await auctionV2Impl.getAddress());

      // 检查信标实现已更新
      const newImplementation = await beacon.implementation();
      expect(newImplementation).to.equal(await auctionV2Impl.getAddress());

      // 检查现有拍卖合约现在具有 V2 功能
      const AuctionV2 = await ethers.getContractFactory("AuctionV2");
      const auctionV2 = AuctionV2.attach(auctionAddress);

      // 测试 V2 新增功能
      await auctionV2.connect(seller).setVersion(2);
      expect(await auctionV2.version()).to.equal(2);

      // 测试 V2 新增视图函数
      const contractInfo = await auctionV2.getContractInfo();
      expect(contractInfo._seller).to.equal(seller.address);
      expect(contractInfo._version).to.equal(2);
    });

    it("升级后现有拍卖数据应该保持不变", async function () {
      // 在升级前记录一些状态
      const AuctionV1 = await ethers.getContractFactory("Auction");
      const auctionV1 = AuctionV1.attach(auctionAddress);

      const originalSeller = await auctionV1.seller();
      const originalNftAddress = await auctionV1.nftAddress();
      const originalTokenId = await auctionV1.tokenId();
      const originalStartPrice = await auctionV1.startPriceUSD();

      // 执行升级
      await factory.connect(owner).upgradAuctionImpl(await auctionV2Impl.getAddress());

      // 升级后检查数据是否保持
      const AuctionV2 = await ethers.getContractFactory("AuctionV2");
      const auctionV2 = AuctionV2.attach(auctionAddress);

      expect(await auctionV2.seller()).to.equal(originalSeller);
      expect(await auctionV2.nftAddress()).to.equal(originalNftAddress);
      expect(await auctionV2.tokenId()).to.equal(originalTokenId);
      expect(await auctionV2.startPriceUSD()).to.equal(originalStartPrice);
    });

    it("升级后新创建的拍卖应该使用新实现", async function () {
      // 先升级
      await factory.connect(owner).upgradAuctionImpl(await auctionV2Impl.getAddress());

      // 创建新拍卖
      await testNFT.connect(seller).mint(seller.address, 2);
      await testNFT.connect(seller).approve(await factory.getAddress(), 2);

      const tx = await factory.connect(seller).createAuction(
        await testNFT.getAddress(),
        2,
        ethers.ZeroAddress,
        24 * 60 * 60,
        150 * 1e8
      );
      
      const receipt = await tx.wait();
      let newAuctionAddress: string;
      for (const log of receipt.logs) {
        try {
          const parsedLog = factory.interface.parseLog(log);
          if (parsedLog && parsedLog.name === "AuctionCreated") {
            newAuctionAddress = parsedLog.args.auction;
            break;
          }
        } catch (e) {}
      }

      // 验证新拍卖使用 V2 功能
      const AuctionV2 = await ethers.getContractFactory("AuctionV2");
      const newAuction = AuctionV2.attach(newAuctionAddress!);

      // 测试 V2 特有功能
      await newAuction.connect(seller).setVersion(2);
      expect(await newAuction.version()).to.equal(2);

      // 验证基础功能正常
      expect(await newAuction.tokenId()).to.equal(2);
      expect(await newAuction.startPriceUSD()).to.equal(150 * 1e8);
    });

    it("升级后应该保留 V2 新增的功能", async function () {
      // 升级到 V2
      await factory.connect(owner).upgradAuctionImpl(await auctionV2Impl.getAddress());

      const AuctionV2 = await ethers.getContractFactory("AuctionV2");
      const auctionV2 = AuctionV2.attach(auctionAddress);

      // 设置版本
      await auctionV2.connect(seller).setVersion(2);

      // 模拟出价以测试重写的 bid 函数
      const bidAmount = ethers.parseEther("0.1");
      await auctionV2.connect(bidder1).bid(ethers.ZeroAddress, bidAmount, { value: bidAmount });

      // 检查 V2 新增功能：用户出价计数
      const bidCount = await auctionV2.getUserBidCount(bidder1.address);
      console.log("Bidder1 出价计数:", bidCount);
      expect(bidCount).to.equal(1);

      // 再次出价
      const higherBid = ethers.parseEther("0.2");
      await auctionV2.connect(bidder2).bid(ethers.ZeroAddress, higherBid, { value: higherBid });

      // 检查 bidder2 的出价计数
      const bidder2Count = await auctionV2.getUserBidCount(bidder2.address);
      expect(bidder2Count).to.equal(1);

      // bidder1 的计数应该保持不变（因为被超过后退款）
      const bidder1CountAfter = await auctionV2.getUserBidCount(bidder1.address);
      expect(bidder1CountAfter).to.equal(1);
    });
  });

  describe("权限和安全性测试", function () {
    it("只有所有者可以升级信标", async function () {
      const AuctionV2 = await ethers.getContractFactory("AuctionV2");
      const auctionV2Impl = await AuctionV2.deploy();

      // 非所有者尝试升级应该失败
      await expect(
        factory.connect(seller).upgradAuctionImpl(await auctionV2Impl.getAddress())
      ).to.be.revertedWithCustomError(factory, "OwnableUnauthorizedAccount");

      // 所有者升级应该成功
      await expect(
        factory.connect(owner).upgradAuctionImpl(await auctionV2Impl.getAddress())
      ).to.emit(factory, "BeaconUpgraded");
    });

    it("升级到无效地址应该失败", async function () {
      await expect(
        factory.connect(owner).upgradAuctionImpl(ethers.ZeroAddress)
      ).to.be.revertedWith("invalid impl");
    });
  });

  describe("Gas 和性能测试", function () {
    it("创建多个代理的成本测试", async function () {
      await testNFT.connect(seller).mint(seller.address, 1);
      await testNFT.connect(seller).approve(await factory.getAddress(), 1);

      // 测量创建第一个代理的 Gas 成本
      const tx1 = await factory.connect(seller).createAuction(
        await testNFT.getAddress(),
        1,
        ethers.ZeroAddress,
        24 * 60 * 60,
        100 * 1e8
      );
      const receipt1 = await tx1.wait();
      const gasUsed1 = receipt1.gasUsed;

      console.log(`创建第一个 BeaconProxy Gas 消耗: ${gasUsed1}`);

      // 创建更多代理来观察 Gas 成本模式
      for (let i = 2; i <= 3; i++) {
        await testNFT.connect(seller).mint(seller.address, i);
        await testNFT.connect(seller).approve(await factory.getAddress(), i);

        const tx = await factory.connect(seller).createAuction(
          await testNFT.getAddress(),
          i,
          ethers.ZeroAddress,
          24 * 60 * 60,
          100 * 1e8
        );
        const receipt = await tx.wait();
        console.log(`创建第 ${i} 个 BeaconProxy Gas 消耗: ${receipt.gasUsed}`);
      }
    });

    it("升级后函数调用成本比较", async function () {
      // 部署 V2 并升级
      const AuctionV2 = await ethers.getContractFactory("AuctionV2");
      const auctionV2Impl = await AuctionV2.deploy();

      // 创建拍卖
      await testNFT.connect(seller).mint(seller.address, 1);
      await testNFT.connect(seller).approve(await factory.getAddress(), 1);

      const tx = await factory.connect(seller).createAuction(
        await testNFT.getAddress(),
        1,
        ethers.ZeroAddress,
        24 * 60 * 60,
        100 * 1e8
      );
      
      const receipt = await tx.wait();
      let auctionAddress: string;
      for (const log of receipt.logs) {
        try {
          const parsedLog = factory.interface.parseLog(log);
          if (parsedLog && parsedLog.name === "AuctionCreated") {
            auctionAddress = parsedLog.args.auction;
            break;
          }
        } catch (e) {}
      }

      const Auction = await ethers.getContractFactory("Auction");
      const auction = Auction.attach(auctionAddress!);

      // 升级前调用 bid 函数
      const bidAmount = ethers.parseEther("0.1");
      const bidTx1 = await auction.connect(bidder1).bid(ethers.ZeroAddress, bidAmount, { value: bidAmount });
      const bidReceipt1 = await bidTx1.wait();
      console.log(`V1 bid() Gas 消耗: ${bidReceipt1.gasUsed}`);

      // 升级到 V2
      await factory.connect(owner).upgradAuctionImpl(await auctionV2Impl.getAddress());

      const AuctionV2Instance = await ethers.getContractFactory("AuctionV2");
      const auctionV2 = AuctionV2Instance.attach(auctionAddress!);

      // 升级后调用 bid 函数（现在包含额外逻辑）
      const higherBid = ethers.parseEther("0.2");
      const bidTx2 = await auctionV2.connect(bidder2).bid(ethers.ZeroAddress, higherBid, { value: higherBid });
      const bidReceipt2 = await bidTx2.wait();
      console.log(`V2 bid() Gas 消耗: ${bidReceipt2.gasUsed}`);

      // 调用 V2 新增函数
      const setVersionTx = await auctionV2.connect(seller).setVersion(2);
      const setVersionReceipt = await setVersionTx.wait();
      console.log(`V2 setVersion() Gas 消耗: ${setVersionReceipt.gasUsed}`);
    });
  });
});