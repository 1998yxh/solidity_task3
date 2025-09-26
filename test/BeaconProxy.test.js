const { expect } = require("chai");
const { ethers, upgrades } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");

describe("信标代理模式测试", function () {
  let owner;
  let seller;
  let bidder1;
  let bidder2;
  
  let factory;
  let beacon;
  let testNFT;
  let testERC20;
  let auctionImplV1;
  let auctionImplV2;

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

    // 铸造测试资产
    await testNFT.mint(seller.address, 1);
    await testNFT.mint(seller.address, 2);
    await testERC20.mint(bidder1.address, ethers.parseUnits("1000", 18));
    await testERC20.mint(bidder2.address, ethers.parseUnits("1000", 18));

    // 部署 Auction V2 实现（用于升级测试）
    const AuctionV2 = await ethers.getContractFactory("AuctionV2");
    const auctionImplV2 = await AuctionV2.deploy();

    return {
      deployer,
      seller,
      bidder1,
      bidder2,
      factory,
      beacon,
      testNFT,
      testERC20,
      auctionImplV1,
      auctionImplV2,
      ethPriceFeed,
      erc20PriceFeed
    };
  }

  beforeEach(async function () {
    const fixture = await loadFixture(deployBeaconFixture);
    owner = fixture.deployer;
    seller = fixture.seller;
    bidder1 = fixture.bidder1;
    bidder2 = fixture.bidder2;
    factory = fixture.factory;
    beacon = fixture.beacon;
    testNFT = fixture.testNFT;
    testERC20 = fixture.testERC20;
    auctionImplV1 = fixture.auctionImplV1;
    auctionImplV2 = fixture.auctionImplV2;
  });

  describe("信标代理基础功能", function () {
    it("应该正确部署信标和工厂", async function () {
      expect(await beacon.implementation()).to.equal(await auctionImplV1.getAddress());
      expect(await factory.beacon()).to.not.equal(ethers.ZeroAddress);
    });

    it("应该能够创建拍卖代理", async function () {
      const nftTokenId = 1;
      const startingPrice = ethers.parseUnits("1", 18);
      const duration = 3600;

      await testNFT.connect(seller).approve(await factory.getAddress(), nftTokenId);
      
      const tx = await factory.connect(seller).createAuction(
        await testNFT.getAddress(),
        nftTokenId,
        ethers.ZeroAddress,
        duration,
        startingPrice
      );

      const receipt = await tx.wait();
      const event = receipt.logs.find(log => {
        try {
          const parsed = factory.interface.parseLog(log);
          return parsed && parsed.name === "AuctionCreated";
        } catch {
          return false;
        }
      });
      
      expect(event).to.not.be.undefined;
      expect(event.args[0]).to.not.equal(ethers.ZeroAddress);
    });
  });

  describe("信标升级功能", function () {
    it("应该能够升级信标实现", async function () {
      // 升级到 V2
      await beacon.connect(owner).upgradeTo(await auctionImplV2.getAddress());
      expect(await beacon.implementation()).to.equal(await auctionImplV2.getAddress());
    });

    it("升级后现有拍卖应该使用新实现", async function () {
      // 先创建一个拍卖
      const nftTokenId = 1;
      const startingPrice = ethers.parseUnits("1", 18);
      const duration = 3600;

      await testNFT.connect(seller).approve(await factory.getAddress(), nftTokenId);
      
      const tx = await factory.connect(seller).createAuction(
        await testNFT.getAddress(),
        nftTokenId,
        ethers.ZeroAddress,
        startingPrice,
        duration
      );

      const receipt = await tx.wait();
      const event = receipt.logs.find(log => {
        try {
          const parsed = factory.interface.parseLog(log);
          return parsed && parsed.name === "AuctionCreated";
        } catch {
          return false;
        }
      });
      
      const auctionAddress = event.args[0];
      
      // 升级信标
      await beacon.connect(owner).upgradeTo(await auctionImplV2.getAddress());
      
      // 验证拍卖现在使用 V2 实现
      const auctionV2 = await ethers.getContractAt("AuctionV2", auctionAddress);
      await auctionV2.connect(seller).setVersion(2);
      
      // 测试新功能
      const bidAmount = ethers.parseUnits("1.5", 18);
      await auctionV2.connect(bidder1).bid(ethers.ZeroAddress, bidAmount, { value: bidAmount });
      
      const higherBid = ethers.parseUnits("2", 18);
      await auctionV2.connect(bidder2).bid(ethers.ZeroAddress, higherBid, { value: higherBid });
    });
  });

  describe("批量操作", function () {
    it("应该能够处理多个拍卖的升级", async function () {
      const auctions = [];
      
      // 创建多个拍卖
      for (let i = 1; i <= 2; i++) {
        await testNFT.connect(seller).approve(await factory.getAddress(), i);
        
        const tx = await factory.connect(seller).createAuction(
          await testNFT.getAddress(),
          i,
          ethers.ZeroAddress,
          ethers.parseUnits("1", 18),
          3600
        );
        
        const receipt = await tx.wait();
        const event = receipt.logs.find(log => {
          try {
            const parsed = factory.interface.parseLog(log);
            return parsed && parsed.name === "AuctionCreated";
          } catch {
            return false;
          }
        });
        
        auctions.push(event.args[0]);
      }
      
      // 升级信标
      await beacon.connect(owner).upgradeTo(await auctionImplV2.getAddress());
      
      // 验证所有拍卖都升级了
      for (const auctionAddress of auctions) {
        const auctionV2 = await ethers.getContractAt("AuctionV2", auctionAddress);
        await auctionV2.connect(seller).setVersion(2);
      }
    });
  });

  describe("集成测试", function () {
    it("应该能够在升级前后进行完整的拍卖流程", async function () {
      const nftTokenId = 1;
      const startingPrice = ethers.parseUnits("1", 18);
      const duration = 3600;
      const bidAmount = ethers.parseUnits("1.5", 18);
      const higherBid = ethers.parseUnits("2", 18);

      // 创建拍卖（V1）
      await testNFT.connect(seller).approve(await factory.getAddress(), nftTokenId);
      
      const tx1 = await factory.connect(seller).createAuction(
        await testNFT.getAddress(),
        nftTokenId,
        ethers.ZeroAddress,
        startingPrice,
        duration
      );

      const receipt1 = await tx1.wait();
      const event1 = receipt1.logs.find(log => {
        try {
          const parsed = factory.interface.parseLog(log);
          return parsed && parsed.name === "AuctionCreated";
        } catch {
          return false;
        }
      });
      
      const auctionAddress = event1.args[0];
      const auction = await ethers.getContractAt("Auction", auctionAddress);
      
      // V1 阶段的竞拍
      const bidTx1 = await auction.connect(bidder1).bid(ethers.ZeroAddress, bidAmount, { value: bidAmount });
      await bidTx1.wait();
      
      // 升级到 V2
      await beacon.connect(owner).upgradeTo(await auctionImplV2.getAddress());
      
      // 使用 V2 接口
      const auctionV2 = await ethers.getContractAt("AuctionV2", auctionAddress);
      
      // V2 阶段的竞拍
      const bidTx2 = await auctionV2.connect(bidder2).bid(ethers.ZeroAddress, higherBid, { value: higherBid });
      await bidTx2.wait();
      
      // 设置版本号（V2 新功能）
      const setVersionTx = await auctionV2.connect(seller).setVersion(2);
      await setVersionTx.wait();
      
      // 验证升级成功且功能正常
      expect(await auctionV2.version()).to.equal(2);
    });
  });
});