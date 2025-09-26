import { expect } from "chai";
import { ethers, upgrades } from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

describe("Auction System", function () {
  // 定义类型
  let owner: HardhatEthersSigner;
  let seller: HardhatEthersSigner;
  let bidder1: HardhatEthersSigner;
  let bidder2: HardhatEthersSigner;
  
  let factory: any;
  let testNFT: any;
  let testERC20: any;
  let ethPriceFeed: any;
  let erc20PriceFeed: any;

  async function deployAuctionFixture() {
    const [deployer, seller, bidder1, bidder2] = await ethers.getSigners();

    // 部署测试 NFT
    const TestNFT = await ethers.getContractFactory("TestNFT");
    const testNFT = await TestNFT.deploy("Test NFT", "TNFT");

    // 部署测试 ERC20
    const TestERC20 = await ethers.getContractFactory("TestERC20");
    const testERC20 = await TestERC20.deploy("Test Token", "TTOKEN", 18);

    // 部署价格预言机
    const MockPriceFeed = await ethers.getContractFactory("MockPriceFeed");
    const ethPriceFeed = await MockPriceFeed.deploy(8, 2000 * 1e8); // 1 ETH = 2000 USD
    const erc20PriceFeed = await MockPriceFeed.deploy(8, 1 * 1e8); // 1 Token = 1 USD

    // 部署 Auction 实现
    const Auction = await ethers.getContractFactory("Auction");
    const auctionImpl = await Auction.deploy();

    // 部署工厂
    const AuctionFactoryBeacon = await ethers.getContractFactory("AuctionFactoryBeacon");
    const factory = await upgrades.deployProxy(
      AuctionFactoryBeacon,
      [await auctionImpl.getAddress()],
      { initializer: "initialize" }
    );

    // 设置价格预言机
    await factory.setPriceFeed(ethers.ZeroAddress, await ethPriceFeed.getAddress());
    await factory.setPriceFeed(await testERC20.getAddress(), await erc20PriceFeed.getAddress());

    // 给竞拍者分配 ERC20 代币
    await testERC20.transfer(bidder1.address, ethers.parseEther("10000"));
    await testERC20.transfer(bidder2.address, ethers.parseEther("10000"));

    return {
      factory,
      testNFT,
      testERC20,
      ethPriceFeed,
      erc20PriceFeed,
      deployer,
      seller,
      bidder1,
      bidder2,
    };
  }

  beforeEach(async function () {
    const fixture = await loadFixture(deployAuctionFixture);
    factory = fixture.factory;
    testNFT = fixture.testNFT;
    testERC20 = fixture.testERC20;
    ethPriceFeed = fixture.ethPriceFeed;
    erc20PriceFeed = fixture.erc20PriceFeed;
    owner = fixture.deployer;
    seller = fixture.seller;
    bidder1 = fixture.bidder1;
    bidder2 = fixture.bidder2;
  });

  describe("部署测试", function () {
    it("应该正确部署所有合约", async function () {
      expect(await factory.getAddress()).to.be.properAddress;
      expect(await testNFT.getAddress()).to.be.properAddress;
      expect(await testERC20.getAddress()).to.be.properAddress;
    });

    it("工厂应该正确初始化", async function () {
      expect(await factory.owner()).to.equal(owner.address);
      expect(await factory.priceFeedSet(ethers.ZeroAddress)).to.be.true;
      expect(await factory.priceFeedSet(await testERC20.getAddress())).to.be.true;
    });
  });

  describe("价格报价测试", function () {
    it("应该正确报价 ETH 价格", async function () {
      // 1 ETH 应该等于 2000 USD (8位小数)
      const usdAmount = await factory.quoteUSD(ethers.ZeroAddress, ethers.parseEther("1"));
      expect(usdAmount).to.equal(2000 * 1e8);
    });

    it("应该正确报价 ERC20 价格", async function () {
      // 1 Token 应该等于 1 USD
      const usdAmount = await factory.quoteUSD(await testERC20.getAddress(), ethers.parseEther("1"));
      expect(usdAmount).to.equal(1 * 1e8);
    });
  });

  describe("创建拍卖测试", function () {
    it("应该成功创建拍卖", async function () {
      // 卖家铸造一个 NFT
      await testNFT.connect(seller).mint(seller.address, 1);
      
      // 批准工厂转移 NFT
      await testNFT.connect(seller).approve(await factory.getAddress(), 1);

      const startPriceUSD = 100 * 1e8; // 100 USD
      const duration = 24 * 60 * 60; // 24小时

      // 创建拍卖
      await expect(
        factory.connect(seller).createAuction(
          await testNFT.getAddress(),
          1,
          ethers.ZeroAddress, // 使用 ETH 支付
          duration,
          startPriceUSD
        )
      ).to.emit(factory, "AuctionCreated");

      // 检查拍卖数量
      expect(await factory.allAuctionsLength()).to.equal(1);
      expect(await factory.auctionsBySellerLength(seller.address)).to.equal(1);
    });
  });

  describe("拍卖流程测试", function () {
    let auctionAddress: string;

    beforeEach(async function () {
      // 准备拍卖
      await testNFT.connect(seller).mint(seller.address, 1);
      await testNFT.connect(seller).approve(await factory.getAddress(), 1);

      const startPriceUSD = 100 * 1e8; // 100 USD 起拍价
      const duration = 24 * 60 * 60; // 24小时

      // 创建拍卖
      const tx = await factory.connect(seller).createAuction(
        await testNFT.getAddress(),
        1,
        ethers.ZeroAddress, // ETH 支付
        duration,
        startPriceUSD
      );
      
      const receipt = await tx.wait();
      const auctionCreatedEvent = receipt.logs.find((log: any) => 
        log.fragment && log.fragment.name === "AuctionCreated"
      );
      auctionAddress = auctionCreatedEvent.args.auction;
    });

    it("应该允许用户出价", async function () {
      const Auction = await ethers.getContractFactory("Auction");
      const auction = Auction.attach(auctionAddress);

      // 检查拍卖状态
      expect(await auction.isActive()).to.be.true;

      // 第一个出价：0.1 ETH = 200 USD > 100 USD 起拍价
      const bidAmount = ethers.parseEther("0.1");
      
      await expect(
        auction.connect(bidder1).bid(ethers.ZeroAddress, bidAmount, { value: bidAmount })
      ).to.emit(auction, "BidPlaced");

      // 检查最高出价信息
      expect(await auction.highestBidder()).to.equal(bidder1.address);
      expect(await auction.highestBid()).to.equal(bidAmount);
    });

    it("应该处理拍卖结束", async function () {
      const Auction = await ethers.getContractFactory("Auction");
      const auction = Auction.attach(auctionAddress);

      // 出价
      const bidAmount = ethers.parseEther("0.1");
      await auction.connect(bidder1).bid(ethers.ZeroAddress, bidAmount, { value: bidAmount });

      // 时间前进到拍卖结束
      await time.increase(25 * 60 * 60); // 25小时后

      // 结束拍卖
      await expect(auction.connect(bidder2).endAuction())
        .to.emit(auction, "AuctionEndedWithWinner");

      // 检查拍卖状态
      expect(await auction.isActive()).to.be.false;
      expect(await auction.ended()).to.be.true;

      // 检查 NFT 所有权转移
      expect(await testNFT.ownerOf(1)).to.equal(bidder1.address);
    });
  });

  describe("ERC20 支付测试", function () {
    it("应该支持 ERC20 代币出价", async function () {
      // 创建使用 ERC20 支付的拍卖
      await testNFT.connect(seller).mint(seller.address, 2);
      await testNFT.connect(seller).approve(await factory.getAddress(), 2);

      const startPriceUSD = 50 * 1e8; // 50 USD
      const duration = 24 * 60 * 60;

      const tx = await factory.connect(seller).createAuction(
        await testNFT.getAddress(),
        2,
        await testERC20.getAddress(), // 使用 ERC20 支付
        duration,
        startPriceUSD
      );
      
      const receipt = await tx.wait();
      const auctionCreatedEvent = receipt.logs.find((log: any) => 
        log.fragment && log.fragment.name === "AuctionCreated"
      );
      const auctionAddress = auctionCreatedEvent.args.auction;

      const Auction = await ethers.getContractFactory("Auction");
      const auction = Auction.attach(auctionAddress);

      // 批准拍卖合约使用代币
      const bidAmount = ethers.parseEther("60"); // 60 Tokens = 60 USD > 50 USD
      await testERC20.connect(bidder1).approve(auctionAddress, bidAmount);

      // 使用 ERC20 出价
      await expect(
        auction.connect(bidder1).bid(await testERC20.getAddress(), bidAmount)
      ).to.emit(auction, "BidPlaced");

      expect(await auction.highestBidder()).to.equal(bidder1.address);
    });
  });
});